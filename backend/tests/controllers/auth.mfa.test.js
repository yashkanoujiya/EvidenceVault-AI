/**
 * Unit tests for the MFA handlers in `auth.controller.js` (task 6.4).
 *
 * Covers:
 *   - mfaEnroll     → 200 + service result; emits `mfa_enrolled` audit
 *   - mfaEnroll     → 409 MFA_ALREADY_ENROLLED on MfaAlreadyEnrolledError
 *   - mfaActivate   → 200 + `mfa_activated` audit on success
 *   - mfaVerify     → 200 with access/refresh tokens, jti recorded,
 *                     `mfa_verified` audit emitted
 *   - mfaVerify     → 401 MFA_CHALLENGE_INVALID on MfaChallengeInvalidError
 *   - mfaDisable    → 200 + `mfa_disabled` audit on success
 *   - mfaDisable    → 403 MFA_ENROLLMENT_REQUIRED for protected role
 *
 * Mocks: `User`, `mfaService`, `sessionService`, `jsonwebtoken`,
 * `auditLogger`, `passwordRecoveryService`, `bcryptjs`.
 *
 * Validates: Requirements 2.1, 2.3, 2.5, 2.8, 2.12, 3.2, 4.10
 */

// --- Mocks ----------------------------------------------------------------

jest.mock('../../src/models/User');
jest.mock('jsonwebtoken');
jest.mock('bcryptjs');

jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));

// `mfaService` mock surface: only the methods the controller calls plus the
// error classes it branches on. The error constructors mirror the real
// service's shape (`name`, `statusCode`, `code`).
jest.mock('../../src/services/mfa.service', () => {
  class NamedError extends Error {
    constructor(name, code, statusCode, message) {
      super(message || code);
      this.name = name;
      this.code = code;
      this.statusCode = statusCode;
    }
  }
  return {
    enroll: jest.fn(),
    activate: jest.fn(),
    issueChallenge: jest.fn(),
    verify: jest.fn(),
    disable: jest.fn(),
    adminReset: jest.fn(),
    // Error class constructors used by the controller's `err.name` branches.
    MfaAlreadyEnrolledError: class extends NamedError {
      constructor() { super('MfaAlreadyEnrolledError', 'MFA_ALREADY_ENROLLED', 409); }
    },
    UserNotFoundError: class extends NamedError {
      constructor() { super('UserNotFoundError', 'USER_NOT_FOUND', 404); }
    },
    MfaCodeInvalidError: class extends NamedError {
      constructor() { super('MfaCodeInvalidError', 'MFA_CODE_INVALID', 400); }
    },
    MfaNotPendingError: class extends NamedError {
      constructor() { super('MfaNotPendingError', 'MFA_NOT_PENDING', 409); }
    },
    MfaChallengeInvalidError: class extends NamedError {
      constructor(code = 'MFA_CHALLENGE_INVALID') {
        super('MfaChallengeInvalidError', code, 401);
      }
    },
    MfaChallengeFailedError: class extends NamedError {
      constructor() { super('MfaChallengeFailedError', 'MFA_CHALLENGE_FAILED', 401); }
    },
    MfaNotEnabledError: class extends NamedError {
      constructor() { super('MfaNotEnabledError', 'MFA_NOT_ENABLED', 409); }
    },
    MfaEnrollmentRequiredError: class extends NamedError {
      constructor() { super('MfaEnrollmentRequiredError', 'MFA_ENROLLMENT_REQUIRED', 403); }
    }
  };
});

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

// `passwordRecoveryService` is imported by auth.controller at module load —
// stub it so the require chain succeeds without touching Mongo.
jest.mock('../../src/services/passwordRecovery.service', () => ({
  requestRecovery: jest.fn(),
  redeem: jest.fn(),
  invalidateAllForUser: jest.fn()
}));

// --- Subject under test ---------------------------------------------------

const jwt = require('jsonwebtoken');

const {
  mfaEnroll,
  mfaActivate,
  mfaVerify,
  mfaDisable
} = require('../../src/controllers/auth.controller');
const User = require('../../src/models/User');
const appConfig = require('../../src/config/app.config');
const mfaService = require('../../src/services/mfa.service');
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
});

// --- mfaEnroll ------------------------------------------------------------

describe('AuthController.mfaEnroll (task 6.4)', () => {
  it('responds 200 with the service result and emits an mfa_enrolled audit entry', async () => {
    const userId = 'user-1';
    mfaService.enroll.mockResolvedValueOnce({
      otpauthUri: 'otpauth://totp/EvidenceVault:u@e.com?secret=ABC',
      secretBase32: 'ABCDEFGHIJKLMNOP',
      recoveryCodes: ['ABCDE12345', 'FGHIJ67890']
    });

    const req = { user: { userId } };
    const res = buildRes();

    await mfaEnroll(req, res);

    expect(mfaService.enroll).toHaveBeenCalledWith(userId);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      otpauthUri: 'otpauth://totp/EvidenceVault:u@e.com?secret=ABC',
      secretBase32: 'ABCDEFGHIJKLMNOP',
      recoveryCodes: ['ABCDE12345', 'FGHIJ67890']
    });

    // Best-effort audit: emitted with actionType `mfa_enrolled` against the
    // current user (Requirement 2.12).
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: String(userId),
        actionType: 'mfa_enrolled',
        outcome: 'success'
      })
    );
  });

  it('responds 409 MFA_ALREADY_ENROLLED when the service throws MfaAlreadyEnrolledError', async () => {
    mfaService.enroll.mockRejectedValueOnce(
      new mfaService.MfaAlreadyEnrolledError()
    );

    const req = { user: { userId: 'user-1' } };
    const res = buildRes();

    await mfaEnroll(req, res);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'MFA_ALREADY_ENROLLED' })
    );
    // No audit emission on the error path.
    expect(auditLogger.log).not.toHaveBeenCalled();
  });
});

