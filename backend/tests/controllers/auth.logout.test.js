/**
 * Unit tests for the logout, logout-all, and refresh revocation-check
 * surfaces of `auth.controller.js` (task 6.5).
 *
 * Covers:
 *   - `logout` is total: never throws, always responds 200 (Requirement 3.4)
 *   - `logout` delegates to `sessionService.logoutIdempotent(refreshToken)`
 *   - `logoutAll` calls `sessionService.revokeAllForUser({ userId, reason:
 *     'logout_all' })` and responds 200 `{ revoked: n }` (Requirement 3.5)
 *   - `logoutAll` emits a best-effort `logout_all` audit entry against the
 *     authenticated user
 *   - `refresh` rejects HTTP 401 SESSION_REVOKED when the refresh-token
 *     `jti` is present in the revocation list (Requirement 3.3)
 *   - `refresh` accepts when the `jti` is not in the revocation list
 *
 * Validates: Requirements 3.3, 3.4, 3.5
 *
 * Mocks: `User`, `sessionService`, `jsonwebtoken`, `audit.logger`,
 * `mfa.service`, and `passwordRecovery.service`. The `User` model is mocked
 * rather than exercised against Mongo so the controller can be tested in
 * isolation.
 */

// --- Mocks ----------------------------------------------------------------

jest.mock('../../src/models/User');
jest.mock('jsonwebtoken');

jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));

jest.mock('../../src/services/mfa.service', () => ({
  issueChallenge: jest.fn(),
  enroll: jest.fn(),
  activate: jest.fn(),
  verify: jest.fn(),
  disable: jest.fn()
}));

jest.mock('../../src/services/passwordRecovery.service', () => ({
  requestRecovery: jest.fn(),
  redeem: jest.fn(),
  invalidateAllForUser: jest.fn()
}));

jest.mock('../../src/services/session.service', () => {
  const inMemorySet = new Set();
  return {
    _getInvalidatedTokens: () => inMemorySet,
    recordIssuedJti: jest.fn(),
    isRevoked: jest.fn().mockResolvedValue(false),
    revoke: jest.fn().mockResolvedValue(undefined),
    revokeAllForUser: jest.fn().mockResolvedValue({ revoked: 0 }),
    logoutIdempotent: jest.fn().mockResolvedValue(undefined)
  };
});

// --- Subject under test ---------------------------------------------------

const jwt = require('jsonwebtoken');

const {
  logout,
  logoutAll,
  refresh
} = require('../../src/controllers/auth.controller');
const User = require('../../src/models/User');
const sessionService = require('../../src/services/session.service');
const auditLogger = require('../../src/middleware/audit.logger');

// --- Helpers --------------------------------------------------------------

function buildRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis()
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  // Default isRevoked to false so refresh tests don't trip the SESSION_REVOKED
  // branch unless they explicitly override.
  sessionService.isRevoked.mockResolvedValue(false);
  sessionService.revokeAllForUser.mockResolvedValue({ revoked: 0 });
  sessionService.logoutIdempotent.mockResolvedValue(undefined);
});

// --- Tests ----------------------------------------------------------------

describe('AuthController.logout (task 6.5)', () => {
  it('responds 200 and delegates to sessionService.logoutIdempotent with the refresh token', async () => {
    const req = {
      body: { refreshToken: 'refresh-token-abc' },
      user: { userId: 'user-1' }
    };
    const res = buildRes();

    await logout(req, res);

    // The service call drives the persistent revocation (and the in-memory
    // set mutation). The controller MUST pass the raw refresh-token string.
    expect(sessionService.logoutIdempotent).toHaveBeenCalledTimes(1);
    expect(sessionService.logoutIdempotent).toHaveBeenCalledWith(
      'refresh-token-abc'
    );

    // Requirement 3.4: always 200, never an error envelope.
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true })
    );
  });

  it('still responds 200 when no refreshToken is supplied (idempotence)', async () => {
    const req = { body: {}, user: { userId: 'user-1' } };
    const res = buildRes();

    await logout(req, res);

    // The service is invoked with `undefined` and absorbs the missing token
    // silently — the controller still emits the 200.
    expect(sessionService.logoutIdempotent).toHaveBeenCalledTimes(1);
    expect(sessionService.logoutIdempotent).toHaveBeenCalledWith(undefined);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true })
    );
  });

  it('never throws even when sessionService.logoutIdempotent rejects', async () => {
    // The service is documented as never-throwing, but the controller wraps
    // the call defensively. A rejection here MUST still surface a 200.
    sessionService.logoutIdempotent.mockRejectedValueOnce(
      new Error('boom — should be swallowed')
    );

    const req = {
      body: { refreshToken: 'refresh-token-abc' },
      user: { userId: 'user-1' }
    };
    const res = buildRes();

    await expect(logout(req, res)).resolves.not.toThrow();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true })
    );
  });

  it('emits the existing logout audit entry when the request is authenticated', async () => {
    const req = {
      body: { refreshToken: 'refresh-token-abc' },
      user: { userId: 'user-1' }
    };
    const res = buildRes();

    await logout(req, res);

    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        actionType: 'logout',
        outcome: 'success'
      })
    );
  });
});

