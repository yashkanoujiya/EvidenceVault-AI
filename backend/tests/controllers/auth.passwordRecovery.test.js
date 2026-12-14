/**
 * Unit tests for the password-recovery handlers in auth.controller.js.
 *
 * Covers task 6.2 (Wire `POST /auth/forgot-password` and
 * `POST /auth/reset-password`):
 *
 *   - forgot-password validation surface (missing/empty/oversize email)
 *   - forgot-password constant 202 acknowledgement on the happy path
 *   - reset-password validation surface (missing token, short password)
 *   - reset-password success path with audit emission
 *   - reset-password RecoveryError mapping (RESET_TOKEN_INVALID → 400)
 *
 * The PasswordRecoveryService and AuditLogger are both mocked: this test
 * file exercises the controller in isolation and does not touch Mongo. The
 * RecoveryError class is re-exported by the service module, so the mock
 * exposes a constructor that mirrors its public surface for the
 * RESET_TOKEN_INVALID test.
 */

// --- Mocks ---------------------------------------------------------------

// PasswordRecoveryService mock. The service is consumed by the controller
// only via `requestRecovery`, `redeem`, and `RecoveryError`, so the mock
// surface stays minimal.
jest.mock('../../src/services/passwordRecovery.service', () => {
  class RecoveryError extends Error {
    constructor(code, message, details) {
      super(message);
      this.name = 'RecoveryError';
      this.statusCode = 400;
      this.code = code;
      if (details !== undefined) this.details = details;
    }
  }
  return {
    requestRecovery: jest.fn(),
    redeem: jest.fn(),
    invalidateAllForUser: jest.fn(),
    RecoveryError
  };
});

// AuditLogger mock. The controller calls `auditLogger.log` inside try/catch
// blocks so the default mock returning a resolved promise is sufficient for
// the success cases; tests that need to assert non-emission inspect call
// counts directly.
jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));

// SessionService mock. The controller transitively imports the auth
// controller which imports session.service — the only piece the controller
// reads from the session service at module-load time is the in-memory
// invalidated-tokens Set, so the mock provides that helper.
jest.mock('../../src/services/session.service', () => {
  const inMemorySet = new Set();
  return {
    _getInvalidatedTokens: () => inMemorySet,
    isRevoked: jest.fn().mockResolvedValue(false),
    revoke: jest.fn().mockResolvedValue(undefined),
    revokeAllForUser: jest.fn().mockResolvedValue(undefined),
    recordIssuedJti: jest.fn(),
    logoutIdempotent: jest.fn().mockResolvedValue(undefined)
  };
});

// --- Subject under test ---------------------------------------------------

const {
  forgotPassword,
  resetPassword
} = require('../../src/controllers/auth.controller');
const passwordRecoveryService = require('../../src/services/passwordRecovery.service');
const auditLogger = require('../../src/middleware/audit.logger');

// --- Helpers --------------------------------------------------------------

function buildRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis()
  };
}

function buildReq(body) {
  return { body: body || {} };
}

beforeEach(() => {
  jest.clearAllMocks();
});

// --- forgot-password ------------------------------------------------------

