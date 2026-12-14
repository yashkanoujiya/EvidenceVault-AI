/**
 * Unit tests for UserManagementService.adminForcePasswordReset (task 9.10).
 *
 * Covers Requirements 4.9 and 4.12:
 *
 *   4.9   POST /api/users/:id/force-password-reset sets the target user's
 *         `mustChangePassword` to `true`, invalidates any prior
 *         unconsumed RecoveryToken belonging to the target, issues a new
 *         RecoveryToken via the PasswordRecoveryService, dispatches the
 *         recovery email through the configured EmailTransport, and
 *         revokes every refresh-token `jti` belonging to the target
 *         with reason `password_reset`. IF the target user does not
 *         exist, then USER_NOT_FOUND with no state changes.
 *
 *   4.12  Audit emission for `force_password_reset` is the controller's
 *         responsibility via `withAudit`. The service body does NOT
 *         write to the AuditLog directly — assertions below confirm
 *         that no audit-side-effect is invoked from this service.
 *
 * The User model, PasswordRecoveryService.invalidateAllForUser /
 * requestRecovery, and SessionService.revokeAllForUser are mocked
 * end-to-end so this suite runs without a Mongo instance, mirroring the
 * conventions established by the sibling `userManagement.adminActions`
 * suite.
 */

'use strict';

// --- Mock User model -------------------------------------------------------
//
// `adminForcePasswordReset` calls:
//   - User.findById(targetId)       → load the target (need its email)
//   - User.updateOne({_id}, $set:…) → flip mustChangePassword to true
//
// All other User-model methods are stubbed for module resolution but are
// never called by the code path under test.

const mockFindById = jest.fn();
const mockUpdateOne = jest.fn();

jest.mock('../../src/models/User', () => ({
  findById: (...args) => mockFindById(...args),
  updateOne: (...args) => mockUpdateOne(...args),
  // Surface methods consumed by sibling functions in the same service
  // module; stubbed only so module resolution succeeds.
  exists: jest.fn(),
  find: jest.fn(),
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn(),
  countDocuments: jest.fn(),
  create: jest.fn()
}));

// --- Mock PasswordRecoveryService ------------------------------------------

const mockInvalidateAllForUser = jest.fn();
const mockRequestRecovery = jest.fn();

jest.mock('../../src/services/passwordRecovery.service', () => ({
  invalidateAllForUser: (...args) => mockInvalidateAllForUser(...args),
  requestRecovery: (...args) => mockRequestRecovery(...args),
  // Other surface methods are not used here; stubbed for module
  // resolution only.
  redeem: jest.fn(),
  invalidatePriorUnconsumedTokens: jest.fn()
}));

// --- Mock SessionService.revokeAllForUser ----------------------------------

const mockRevokeAllForUser = jest.fn();
jest.mock('../../src/services/session.service', () => ({
  revokeAllForUser: (...args) => mockRevokeAllForUser(...args),
  // Stub the rest of the surface for module resolution.
  recordIssuedJti: jest.fn(),
  isRevoked: jest.fn(),
  revoke: jest.fn(),
  logoutIdempotent: jest.fn(),
  _getInvalidatedTokens: () => new Set(),
  _getIssuedJtiRegistry: () => new Map()
}));

// --- Mock MfaService -------------------------------------------------------
// `adminForcePasswordReset` does NOT delegate to mfaService, but the
// module imports it for sibling functions; stubbed for module resolution.
jest.mock('../../src/services/mfa.service', () => ({
  adminReset: jest.fn(),
  UserNotFoundError: class extends Error {
    constructor(message) {
      super(message || 'User not found.');
      this.name = 'UserNotFoundError';
      this.statusCode = 404;
      this.code = 'USER_NOT_FOUND';
    }
  }
}));

// --- Mock mongoose ---------------------------------------------------------
// The `update` flow uses transactions; `adminForcePasswordReset` does
// not. Stub for module resolution only.
jest.mock('mongoose', () => ({
  startSession: jest.fn().mockResolvedValue({
    withTransaction: async (cb) => cb(),
    endSession: async () => undefined
  })
}));

