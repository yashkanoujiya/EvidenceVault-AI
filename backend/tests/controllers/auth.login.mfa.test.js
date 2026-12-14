/**
 * Unit tests for the MFA / disabled-account / refresh-token-jti extensions
 * to the `login` handler in `auth.controller.js` (task 6.3).
 *
 * Covers:
 *   - `user.isDisabled === true` → 403 ACCOUNT_DISABLED
 *   - role ∈ MFA_REQUIRED_ROLES AND `mfaEnabled === false` → 403
 *     MFA_ENROLLMENT_REQUIRED
 *   - `mfaEnabled === true` → 200 { mfaRequired: true, challengeToken } and
 *     no access/refresh tokens are issued
 *   - normal login → 200 with accessToken + refreshToken; the refresh token
 *     is signed with a 128-bit `jti` claim and that jti is recorded via
 *     `sessionService.recordIssuedJti`
 *   - `user.mustChangePassword === true` → access-token payload contains
 *     `mustChangePassword: true`
 *
 * Validates: Requirements 2.4, 2.9, 3.2, 4.7, 4.10
 *
 * Mocks: `mfaService`, `sessionService`, `auditLogger`, `User`,
 * `bcryptjs`, and `jsonwebtoken`. The `User` model is mocked rather than
 * exercised against Mongo so the controller can be tested in isolation.
 */

// --- Mocks ----------------------------------------------------------------

jest.mock('../../src/models/User');
jest.mock('bcryptjs');
jest.mock('jsonwebtoken');

jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));

jest.mock('../../src/services/mfa.service', () => ({
  issueChallenge: jest.fn()
}));

jest.mock('../../src/services/session.service', () => {
  const inMemorySet = new Set();
  return {
    _getInvalidatedTokens: () => inMemorySet,
    recordIssuedJti: jest.fn(),
    isRevoked: jest.fn().mockResolvedValue(false),
    revoke: jest.fn().mockResolvedValue(undefined),
    revokeAllForUser: jest.fn().mockResolvedValue(undefined),
    logoutIdempotent: jest.fn().mockResolvedValue(undefined)
  };
});

// passwordRecoveryService is imported by the controller at module load —
// stub it so the require chain succeeds without touching Mongo.
jest.mock('../../src/services/passwordRecovery.service', () => ({
  requestRecovery: jest.fn(),
  redeem: jest.fn(),
  invalidateAllForUser: jest.fn()
}));

// --- Subject under test ---------------------------------------------------

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const { login } = require('../../src/controllers/auth.controller');
const User = require('../../src/models/User');
const appConfig = require('../../src/config/app.config');
const mfaService = require('../../src/services/mfa.service');
const sessionService = require('../../src/services/session.service');

// --- Helpers --------------------------------------------------------------

function buildRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis()
  };
}

function buildUser(overrides = {}) {
  return {
    _id: 'user-id-1',
    email: 'investigator@example.com',
    passwordHash: '$2a$12$hashedpassword',
    role: 'investigator',
    firstName: 'Ada',
    lastName: 'Lovelace',
    isLocked: false,
    failedAttempts: 0,
    lockedUntil: null,
    isDisabled: false,
    mfaEnabled: false,
    mustChangePassword: false,
    save: jest.fn().mockResolvedValue(true),
    ...overrides
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  // Default to a happy bcrypt path; specific tests override per-case.
  bcrypt.compare.mockResolvedValue(true);
});

// --- Tests ----------------------------------------------------------------