// --- mfaActivate ----------------------------------------------------------

describe('AuthController.mfaActivate (task 6.4)', () => {
  it('responds 200 { success: true } and emits an mfa_activated audit entry', async () => {
    const userId = 'user-1';
    mfaService.activate.mockResolvedValueOnce({ userId });

    const req = { user: { userId }, body: { code: '123456' } };
    const res = buildRes();

    await mfaActivate(req, res);

    expect(mfaService.activate).toHaveBeenCalledWith(userId, '123456');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true });

    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: String(userId),
        actionType: 'mfa_activated',
        outcome: 'success'
      })
    );
  });
});

// --- mfaVerify ------------------------------------------------------------

describe('AuthController.mfaVerify (task 6.4)', () => {
  it('issues access + refresh tokens, records the jti, emits mfa_verified, and returns the login-shaped body', async () => {
    const userDoc = {
      _id: 'user-1',
      email: 'u@example.com',
      role: 'investigator',
      firstName: 'Ada',
      lastName: 'Lovelace',
      mustChangePassword: false
    };

    mfaService.verify.mockResolvedValueOnce({
      userId: userDoc._id,
      recoveryCodesExhausted: false
    });
    User.findById.mockResolvedValueOnce(userDoc);

    jwt.sign
      .mockReturnValueOnce('access-token-abc')
      .mockReturnValueOnce('refresh-token-xyz');

    const req = {
      body: { challengeToken: 'challenge-jwt', code: '654321' }
    };
    const res = buildRes();

    await mfaVerify(req, res);

    expect(mfaService.verify).toHaveBeenCalledWith({
      challengeToken: 'challenge-jwt',
      code: '654321'
    });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: 'access-token-abc',
        refreshToken: 'refresh-token-xyz',
        recoveryCodesExhausted: false,
        user: expect.objectContaining({
          id: userDoc._id,
          email: userDoc.email,
          role: userDoc.role,
          firstName: userDoc.firstName,
          lastName: userDoc.lastName
        })
      })
    );

    // Two jwt.sign calls: access then refresh. The refresh token must
    // carry a 128-bit jti (Requirement 3.2).
    expect(jwt.sign).toHaveBeenCalledTimes(2);
    const refreshCall = jwt.sign.mock.calls[1];
    const refreshPayload = refreshCall[0];
    expect(refreshPayload.userId).toBe(userDoc._id);
    expect(refreshPayload.type).toBe('refresh');
    expect(typeof refreshPayload.jti).toBe('string');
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
    expect(registryArg.userId).toBe(userDoc._id);
    expect(registryArg.expiresAt).toBeInstanceOf(Date);
    expect(registryArg.expiresAt.getTime()).toBeGreaterThan(Date.now());

    // Best-effort audit emission (Requirement 2.12).
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: String(userDoc._id),
        actionType: 'mfa_verified',
        outcome: 'success'
      })
    );
  });

  it('responds 401 MFA_CHALLENGE_INVALID when the service throws MfaChallengeInvalidError', async () => {
    mfaService.verify.mockRejectedValueOnce(
      new mfaService.MfaChallengeInvalidError('MFA_CHALLENGE_INVALID')
    );

    const req = { body: { challengeToken: 'bad-token', code: '000000' } };
    const res = buildRes();

    await mfaVerify(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'MFA_CHALLENGE_INVALID' })
    );

    // No tokens issued, no jti recorded, no audit emission on the error path.
    expect(jwt.sign).not.toHaveBeenCalled();
    expect(sessionService.recordIssuedJti).not.toHaveBeenCalled();
    expect(auditLogger.log).not.toHaveBeenCalled();
  });
});

// --- mfaDisable -----------------------------------------------------------

describe('AuthController.mfaDisable (task 6.4)', () => {
  it('responds 200 { success: true } and emits an mfa_disabled audit entry on success', async () => {
    const userId = 'user-1';
    mfaService.disable.mockResolvedValueOnce({ userId });

    const req = { user: { userId }, body: { code: '123456' } };
    const res = buildRes();

    await mfaDisable(req, res);

    expect(mfaService.disable).toHaveBeenCalledWith(userId, '123456');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true });

    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: String(userId),
        actionType: 'mfa_disabled',
        outcome: 'success'
      })
    );
  });

  it('responds 403 MFA_ENROLLMENT_REQUIRED when the user role is in MFA_REQUIRED_ROLES', async () => {
    // The service performs the gating check (the role list lives in
    // appConfig and the service consults it) and surfaces
    // MfaEnrollmentRequiredError. The controller's job is to map the
    // error.name onto the canonical 403 envelope.
    mfaService.disable.mockRejectedValueOnce(
      new mfaService.MfaEnrollmentRequiredError()
    );

    const req = { user: { userId: 'admin-1' }, body: { code: '123456' } };
    const res = buildRes();

    await mfaDisable(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'MFA_ENROLLMENT_REQUIRED' })
    );

    // No audit emission on the error path.
    expect(auditLogger.log).not.toHaveBeenCalled();
  });
});