describe('AuthController.logoutAll (task 6.5)', () => {
  it('calls sessionService.revokeAllForUser with the authenticated userId and reason logout_all', async () => {
    sessionService.revokeAllForUser.mockResolvedValueOnce({ revoked: 3 });

    const req = { user: { userId: 'user-42' } };
    const res = buildRes();

    await logoutAll(req, res);

    expect(sessionService.revokeAllForUser).toHaveBeenCalledTimes(1);
    expect(sessionService.revokeAllForUser).toHaveBeenCalledWith({
      userId: 'user-42',
      reason: 'logout_all'
    });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ revoked: 3 });
  });

  it('responds with revoked: 0 when the service returns 0', async () => {
    sessionService.revokeAllForUser.mockResolvedValueOnce({ revoked: 0 });

    const req = { user: { userId: 'user-42' } };
    const res = buildRes();

    await logoutAll(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ revoked: 0 });
  });

  it('emits a logout_all audit entry with the revoked count in details', async () => {
    sessionService.revokeAllForUser.mockResolvedValueOnce({ revoked: 5 });

    const req = { user: { userId: 'user-42' } };
    const res = buildRes();

    await logoutAll(req, res);

    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-42',
        actionType: 'logout_all',
        resourceType: 'user',
        resourceId: 'user-42',
        outcome: 'success',
        details: { revoked: 5 }
      })
    );
  });

  it('responds 500 INTERNAL_ERROR when sessionService.revokeAllForUser rejects', async () => {
    sessionService.revokeAllForUser.mockRejectedValueOnce(
      new Error('mongo unavailable')
    );

    const req = { user: { userId: 'user-42' } };
    const res = buildRes();

    await logoutAll(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INTERNAL_ERROR' })
    );
    // The audit entry MUST NOT be emitted when the underlying revocation
    // failed — Requirement 3.5 ties the entry to a successful logout-all.
    expect(auditLogger.log).not.toHaveBeenCalled();
  });
});

describe('AuthController.refresh — SESSION_REVOKED check (task 6.5)', () => {
  it('rejects with 401 SESSION_REVOKED when the refresh-token jti is in the revocation list', async () => {
    jwt.verify.mockReturnValueOnce({
      userId: 'user-7',
      type: 'refresh',
      jti: 'revoked-jti-1'
    });
    sessionService.isRevoked.mockResolvedValueOnce(true);

    const req = { body: { refreshToken: 'valid-but-revoked-token' } };
    const res = buildRes();

    await refresh(req, res);

    expect(sessionService.isRevoked).toHaveBeenCalledWith('revoked-jti-1');
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SESSION_REVOKED' })
    );
    // No new access token may be issued when the session is revoked.
    expect(jwt.sign).not.toHaveBeenCalled();
    // User lookup MUST NOT happen — the revocation check short-circuits.
    expect(User.findById).not.toHaveBeenCalled();
  });

  it('accepts and issues a new access token when the jti is not in the revocation list', async () => {
    jwt.verify.mockReturnValueOnce({
      userId: 'user-7',
      type: 'refresh',
      jti: 'live-jti-1'
    });
    sessionService.isRevoked.mockResolvedValueOnce(false);

    User.findById.mockResolvedValueOnce({
      _id: 'user-7',
      email: 'user7@example.com',
      role: 'investigator',
      isLocked: false
    });
    jwt.sign.mockReturnValueOnce('fresh-access-token');

    const req = { body: { refreshToken: 'valid-token' } };
    const res = buildRes();

    await refresh(req, res);

    expect(sessionService.isRevoked).toHaveBeenCalledWith('live-jti-1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ accessToken: 'fresh-access-token' });
  });

  it('rejects with 401 SESSION_REVOKED even when the signature fails to verify but the embedded jti is revoked', async () => {
    // Requirement 3.3 promises that revocation outranks signature failure.
    // The controller falls back to `jwt.decode` (no verification) and
    // consults the revocation list before returning INVALID_TOKEN.
    jwt.verify.mockImplementationOnce(() => {
      const err = new Error('invalid signature');
      err.name = 'JsonWebTokenError';
      throw err;
    });
    jwt.decode.mockReturnValueOnce({
      userId: 'user-7',
      type: 'refresh',
      jti: 'revoked-jti-bad-sig'
    });
    sessionService.isRevoked.mockResolvedValueOnce(true);

    const req = { body: { refreshToken: 'tampered-but-revoked-token' } };
    const res = buildRes();

    await refresh(req, res);

    expect(sessionService.isRevoked).toHaveBeenCalledWith(
      'revoked-jti-bad-sig'
    );
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SESSION_REVOKED' })
    );
  });

  it('returns INVALID_TOKEN when the signature fails AND the jti is not revoked', async () => {
    jwt.verify.mockImplementationOnce(() => {
      const err = new Error('invalid signature');
      err.name = 'JsonWebTokenError';
      throw err;
    });
    jwt.decode.mockReturnValueOnce({
      userId: 'user-7',
      type: 'refresh',
      jti: 'live-jti-bad-sig'
    });
    sessionService.isRevoked.mockResolvedValueOnce(false);

    const req = { body: { refreshToken: 'tampered-token' } };
    const res = buildRes();

    await refresh(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INVALID_TOKEN' })
    );
  });
});