describe('AuthController.login (task 6.3)', () => {
  it('returns 403 ACCOUNT_DISABLED when user.isDisabled === true', async () => {
    const user = buildUser({ isDisabled: true });
    User.findOne.mockResolvedValue(user);

    const req = { body: { email: user.email, password: 'correct-horse' } };
    const res = buildRes();

    await login(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'ACCOUNT_DISABLED'
      })
    );
    // Disabled accounts MUST NOT receive access or refresh tokens, and the
    // jti registry MUST NOT be touched.
    expect(jwt.sign).not.toHaveBeenCalled();
    expect(sessionService.recordIssuedJti).not.toHaveBeenCalled();
    expect(mfaService.issueChallenge).not.toHaveBeenCalled();
  });

  it('returns 403 MFA_ENROLLMENT_REQUIRED when role ∈ MFA_REQUIRED_ROLES and mfaEnabled === false', async () => {
    const originalRoles = appConfig.mfaRequiredRoles;
    appConfig.mfaRequiredRoles = ['admin'];

    try {
      const user = buildUser({ role: 'admin', mfaEnabled: false });
      User.findOne.mockResolvedValue(user);

      const req = { body: { email: user.email, password: 'correct-horse' } };
      const res = buildRes();

      await login(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'MFA_ENROLLMENT_REQUIRED'
        })
      );
      expect(jwt.sign).not.toHaveBeenCalled();
      expect(sessionService.recordIssuedJti).not.toHaveBeenCalled();
      expect(mfaService.issueChallenge).not.toHaveBeenCalled();
    } finally {
      appConfig.mfaRequiredRoles = originalRoles;
    }
  });

  it('returns 200 { mfaRequired: true, challengeToken } when mfaEnabled === true and issues no tokens', async () => {
    const user = buildUser({ mfaEnabled: true });
    User.findOne.mockResolvedValue(user);
    mfaService.issueChallenge.mockReturnValue('mfa-challenge-jwt');

    const req = { body: { email: user.email, password: 'correct-horse' } };
    const res = buildRes();

    await login(req, res);

    expect(mfaService.issueChallenge).toHaveBeenCalledWith(user._id);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      mfaRequired: true,
      challengeToken: 'mfa-challenge-jwt'
    });

    // Critically: no access or refresh token is signed, and no jti is
    // recorded — those are deferred to the /auth/mfa/verify path.
    expect(jwt.sign).not.toHaveBeenCalled();
    expect(sessionService.recordIssuedJti).not.toHaveBeenCalled();

    // The password-correct path still resets failedAttempts and updates
    // lastLogin even though tokens aren't issued (Requirement 2.4 — the
    // password verified, only the second factor is missing).
    expect(user.save).toHaveBeenCalled();
    expect(user.failedAttempts).toBe(0);
    expect(user.lastLogin).toBeInstanceOf(Date);
  });

  it('issues access + refresh tokens on a normal login and records the refresh-token jti', async () => {
    const user = buildUser();
    User.findOne.mockResolvedValue(user);

    jwt.sign
      .mockReturnValueOnce('access-token-abc')
      .mockReturnValueOnce('refresh-token-xyz');

    const req = { body: { email: user.email, password: 'correct-horse' } };
    const res = buildRes();

    await login(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: 'access-token-abc',
        refreshToken: 'refresh-token-xyz',
        user: expect.objectContaining({
          id: user._id,
          email: user.email,
          role: user.role
        })
      })
    );

    // Two jwt.sign calls: access then refresh.
    expect(jwt.sign).toHaveBeenCalledTimes(2);
    const refreshCall = jwt.sign.mock.calls[1];
    const refreshPayload = refreshCall[0];
    expect(refreshPayload.userId).toBe(user._id);
    expect(refreshPayload.type).toBe('refresh');
    expect(typeof refreshPayload.jti).toBe('string');
    // 128 bits → 16 bytes → 32 hex characters.
    expect(refreshPayload.jti).toHaveLength(32);
    expect(refreshPayload.jti).toMatch(/^[0-9a-f]{32}$/);
    expect(refreshCall[1]).toBe(appConfig.jwtRefreshSecret);
    expect(refreshCall[2]).toEqual(
      expect.objectContaining({ expiresIn: appConfig.jwtRefreshExpiresIn })
    );

    // The same jti must be recorded via sessionService.recordIssuedJti.
    expect(sessionService.recordIssuedJti).toHaveBeenCalledTimes(1);
    const registryArg = sessionService.recordIssuedJti.mock.calls[0][0];
    expect(registryArg.jti).toBe(refreshPayload.jti);
    expect(registryArg.userId).toBe(user._id);
    expect(registryArg.expiresAt).toBeInstanceOf(Date);
    // `expiresAt` must be in the future.
    expect(registryArg.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('includes mustChangePassword: true in the access-token payload when the user is flagged for forced reset', async () => {
    const user = buildUser({ mustChangePassword: true });
    User.findOne.mockResolvedValue(user);

    jwt.sign
      .mockReturnValueOnce('access-token-with-flag')
      .mockReturnValueOnce('refresh-token-irrelevant');

    const req = { body: { email: user.email, password: 'correct-horse' } };
    const res = buildRes();

    await login(req, res);

    expect(res.status).toHaveBeenCalledWith(200);

    // First jwt.sign call is the access token. Inspect the payload it was
    // signed with — the controller stamps mustChangePassword: true into
    // the claims when the user has been flagged.
    const accessCall = jwt.sign.mock.calls[0];
    const accessPayload = accessCall[0];
    expect(accessPayload).toEqual(
      expect.objectContaining({
        userId: user._id,
        email: user.email,
        role: user.role,
        mustChangePassword: true
      })
    );
    expect(accessCall[1]).toBe(appConfig.jwtSecret);
    expect(accessCall[2]).toEqual(
      expect.objectContaining({ expiresIn: appConfig.jwtExpiresIn })
    );
  });

  it('does NOT include mustChangePassword in the access-token payload when the user is not flagged', async () => {
    // Negative companion case to the above — confirms the claim is
    // omitted (not set to false / null) on the default code path so the
    // frontend guard remains a strict presence check.
    const user = buildUser({ mustChangePassword: false });
    User.findOne.mockResolvedValue(user);

    jwt.sign
      .mockReturnValueOnce('access-token-no-flag')
      .mockReturnValueOnce('refresh-token-irrelevant');

    const req = { body: { email: user.email, password: 'correct-horse' } };
    const res = buildRes();

    await login(req, res);

    const accessPayload = jwt.sign.mock.calls[0][0];
    expect(accessPayload).not.toHaveProperty('mustChangePassword');
  });
});
