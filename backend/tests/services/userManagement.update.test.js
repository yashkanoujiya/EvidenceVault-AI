/**
 * Unit tests for UserManagementService.update (task 9.6).
 *
 * Covers Requirements 4.5, 4.6, 4.15:
 *
 *   4.5  PATCH /api/users/:id applies only the supplied subset of
 *        firstName | lastName | role | isDisabled. On `isDisabled` going
 *        false → true the service sets `disabledAt = now` and
 *        `disabledBy = actorId`; on true → false it clears both. Equal-value
 *        supplies must NOT touch `disabledAt` or `disabledBy`.
 *
 *   4.6  On `isDisabled` false → true the SessionService revokes every
 *        refresh-token jti for the target user with reason `admin_disable`.
 *        Equal-value supplies trigger no revocation.
 *
 *   4.15 The service must not allow the only enabled admin
 *        (`role: 'admin', isDisabled: false`) to be demoted or disabled.
 *        The check runs inside a transaction so a TOCTOU race between two
 *        concurrent demotions cannot lock the platform out of admin
 *        privileges; standalone-Mongo (no replica set) falls back to the
 *        same logical sequence without a transaction.
 *
 * The User model, sessionService.revokeAllForUser, and mongoose.startSession
 * are mocked end-to-end so this suite runs without a Mongo instance,
 * mirroring the conventions established by the sibling `list` and
 * `passwordRecovery.redeem` suites.
 */

'use strict';

// --- Mock User model -------------------------------------------------------
//
// `findById` returns a thenable so the service's `await User.findById(id)`
// resolves to whatever the test installs. `countDocuments` is a plain
// mock; `findOneAndUpdate` is a plain mock that resolves to the post-write
// document the test installs.

const mockFindById = jest.fn();
const mockCountDocuments = jest.fn();
const mockFindOneAndUpdate = jest.fn();

jest.mock('../../src/models/User', () => ({
  findById: (...args) => mockFindById(...args),
  countDocuments: (...args) => mockCountDocuments(...args),
  findOneAndUpdate: (...args) => mockFindOneAndUpdate(...args),
  // The service file also imports User for `list`/`create`; stub the rest
  // so module resolution does not blow up.
  find: jest.fn(),
  findOne: jest.fn(),
  create: jest.fn()
}));

// --- Mock SessionService.revokeAllForUser ----------------------------------

const mockRevokeAllForUser = jest.fn();
jest.mock('../../src/services/session.service', () => ({
  revokeAllForUser: (...args) => mockRevokeAllForUser(...args),
  // Other surface methods are not used by `update`.
  recordIssuedJti: jest.fn(),
  isRevoked: jest.fn(),
  revoke: jest.fn(),
  logoutIdempotent: jest.fn(),
  _getInvalidatedTokens: () => new Set(),
  _getIssuedJtiRegistry: () => new Map()
}));

// --- Mock MfaService -------------------------------------------------------
// `userManagement.service` imports `mfa.service` for the `adminResetMfa`
// path. Mock for module resolution only — `update` does not exercise it.
jest.mock('../../src/services/mfa.service', () => ({
  adminReset: jest.fn()
}));

// --- Mock PasswordRecoveryService ------------------------------------------
// `userManagement.service` imports `passwordRecovery.service` for the
// `adminForcePasswordReset` orchestration (task 9.10). Mock here for
// module resolution so the suite does not transitively load the real
// `RecoveryToken` Mongoose model.
jest.mock('../../src/services/passwordRecovery.service', () => ({
  invalidateAllForUser: jest.fn(),
  requestRecovery: jest.fn(),
  redeem: jest.fn(),
  invalidatePriorUnconsumedTokens: jest.fn()
}));

// --- Mock mongoose.startSession -------------------------------------------

const mockStartSession = jest.fn();
jest.mock('mongoose', () => ({
  startSession: (...args) => mockStartSession(...args)
}));

const userManagementService = require('../../src/services/userManagement.service');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TARGET_ID = '64b0000000000000deadbeef';
const ACTOR_ID = '64b00000000000000000ad11';

/**
 * Build a User-like document. Mongoose docs returned from
 * `findOneAndUpdate({ new: true })` already reflect the post-write state;
 * the service never calls `.save()` on the result, so a plain object is
 * sufficient here.
 *
 * @param {object} overrides
 * @returns {object}
 */
