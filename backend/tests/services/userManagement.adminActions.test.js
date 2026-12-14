/**
 * Unit tests for UserManagementService.adminResetMfa and
 * UserManagementService.adminTerminateSessions (task 9.9).
 *
 * Covers Requirements 2.10, 3.12, and 4.14:
 *
 *   2.10  POST /api/users/:id/mfa/reset clears the target's MFA fields,
 *         revokes every refresh-token jti via SessionService with reason
 *         `mfa_reset`, and appends an `mfa_reset` audit entry. The audit
 *         entry is the controller's responsibility (via `withAudit`); the
 *         service body delegates the field clear and the session
 *         revocation to `MfaService.adminReset`.
 *
 *   3.12  POST /api/users/:id/sessions/terminate revokes every
 *         refresh-token jti for the target user with reason
 *         `admin_force_logout` and responds with the count of newly
 *         revoked sessions. The `admin_force_logout` audit entry is the
 *         controller's responsibility; the service delegates the
 *         revocation work to `SessionService.revokeAllForUser`.
 *
 *   4.14  Any `/api/users/:id` endpoint invoked with a missing or
 *         non-matching `:id` MUST surface HTTP 404 `USER_NOT_FOUND`
 *         without modifying any user document, session state, audit
 *         chain entry counter, or RecoveryToken record.
 *
 * The User model, MfaService.adminReset, and SessionService.revokeAllForUser
 * are mocked end-to-end so this suite runs without a Mongo instance,
 * mirroring the conventions established by the sibling
 * `userManagement.update` and `mfa.adminReset` suites.
 */

'use strict';

// --- Mock User model -------------------------------------------------------
//
// `adminTerminateSessions` checks target existence via `User.exists`.
// All other User-model methods on this service surface (find/findOne/etc.)
// are stubbed for module resolution but are never called by the code
// paths under test.

const mockExists = jest.fn();

jest.mock('../../src/models/User', () => ({
  exists: (...args) => mockExists(...args),
  // The service file imports User for `list` / `create` / `update`; stub
  // the rest so module resolution does not blow up.
  find: jest.fn(),
  findOne: jest.fn(),
  findById: jest.fn(),
  findOneAndUpdate: jest.fn(),
  countDocuments: jest.fn(),
  create: jest.fn()
}));

// --- Mock MfaService.adminReset --------------------------------------------

const mockMfaAdminReset = jest.fn();

jest.mock('../../src/services/mfa.service', () => {
  // The mfa-service-local UserNotFoundError carries the same wire shape
  // (`statusCode: 404`, `code: 'USER_NOT_FOUND'`) as the
  // userManagement-service-local one. Defining it inline keeps jest's
  // hoisted factory free of out-of-scope variable references.
  class UserNotFoundError extends Error {
    constructor(message) {
      super(message || 'User not found.');
      this.name = 'UserNotFoundError';
      this.statusCode = 404;
      this.code = 'USER_NOT_FOUND';
    }
  }
  return {
    adminReset: (...args) => mockMfaAdminReset(...args),
    UserNotFoundError
  };
});

// Re-export the same class shape via the require()'d module so tests can
// instantiate it without poking at the mock factory's internals.
const mfaServiceMock = require('../../src/services/mfa.service');
const MfaUserNotFoundError = mfaServiceMock.UserNotFoundError;

// --- Mock SessionService.revokeAllForUser ----------------------------------

const mockRevokeAllForUser = jest.fn();
jest.mock('../../src/services/session.service', () => ({
  revokeAllForUser: (...args) => mockRevokeAllForUser(...args),
  // Other surface methods are not used by adminResetMfa /
  // adminTerminateSessions; stubbed for module resolution only.
  recordIssuedJti: jest.fn(),
  isRevoked: jest.fn(),
  revoke: jest.fn(),
  logoutIdempotent: jest.fn(),
  _getInvalidatedTokens: () => new Set(),
  _getIssuedJtiRegistry: () => new Map()
}));

// --- Mock PasswordRecoveryService ------------------------------------------
// `userManagement.service` imports `passwordRecovery.service` for the
// `adminForcePasswordReset` orchestration (task 9.10). Mock it here for
// module resolution so this suite — which does not exercise that path —
// does not transitively load the real `RecoveryToken` Mongoose model.
jest.mock('../../src/services/passwordRecovery.service', () => ({
  invalidateAllForUser: jest.fn(),
  requestRecovery: jest.fn(),
  redeem: jest.fn(),
  invalidatePriorUnconsumedTokens: jest.fn()
}));