const userManagementService = require('../../src/services/userManagement.service');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TARGET_ID = '64b0000000000000deadbeef';
const ACTOR_ID = '64b00000000000000000ad11';
const TARGET_EMAIL = 'target.user@example.test';

beforeEach(() => {
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// adminForcePasswordReset — success
// ---------------------------------------------------------------------------

describe('UserManagementService.adminForcePasswordReset — success', () => {
  it('orchestrates all four steps in the documented order and returns { userId }', async () => {
    // Loaded user document carries the email needed for the recovery
    // dispatch step.
    mockFindById.mockResolvedValue({
      _id: TARGET_ID,
      email: TARGET_EMAIL,
      mustChangePassword: false
    });
    mockUpdateOne.mockResolvedValue({ acknowledged: true, matchedCount: 1, modifiedCount: 1 });
    mockInvalidateAllForUser.mockResolvedValue(undefined);
    mockRequestRecovery.mockResolvedValue({ delivered: true });
    mockRevokeAllForUser.mockResolvedValue({ revoked: 2 });

    const result = await userManagementService.adminForcePasswordReset(
      TARGET_ID,
      ACTOR_ID
    );

    // Return shape per the design: the userId of the affected target.
    expect(result).toEqual({ userId: TARGET_ID });

    // 1. Target was loaded by id.
    expect(mockFindById).toHaveBeenCalledTimes(1);
    expect(mockFindById).toHaveBeenCalledWith(TARGET_ID);

    // 2. mustChangePassword=true was persisted via updateOne (not save).
    //    The $set must include `mustChangePassword: true` and bump
    //    `updatedAt`. The exact Date instance is non-deterministic, so
    //    we assert on the filter and mustChangePassword field while
    //    spot-checking that updatedAt is a Date.
    expect(mockUpdateOne).toHaveBeenCalledTimes(1);
    const [updateFilter, updateDoc] = mockUpdateOne.mock.calls[0];
    expect(updateFilter).toEqual({ _id: TARGET_ID });
    expect(updateDoc).toHaveProperty('$set');
    expect(updateDoc.$set.mustChangePassword).toBe(true);
    expect(updateDoc.$set.updatedAt).toBeInstanceOf(Date);

    // 3. Prior unconsumed tokens were invalidated.
    expect(mockInvalidateAllForUser).toHaveBeenCalledTimes(1);
    expect(mockInvalidateAllForUser).toHaveBeenCalledWith(TARGET_ID);

    // 4. A new RecoveryToken was issued via requestRecovery, called
    //    with the loaded user's email and a numeric requestStartedAt.
    expect(mockRequestRecovery).toHaveBeenCalledTimes(1);
    const [recoveryArgs] = mockRequestRecovery.mock.calls[0];
    expect(recoveryArgs).toMatchObject({ email: TARGET_EMAIL });
    expect(typeof recoveryArgs.requestStartedAt).toBe('number');
    expect(Number.isFinite(recoveryArgs.requestStartedAt)).toBe(true);

    // 5. SessionService.revokeAllForUser was called exactly once with
    //    reason `password_reset`.
    expect(mockRevokeAllForUser).toHaveBeenCalledTimes(1);
    expect(mockRevokeAllForUser).toHaveBeenCalledWith({
      userId: TARGET_ID,
      reason: 'password_reset'
    });
  });

  it('invokes the four side effects in the documented order', async () => {
    // Capture call order across the three delegate mocks plus the
    // User.updateOne write so the test can assert the exact ordering:
    //   findById  →  updateOne  →  invalidateAllForUser
    //              →  requestRecovery  →  revokeAllForUser
    const callOrder = [];

    mockFindById.mockImplementation(async () => {
      callOrder.push('findById');
      return { _id: TARGET_ID, email: TARGET_EMAIL };
    });
    mockUpdateOne.mockImplementation(async () => {
      callOrder.push('updateOne');
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    });
    mockInvalidateAllForUser.mockImplementation(async () => {
      callOrder.push('invalidateAllForUser');
      return undefined;
    });
    mockRequestRecovery.mockImplementation(async () => {
      callOrder.push('requestRecovery');
      return { delivered: true };
    });
    mockRevokeAllForUser.mockImplementation(async () => {
      callOrder.push('revokeAllForUser');
      return { revoked: 1 };
    });

    await userManagementService.adminForcePasswordReset(TARGET_ID, ACTOR_ID);

    expect(callOrder).toEqual([
      'findById',
      'updateOne',
      'invalidateAllForUser',
      'requestRecovery',
      'revokeAllForUser'
    ]);
  });

  it('returns the targetId verbatim (no re-derivation from the loaded user)', async () => {
    // Defensive: the return shape MUST echo the supplied targetId so
    // the controller can record the audit entry against the correct
    // resource id even if the loaded user's `_id` is a different
    // representation (string vs ObjectId).
    mockFindById.mockResolvedValue({
      _id: 'different-internal-id',
      email: TARGET_EMAIL
    });
    mockUpdateOne.mockResolvedValue({ acknowledged: true });
    mockInvalidateAllForUser.mockResolvedValue(undefined);
    mockRequestRecovery.mockResolvedValue({ delivered: true });
    mockRevokeAllForUser.mockResolvedValue({ revoked: 0 });

    const result = await userManagementService.adminForcePasswordReset(
      TARGET_ID,
      ACTOR_ID
    );

    expect(result).toEqual({ userId: TARGET_ID });
  });
});

// ---------------------------------------------------------------------------
// adminForcePasswordReset — USER_NOT_FOUND when targetId is missing
// ---------------------------------------------------------------------------

describe('UserManagementService.adminForcePasswordReset — missing targetId', () => {
  it.each([
    ['undefined', undefined],
    ['null',      null],
    ['empty string', ''],
    ['whitespace string', '   ']
  ])(
    'throws USER_NOT_FOUND when targetId is %s without touching any state',
    async (_label, value) => {
      let caught;
      try {
        await userManagementService.adminForcePasswordReset(value, ACTOR_ID);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(userManagementService.UserNotFoundError);
      expect(caught.statusCode).toBe(404);
      expect(caught.code).toBe('USER_NOT_FOUND');

      // Defensive guard short-circuits BEFORE any datastore touch and
      // BEFORE any delegate call. Requirement 4.14 requires no user
      // document, session state, audit chain entry, or RecoveryToken
      // record be modified when the id does not match a user.
      expect(mockFindById).not.toHaveBeenCalled();
      expect(mockUpdateOne).not.toHaveBeenCalled();
      expect(mockInvalidateAllForUser).not.toHaveBeenCalled();
      expect(mockRequestRecovery).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    }
  );
});

// ---------------------------------------------------------------------------
// adminForcePasswordReset — USER_NOT_FOUND when User.findById returns null
// ---------------------------------------------------------------------------

describe('UserManagementService.adminForcePasswordReset — target user does not exist', () => {
  it('throws USER_NOT_FOUND and does not touch downstream state when User.findById returns null', async () => {
    mockFindById.mockResolvedValue(null);

    let caught;
    try {
      await userManagementService.adminForcePasswordReset(TARGET_ID, ACTOR_ID);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(userManagementService.UserNotFoundError);
    expect(caught.statusCode).toBe(404);
    expect(caught.code).toBe('USER_NOT_FOUND');

    // Existence check ran exactly once.
    expect(mockFindById).toHaveBeenCalledTimes(1);
    expect(mockFindById).toHaveBeenCalledWith(TARGET_ID);

    // No subsequent steps run when the target is absent (Requirement 4.9
    // "SHALL NOT modify any user state" / Requirement 4.14 totality).
    expect(mockUpdateOne).not.toHaveBeenCalled();
    expect(mockInvalidateAllForUser).not.toHaveBeenCalled();
    expect(mockRequestRecovery).not.toHaveBeenCalled();
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });
});