describe('AuthController.forgotPassword', () => {
  it('responds 202 with the constant acknowledgement body for a valid email', async () => {
    passwordRecoveryService.requestRecovery.mockResolvedValueOnce({
      delivered: true
    });

    const req = buildReq({ email: 'investigator@example.com' });
    const res = buildRes();

    await forgotPassword(req, res);

    expect(passwordRecoveryService.requestRecovery).toHaveBeenCalledTimes(1);
    const callArg = passwordRecoveryService.requestRecovery.mock.calls[0][0];
    expect(callArg).toEqual(
      expect.objectContaining({ email: 'investigator@example.com' })
    );
    expect(typeof callArg.requestStartedAt).toBe('number');

    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json).toHaveBeenCalledWith({
      message:
        'If an account with that email exists, a recovery link has been sent.'
    });
  });

  it('returns 400 VALIDATION_ERROR when email is missing or empty', async () => {
    const cases = [
      buildReq({}),
      buildReq({ email: '' }),
      buildReq({ email: '   ' })
    ];

    for (const req of cases) {
      const res = buildRes();
      // eslint-disable-next-line no-await-in-loop
      await forgotPassword(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { field: 'email' }
        })
      );
    }

    // Validation must short-circuit before the service is invoked.
    expect(passwordRecoveryService.requestRecovery).not.toHaveBeenCalled();
  });

  it('returns 400 VALIDATION_ERROR when email length exceeds 254 characters', async () => {
    // 255-char email, well past RFC 5321's 254 ceiling.
    const longLocal = 'a'.repeat(245); // 245 chars + "@x.example" (10) = 255 chars.
    const oversize = `${longLocal}@x.example`;
    expect(oversize.length).toBe(255);

    const req = buildReq({ email: oversize });
    const res = buildRes();

    await forgotPassword(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: { field: 'email' }
      })
    );
    expect(passwordRecoveryService.requestRecovery).not.toHaveBeenCalled();
  });

  it('returns the constant 202 body even if the service throws', async () => {
    // Defensive: an unexpected escape from the service must not change the
    // response shape (Requirement 1.1 enumeration resistance).
    passwordRecoveryService.requestRecovery.mockRejectedValueOnce(
      new Error('boom')
    );

    const req = buildReq({ email: 'someone@example.com' });
    const res = buildRes();

    await forgotPassword(req, res);

    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json).toHaveBeenCalledWith({
      message:
        'If an account with that email exists, a recovery link has been sent.'
    });
  });
});

// --- reset-password -------------------------------------------------------

describe('AuthController.resetPassword', () => {
  it('responds 200 with audit emission on a successful redeem', async () => {
    passwordRecoveryService.redeem.mockResolvedValueOnce({
      userId: '507f1f77bcf86cd799439011'
    });

    const req = buildReq({
      token: 'a'.repeat(64),
      newPassword: 'CorrectHorseBatteryStaple!'
    });
    const res = buildRes();

    await resetPassword(req, res);

    expect(passwordRecoveryService.redeem).toHaveBeenCalledWith({
      rawToken: 'a'.repeat(64),
      newPassword: 'CorrectHorseBatteryStaple!'
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true });

    // Audit emitted with the userId returned by the service.
    expect(auditLogger.log).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: '507f1f77bcf86cd799439011',
        actionType: 'password_reset_completed',
        resourceType: 'user',
        resourceId: '507f1f77bcf86cd799439011',
        outcome: 'success'
      })
    );
  });

  it('returns 400 VALIDATION_ERROR when the token is missing', async () => {
    const req = buildReq({ newPassword: 'CorrectHorseBatteryStaple!' });
    const res = buildRes();

    await resetPassword(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: { field: 'token' }
      })
    );
    expect(passwordRecoveryService.redeem).not.toHaveBeenCalled();
    expect(auditLogger.log).not.toHaveBeenCalled();
  });

  it('returns 400 VALIDATION_ERROR when the new password is shorter than 8 characters', async () => {
    const req = buildReq({
      token: 'a'.repeat(64),
      newPassword: 'short' // 5 chars
    });
    const res = buildRes();

    await resetPassword(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: { field: 'newPassword' }
      })
    );
    expect(passwordRecoveryService.redeem).not.toHaveBeenCalled();
  });

  it('returns 400 RESET_TOKEN_INVALID when the service raises that RecoveryError', async () => {
    const { RecoveryError } = passwordRecoveryService;
    passwordRecoveryService.redeem.mockRejectedValueOnce(
      new RecoveryError('RESET_TOKEN_INVALID', 'Reset token is invalid')
    );

    const req = buildReq({
      token: 'b'.repeat(64),
      newPassword: 'CorrectHorseBatteryStaple!'
    });
    const res = buildRes();

    await resetPassword(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'RESET_TOKEN_INVALID'
      })
    );
    expect(auditLogger.log).not.toHaveBeenCalled();
  });
});