// --- Mock mongoose.startSession --------------------------------------------
// The `update` flow uses transactions; `adminResetMfa` /
// `adminTerminateSessions` do not. Stub for module resolution.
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

beforeEach(() => {
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// adminResetMfa — success
// ---------------------------------------------------------------------------

describe('UserManagementService.adminResetMfa — success', () => {
  it('delegates to mfaService.adminReset and returns { userId }', async () => {
    mockMfaAdminReset.mockResolvedValue({ userId: TARGET_ID });

    const result = await userManagementService.adminResetMfa(
      TARGET_ID,
      ACTOR_ID
    );

    expect(result).toEqual({ userId: TARGET_ID });

    expect(mockMfaAdminReset).toHaveBeenCalledTimes(1);
    expect(mockMfaAdminReset).toHaveBeenCalledWith(TARGET_ID, ACTOR_ID);

    // The service does not invoke session revocation directly — that work
    // is owned by mfaService.adminReset, which is mocked here.
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    // No User.exists check on the MFA path — the existence guard lives
    // inside mfaService.adminReset.
    expect(mockExists).not.toHaveBeenCalled();
  });

  it('returns the userId field exactly as supplied by mfaService.adminReset', async () => {
    // Some callers pass an ObjectId-like value; mfaService.adminReset
    // stringifies it, and we must propagate that string verbatim.
    mockMfaAdminReset.mockResolvedValue({ userId: 'stringified-id' });

    const result = await userManagementService.adminResetMfa(
      TARGET_ID,
      ACTOR_ID
    );

    expect(result).toEqual({ userId: 'stringified-id' });
  });
});

// ---------------------------------------------------------------------------
// adminResetMfa — USER_NOT_FOUND when targetId is missing
// ---------------------------------------------------------------------------

describe('UserManagementService.adminResetMfa — missing targetId', () => {
  it.each([
    ['undefined', undefined],
    ['null',      null],
    ['empty string', ''],
    ['whitespace string', '   ']
  ])(
    'throws USER_NOT_FOUND when targetId is %s without invoking mfaService',
    async (_label, value) => {
      let caught;
      try {
        await userManagementService.adminResetMfa(value, ACTOR_ID);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(userManagementService.UserNotFoundError);
      expect(caught.statusCode).toBe(404);
      expect(caught.code).toBe('USER_NOT_FOUND');

      // Defensive guard short-circuits BEFORE any delegate call so no
      // session state, MFA state, or audit chain entry counter is touched
      // (Requirement 4.14).
      expect(mockMfaAdminReset).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    }
  );
});

// ---------------------------------------------------------------------------
// adminResetMfa — propagation of USER_NOT_FOUND from mfaService.adminReset
// ---------------------------------------------------------------------------

describe('UserManagementService.adminResetMfa — target user does not exist', () => {
  it('propagates USER_NOT_FOUND when mfaService.adminReset rejects with it', async () => {
    mockMfaAdminReset.mockRejectedValue(new MfaUserNotFoundError());

    let caught;
    try {
      await userManagementService.adminResetMfa(TARGET_ID, ACTOR_ID);
    } catch (err) {
      caught = err;
    }

    // Whether the matched class is the service-local UserNotFoundError or
    // the mfa-service-local one, the wire shape is the same: a 404 with
    // the canonical `USER_NOT_FOUND` code. Asserting on the shape rather
    // than the constructor lets the controller's error-mapping work
    // uniformly across both.
    expect(caught).toBeDefined();
    expect(caught.statusCode).toBe(404);
    expect(caught.code).toBe('USER_NOT_FOUND');

    // The delegate was invoked exactly once with the original arguments.
    expect(mockMfaAdminReset).toHaveBeenCalledTimes(1);
    expect(mockMfaAdminReset).toHaveBeenCalledWith(TARGET_ID, ACTOR_ID);

    // No direct session revocation by this service; the mfa service handles
    // (or skips) that work.
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// adminTerminateSessions — success
// ---------------------------------------------------------------------------

describe('UserManagementService.adminTerminateSessions — success', () => {
  it('verifies the target exists and revokes all sessions with reason admin_force_logout', async () => {
    mockExists.mockResolvedValue({ _id: TARGET_ID });
    mockRevokeAllForUser.mockResolvedValue({ revoked: 3 });

    const result = await userManagementService.adminTerminateSessions(
      TARGET_ID,
      ACTOR_ID
    );

    // Existence check uses the supplied id directly.
    expect(mockExists).toHaveBeenCalledTimes(1);
    expect(mockExists).toHaveBeenCalledWith({ _id: TARGET_ID });

    // Session revocation runs exactly once with reason admin_force_logout.
    expect(mockRevokeAllForUser).toHaveBeenCalledTimes(1);
    expect(mockRevokeAllForUser).toHaveBeenCalledWith({
      userId: TARGET_ID,
      reason: 'admin_force_logout'
    });

    // The controller exposes `{ revoked: n }` to the admin UI; the service
    // returns the userId alongside so `withAudit` can record the actor /
    // resource ids in the audit entry.
    expect(result).toEqual({ userId: TARGET_ID, revoked: 3 });

    // The service does NOT delegate to mfaService here.
    expect(mockMfaAdminReset).not.toHaveBeenCalled();
  });

  it('returns revoked: 0 when SessionService reports zero revocations', async () => {
    // Edge case: the in-memory jti registry is empty AND the sentinel
    // fallback decides not to insert (in practice the real implementation
    // always inserts a sentinel and reports `revoked: 1`, but the service
    // must trust whatever count SessionService returns).
    mockExists.mockResolvedValue({ _id: TARGET_ID });
    mockRevokeAllForUser.mockResolvedValue({ revoked: 0 });

    const result = await userManagementService.adminTerminateSessions(
      TARGET_ID,
      ACTOR_ID
    );

    expect(result).toEqual({ userId: TARGET_ID, revoked: 0 });
  });

  it('defaults revoked to 0 when SessionService returns a malformed result', async () => {
    // Defensive: a future SessionService refactor that drops `revoked`
    // from the result must not crash this service. The contract with the
    // controller is "always { userId, revoked: number }".
    mockExists.mockResolvedValue({ _id: TARGET_ID });
    mockRevokeAllForUser.mockResolvedValue({});

    const result = await userManagementService.adminTerminateSessions(
      TARGET_ID,
      ACTOR_ID
    );

    expect(result).toEqual({ userId: TARGET_ID, revoked: 0 });
  });
});

// ---------------------------------------------------------------------------
// adminTerminateSessions — USER_NOT_FOUND when targetId is missing
// ---------------------------------------------------------------------------

describe('UserManagementService.adminTerminateSessions — missing targetId', () => {
  it.each([
    ['undefined', undefined],
    ['null',      null],
    ['empty string', ''],
    ['whitespace string', '   ']
  ])(
    'throws USER_NOT_FOUND when targetId is %s without touching session state',
    async (_label, value) => {
      let caught;
      try {
        await userManagementService.adminTerminateSessions(value, ACTOR_ID);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(userManagementService.UserNotFoundError);
      expect(caught.statusCode).toBe(404);
      expect(caught.code).toBe('USER_NOT_FOUND');

      // Defensive guard short-circuits BEFORE the existence check and
      // BEFORE any session revocation (Requirement 4.14).
      expect(mockExists).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    }
  );
});

// ---------------------------------------------------------------------------
// adminTerminateSessions — USER_NOT_FOUND when User.exists returns null
// ---------------------------------------------------------------------------

describe('UserManagementService.adminTerminateSessions — target user does not exist', () => {
  it('throws USER_NOT_FOUND and does not revoke sessions when User.exists returns null', async () => {
    mockExists.mockResolvedValue(null);

    let caught;
    try {
      await userManagementService.adminTerminateSessions(TARGET_ID, ACTOR_ID);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(userManagementService.UserNotFoundError);
    expect(caught.statusCode).toBe(404);
    expect(caught.code).toBe('USER_NOT_FOUND');

    // Existence check ran exactly once.
    expect(mockExists).toHaveBeenCalledTimes(1);
    expect(mockExists).toHaveBeenCalledWith({ _id: TARGET_ID });

    // Session state is untouched when the target is absent
    // (Requirement 4.14).
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });
});