function makeUser(overrides = {}) {
  return {
    _id: TARGET_ID,
    email: 'jane@example.test',
    role: 'investigator',
    firstName: 'Jane',
    lastName: 'Doe',
    isDisabled: false,
    disabledAt: null,
    disabledBy: null,
    mfaEnabled: false,
    mustChangePassword: false,
    passwordHash: 'bcrypt$cost12$x',
    mfaSecretCiphertext: null,
    mfaSecretIv: null,
    mfaSecretTag: null,
    recoveryCodeHashes: [],
    ...overrides
  };
}

/**
 * Build a fake Mongoose session whose `withTransaction(cb)` invokes the
 * callback once and propagates its return value / errors. Lifecycle is
 * recorded on the returned tracker so assertions can observe whether the
 * transaction committed or aborted.
 */
function makeSuccessfulSession() {
  const tracker = {
    started: false,
    committed: false,
    aborted: false,
    ended: false,
    callbackInvocations: 0
  };
  const session = {
    async withTransaction(cb) {
      tracker.started = true;
      tracker.callbackInvocations += 1;
      try {
        await cb();
        tracker.committed = true;
      } catch (err) {
        tracker.aborted = true;
        throw err;
      }
    },
    async endSession() {
      tracker.ended = true;
    }
  };
  return { session, tracker };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('UserManagementService.update (task 9.6)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Default: every test gets a working session unless it overrides
    // `mockStartSession` to simulate the standalone-Mongo failure path.
    const { session } = makeSuccessfulSession();
    mockStartSession.mockResolvedValue(session);
    // Default count: pretend there is at least one other admin so the
    // LAST_ADMIN_PROTECTED check passes. Tests that exercise the
    // protection path override this.
    mockCountDocuments.mockResolvedValue(1);
    mockRevokeAllForUser.mockResolvedValue(undefined);
  });

  // -------------------------------------------------------------------------
  // Simple field updates (Requirement 4.5)
  // -------------------------------------------------------------------------
  describe('simple field updates', () => {
    it('updates firstName/lastName without triggering any transition or session revocation', async () => {
      const before = makeUser({ firstName: 'Jane', lastName: 'Doe' });
      const after = { ...before, firstName: 'Janet', lastName: 'Doan' };
      mockFindById.mockResolvedValue(before);
      mockFindOneAndUpdate.mockResolvedValue(after);

      const result = await userManagementService.update(
        TARGET_ID,
        { firstName: 'Janet', lastName: 'Doan' },
        ACTOR_ID
      );

      expect(mockFindById).toHaveBeenCalledWith(TARGET_ID);
      expect(mockFindOneAndUpdate).toHaveBeenCalledTimes(1);

      const [filter, update, opts] = mockFindOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({ _id: before._id });
      // Only the differing fields plus updatedAt land in $set; no
      // disabledAt / disabledBy / role / isDisabled keys.
      expect(update.$set).toMatchObject({ firstName: 'Janet', lastName: 'Doan' });
      expect(update.$set).not.toHaveProperty('disabledAt');
      expect(update.$set).not.toHaveProperty('disabledBy');
      expect(update.$set).not.toHaveProperty('isDisabled');
      expect(update.$set).not.toHaveProperty('role');
      expect(opts.new).toBe(true);

      // No transition, no revocation.
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
      expect(result.disableTransition).toBeNull();
      // Sensitive fields stripped.
      expect(result.user).not.toHaveProperty('passwordHash');
      expect(result.user).not.toHaveProperty('mfaSecretCiphertext');
      expect(result.user).not.toHaveProperty('recoveryCodeHashes');
      expect(result.user.firstName).toBe('Janet');
    });

    it('treats an equal-value name supply as a no-op (no DB write)', async () => {
      const before = makeUser({ firstName: 'Jane' });
      mockFindById.mockResolvedValue(before);

      const result = await userManagementService.update(
        TARGET_ID,
        { firstName: 'Jane' },
        ACTOR_ID
      );

      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
      expect(mockCountDocuments).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
      expect(result.disableTransition).toBeNull();
      expect(result.user.firstName).toBe('Jane');
    });
  });

  // -------------------------------------------------------------------------
  // Role change (Requirement 4.5 + 4.15 happy path)
  // -------------------------------------------------------------------------
  describe('role changes', () => {
    it('demotes an admin to investigator when another enabled admin remains', async () => {
      const before = makeUser({ role: 'admin' });
      const after = { ...before, role: 'investigator' };
      mockFindById.mockResolvedValue(before);
      mockFindOneAndUpdate.mockResolvedValue(after);
      // Pretend there is one other enabled admin → demotion allowed.
      mockCountDocuments.mockResolvedValue(1);

      const result = await userManagementService.update(
        TARGET_ID,
        { role: 'investigator' },
        ACTOR_ID
      );

      // The countDocuments query must look at OTHER admins only.
      expect(mockCountDocuments).toHaveBeenCalledWith(
        {
          role: 'admin',
          isDisabled: false,
          _id: { $ne: before._id }
        },
        expect.any(Object)
      );

      const [, update] = mockFindOneAndUpdate.mock.calls[0];
      expect(update.$set.role).toBe('investigator');
      expect(update.$set).not.toHaveProperty('disabledAt');
      expect(update.$set).not.toHaveProperty('disabledBy');

      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
      expect(result.disableTransition).toBeNull();
      expect(result.user.role).toBe('investigator');
    });

    it('treats an equal-value role supply as a no-op (no DB write, no count check)', async () => {
      const before = makeUser({ role: 'admin' });
      mockFindById.mockResolvedValue(before);

      const result = await userManagementService.update(
        TARGET_ID,
        { role: 'admin' },
        ACTOR_ID
      );

      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
      // The protection check is gated on a *change* — equal-value is no
      // change so the count must be skipped.
      expect(mockCountDocuments).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
      expect(result.disableTransition).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // isDisabled false → true transition (Requirements 4.5, 4.6)
  // -------------------------------------------------------------------------
  describe('isDisabled false → true transition', () => {
    it('sets disabledAt/disabledBy and revokes all sessions with reason admin_disable', async () => {
      const before = makeUser({ isDisabled: false, disabledAt: null, disabledBy: null });
      const after = {
        ...before,
        isDisabled: true,
        disabledAt: new Date(),
        disabledBy: ACTOR_ID
      };
      mockFindById.mockResolvedValue(before);
      mockFindOneAndUpdate.mockResolvedValue(after);

      const result = await userManagementService.update(
        TARGET_ID,
        { isDisabled: true },
        ACTOR_ID
      );

      const [, update] = mockFindOneAndUpdate.mock.calls[0];
      expect(update.$set.isDisabled).toBe(true);
      expect(update.$set.disabledAt).toBeInstanceOf(Date);
      expect(update.$set.disabledBy).toBe(ACTOR_ID);

      // Session revocation happens exactly once with reason admin_disable.
      expect(mockRevokeAllForUser).toHaveBeenCalledTimes(1);
      expect(mockRevokeAllForUser).toHaveBeenCalledWith({
        userId: TARGET_ID,
        reason: 'admin_disable'
      });

      expect(result.disableTransition).toBe('disable');
      expect(result.user.isDisabled).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // isDisabled true → false transition (Requirement 4.5)
  // -------------------------------------------------------------------------
  describe('isDisabled true → false transition', () => {
    it('clears disabledAt/disabledBy and does NOT revoke any sessions', async () => {
      const before = makeUser({
        isDisabled: true,
        disabledAt: new Date('2024-01-01T00:00:00Z'),
        disabledBy: '64b00000000000000000ad99'
      });
      const after = {
        ...before,
        isDisabled: false,
        disabledAt: null,
        disabledBy: null
      };
      mockFindById.mockResolvedValue(before);
      mockFindOneAndUpdate.mockResolvedValue(after);

      const result = await userManagementService.update(
        TARGET_ID,
        { isDisabled: false },
        ACTOR_ID
      );

      const [, update] = mockFindOneAndUpdate.mock.calls[0];
      expect(update.$set.isDisabled).toBe(false);
      expect(update.$set.disabledAt).toBeNull();
      expect(update.$set.disabledBy).toBeNull();

      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
      expect(result.disableTransition).toBe('enable');
      expect(result.user.isDisabled).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Equal-value isDisabled (Requirements 4.5, 4.6)
  // -------------------------------------------------------------------------
  describe('isDisabled equal-value supply', () => {
    it('does not modify disabledAt/disabledBy or revoke sessions when value matches current', async () => {
      const before = makeUser({
        isDisabled: true,
        disabledAt: new Date('2024-01-01T00:00:00Z'),
        disabledBy: '64b00000000000000000ad99'
      });
      mockFindById.mockResolvedValue(before);

      const result = await userManagementService.update(
        TARGET_ID,
        { isDisabled: true },
        ACTOR_ID
      );

      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
      expect(result.disableTransition).toBeNull();
      // The pre-existing disabledAt / disabledBy survive untouched.
      expect(result.user.disabledAt).toEqual(before.disabledAt);
      expect(result.user.disabledBy).toBe(before.disabledBy);
    });

    it('does not modify transition fields when role is supplied equally alongside isDisabled equal-value', async () => {
      const before = makeUser({
        role: 'admin',
        isDisabled: false,
        disabledAt: null,
        disabledBy: null
      });
      mockFindById.mockResolvedValue(before);

      const result = await userManagementService.update(
        TARGET_ID,
        { role: 'admin', isDisabled: false },
        ACTOR_ID
      );

      // Both fields equal-value → complete no-op.
      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
      expect(result.disableTransition).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // LAST_ADMIN_PROTECTED (Requirement 4.15)
  // -------------------------------------------------------------------------
  describe('LAST_ADMIN_PROTECTED', () => {
    it('rejects demotion when target is the only enabled admin', async () => {
      const before = makeUser({ role: 'admin', isDisabled: false });
      mockFindById.mockResolvedValue(before);
      // No other enabled admin exists.
      mockCountDocuments.mockResolvedValue(0);

      let caught;
      try {
        await userManagementService.update(
          TARGET_ID,
          { role: 'investigator' },
          ACTOR_ID
        );
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(userManagementService.LastAdminProtectedError);
      expect(caught.statusCode).toBe(409);
      expect(caught.code).toBe('LAST_ADMIN_PROTECTED');

      // No write, no revocation.
      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    });

    it('rejects disablement when target is the only enabled admin', async () => {
      const before = makeUser({ role: 'admin', isDisabled: false });
      mockFindById.mockResolvedValue(before);
      mockCountDocuments.mockResolvedValue(0);

      let caught;
      try {
        await userManagementService.update(
          TARGET_ID,
          { isDisabled: true },
          ACTOR_ID
        );
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(userManagementService.LastAdminProtectedError);
      expect(caught.code).toBe('LAST_ADMIN_PROTECTED');
      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    });

    it('does not run the count check when target is not an admin', async () => {
      // Demoting a non-admin (e.g. switching reviewer to investigator) is
      // unrelated to the protected invariant.
      const before = makeUser({ role: 'reviewer', isDisabled: false });
      const after = { ...before, role: 'investigator' };
      mockFindById.mockResolvedValue(before);
      mockFindOneAndUpdate.mockResolvedValue(after);

      await userManagementService.update(
        TARGET_ID,
        { role: 'investigator' },
        ACTOR_ID
      );

      expect(mockCountDocuments).not.toHaveBeenCalled();
      expect(mockFindOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('does not run the count check when the change leaves admin status alone', async () => {
      // An admin's name changes — admin status untouched.
      const before = makeUser({ role: 'admin', isDisabled: false });
      const after = { ...before, firstName: 'Renamed' };
      mockFindById.mockResolvedValue(before);
      mockFindOneAndUpdate.mockResolvedValue(after);

      await userManagementService.update(
        TARGET_ID,
        { firstName: 'Renamed' },
        ACTOR_ID
      );

      expect(mockCountDocuments).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // VALIDATION_ERROR (Requirements 4.5, 4.4)
  // -------------------------------------------------------------------------
  describe('VALIDATION_ERROR', () => {
    /**
     * Helper: call `update` with the supplied patch and assert that it
     * surfaces a ValidationError without touching the datastore. We assert
     * `findById` was never called so a malformed patch cannot leak user
     * existence by side effect / timing.
     */
    async function expectValidationError(patch, fieldHint) {
      let caught;
      try {
        await userManagementService.update(TARGET_ID, patch, ACTOR_ID);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(userManagementService.ValidationError);
      expect(caught.statusCode).toBe(400);
      expect(caught.code).toBe('VALIDATION_ERROR');
      if (fieldHint) {
        expect(caught.details).toBeDefined();
        expect(caught.details.field).toBe(fieldHint);
      }
      // No DB call — validation precedes the User lookup.
      expect(mockFindById).not.toHaveBeenCalled();
      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    }

    it('rejects role outside the existing enumeration', async () => {
      await expectValidationError({ role: 'superadmin' }, 'role');
    });

    it('rejects role of wrong type', async () => {
      await expectValidationError({ role: 42 }, 'role');
    });

    it('rejects isDisabled when not a boolean (string)', async () => {
      await expectValidationError({ isDisabled: 'true' }, 'isDisabled');
    });

    it('rejects isDisabled when not a boolean (number)', async () => {
      await expectValidationError({ isDisabled: 1 }, 'isDisabled');
    });

    it('rejects isDisabled when null', async () => {
      await expectValidationError({ isDisabled: null }, 'isDisabled');
    });

    it('rejects firstName shorter than 1 character', async () => {
      await expectValidationError({ firstName: '' }, 'firstName');
    });

    it('rejects firstName longer than 64 characters', async () => {
      await expectValidationError({ firstName: 'x'.repeat(65) }, 'firstName');
    });

    it('rejects lastName of wrong type', async () => {
      await expectValidationError({ lastName: 42 }, 'lastName');
    });

    it('rejects firstName that is whitespace-only (trims to empty)', async () => {
      await expectValidationError({ firstName: '   ' }, 'firstName');
    });
  });

  // -------------------------------------------------------------------------
  // USER_NOT_FOUND (Requirement 4.14, used by 4.5)
  // -------------------------------------------------------------------------
  describe('USER_NOT_FOUND', () => {
    /**
     * Helper: call `update` and assert the failure shape matches
     * UserNotFoundError without touching subsequent persistence.
     */
    async function expectUserNotFound(targetId, patch) {
      let caught;
      try {
        await userManagementService.update(targetId, patch, ACTOR_ID);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(userManagementService.UserNotFoundError);
      expect(caught.statusCode).toBe(404);
      expect(caught.code).toBe('USER_NOT_FOUND');
      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    }

    it('rejects when targetId is missing', async () => {
      await expectUserNotFound(undefined, { firstName: 'Janet' });
      expect(mockFindById).not.toHaveBeenCalled();
    });

    it('rejects when targetId is null', async () => {
      await expectUserNotFound(null, { firstName: 'Janet' });
      expect(mockFindById).not.toHaveBeenCalled();
    });

    it('rejects when targetId is an empty string', async () => {
      await expectUserNotFound('', { firstName: 'Janet' });
      expect(mockFindById).not.toHaveBeenCalled();
    });

    it('rejects when User.findById returns null', async () => {
      mockFindById.mockResolvedValue(null);
      await expectUserNotFound(TARGET_ID, { firstName: 'Janet' });
      expect(mockFindById).toHaveBeenCalledWith(TARGET_ID);
    });
  });

  // -------------------------------------------------------------------------
  // Standalone Mongo (no replica set) fallback
  // -------------------------------------------------------------------------
  describe('standalone-Mongo fallback', () => {
    it('falls back to non-transactional path when startSession fails with the unsupported-transaction error', async () => {
      mockStartSession.mockRejectedValueOnce(
        new Error('Transaction numbers are only allowed on a replica set member or mongos')
      );

      const before = makeUser({ role: 'admin', isDisabled: false });
      const after = { ...before, role: 'investigator' };
      mockFindById.mockResolvedValue(before);
      mockFindOneAndUpdate.mockResolvedValue(after);
      mockCountDocuments.mockResolvedValue(1);

      const result = await userManagementService.update(
        TARGET_ID,
        { role: 'investigator' },
        ACTOR_ID
      );

      // The same logical sequence executed without a session: count first,
      // then write.
      expect(mockCountDocuments).toHaveBeenCalledTimes(1);
      expect(mockFindOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(result.user.role).toBe('investigator');
    });

    it('falls back when withTransaction surfaces the unsupported-transaction error', async () => {
      const session = {
        async withTransaction() {
          const err = new Error(
            'Transaction numbers are only allowed on a replica set member or mongos'
          );
          throw err;
        },
        async endSession() {}
      };
      mockStartSession.mockResolvedValue(session);

      const before = makeUser({ role: 'admin', isDisabled: false });
      const after = { ...before, isDisabled: true };
      mockFindById.mockResolvedValue(before);
      mockFindOneAndUpdate.mockResolvedValue(after);
      // Pretend the only-other-admin still exists so the disablement
      // is permitted.
      mockCountDocuments.mockResolvedValue(1);

      const result = await userManagementService.update(
        TARGET_ID,
        { isDisabled: true },
        ACTOR_ID
      );

      expect(result.disableTransition).toBe('disable');
      expect(mockRevokeAllForUser).toHaveBeenCalledWith({
        userId: TARGET_ID,
        reason: 'admin_disable'
      });
    });
  });
});
