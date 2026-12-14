/**
 * Unit tests for the `changePassword` handler in `auth.controller.js`
 * (task 6.8).
 *
 * Covers:
 *   - missing fields                           → 400 VALIDATION_ERROR
 *   - newPassword too short                    → 400 VALIDATION_ERROR
 *   - wrong current password                   → 401 INVALID_CREDENTIALS;
 *                                                `mustChangePassword` NOT
 *                                                cleared
 *   - successful change                        → 200 { success: true };
 *                                                passwordHash updated AND
 *                                                `mustChangePassword`
 *                                                cleared in a single
 *                                                `User.updateOne` call
 *   - user not found                           → 401 INVALID_CREDENTIALS
 *
 * The atomicity invariant from the task brief — "Under no error condition
 * is `mustChangePassword` cleared" — is asserted across the validation,
 * wrong-password, and missing-user paths by checking that
 * `User.updateOne` was never called on those paths.
 *
 * Validates: Requirements 4.10
 *
 * Mocks: `User`, `bcryptjs`, `jsonwebtoken`, `audit.logger`, `mfa.service`,
 * `session.service`, `passwordRecovery.service`. The User model is mocked
 * rather than exercised against Mongo so the controller can be tested in
 * isolation.
 */

// --- Mocks ----------------------------------------------------------------

jest.mock('../../src/models/User');
jest.mock('bcryptjs');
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

const bcrypt = require('bcryptjs');
const { changePassword } = require('../../src/controllers/auth.controller');
const User = require('../../src/models/User');

// --- Helpers --------------------------------------------------------------

function buildRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis()
  };
}

function buildReq({ userId = 'user-1', body = {} } = {}) {
  return { user: { userId }, body };
}

beforeEach(() => {
  jest.clearAllMocks();
});

// --- changePassword: validation -------------------------------------------

describe('AuthController.changePassword: validation', () => {
  it('responds 400 VALIDATION_ERROR when currentPassword is missing', async () => {
    const req = buildReq({ body: { newPassword: 'newPassword123' } });
    const res = buildRes();

    await changePassword(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: expect.objectContaining({ field: 'currentPassword' })
      })
    );
    // No state change — the user document is never loaded and updateOne is
    // never called, so `mustChangePassword` cannot be cleared on this path.
    expect(User.findById).not.toHaveBeenCalled();
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  it('responds 400 VALIDATION_ERROR when newPassword is missing', async () => {
    const req = buildReq({ body: { currentPassword: 'currentPass1' } });
    const res = buildRes();

    await changePassword(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: expect.objectContaining({ field: 'newPassword' })
      })
    );
    expect(User.findById).not.toHaveBeenCalled();
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  it('responds 400 VALIDATION_ERROR when newPassword is shorter than 8 chars', async () => {
    const req = buildReq({
      body: { currentPassword: 'currentPass1', newPassword: 'short' }
    });
    const res = buildRes();

    await changePassword(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: expect.objectContaining({ field: 'newPassword' })
      })
    );
    // Atomicity invariant: validation failure must not load or mutate the
    // user document.
    expect(User.findById).not.toHaveBeenCalled();
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  it('responds 400 VALIDATION_ERROR when newPassword exceeds 128 chars', async () => {
    const req = buildReq({
      body: {
        currentPassword: 'currentPass1',
        newPassword: 'a'.repeat(129)
      }
    });
    const res = buildRes();

    await changePassword(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: expect.objectContaining({ field: 'newPassword' })
      })
    );
    expect(User.updateOne).not.toHaveBeenCalled();
  });
});

// --- changePassword: current-password verification ------------------------

describe('AuthController.changePassword: current-password verification', () => {
  it('responds 401 INVALID_CREDENTIALS when currentPassword does not match and does NOT clear mustChangePassword', async () => {
    const userDoc = {
      _id: 'user-1',
      passwordHash: '$2a$12$existinghash',
      mustChangePassword: true
    };
    User.findById.mockResolvedValueOnce(userDoc);
    bcrypt.compare.mockResolvedValueOnce(false); // wrong current password

    const req = buildReq({
      body: {
        currentPassword: 'wrongPassword',
        newPassword: 'newValidPass123'
      }
    });
    const res = buildRes();

    await changePassword(req, res);

    expect(bcrypt.compare).toHaveBeenCalledWith(
      'wrongPassword',
      userDoc.passwordHash
    );
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INVALID_CREDENTIALS' })
    );

    // Atomicity invariant from the task brief: "Under no error condition is
    // `mustChangePassword` cleared." On the wrong-password path the
    // controller must not call updateOne at all — neither the password
    // hash nor the flag may be modified.
    expect(User.updateOne).not.toHaveBeenCalled();
    expect(bcrypt.hash).not.toHaveBeenCalled();
  });

  it('responds 401 INVALID_CREDENTIALS when the user is not found and does NOT clear mustChangePassword', async () => {
    User.findById.mockResolvedValueOnce(null);

    const req = buildReq({
      body: {
        currentPassword: 'currentPass1',
        newPassword: 'newValidPass123'
      }
    });
    const res = buildRes();

    await changePassword(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INVALID_CREDENTIALS' })
    );

    // Atomicity invariant: missing-user path must not call bcrypt.compare,
    // bcrypt.hash, or User.updateOne. The flag stays whatever it was
    // (the user doesn't exist anyway, but we still assert no mutation
    // attempt is made).
    expect(bcrypt.compare).not.toHaveBeenCalled();
    expect(bcrypt.hash).not.toHaveBeenCalled();
    expect(User.updateOne).not.toHaveBeenCalled();
  });
});

// --- changePassword: success path -----------------------------------------

describe('AuthController.changePassword: success path', () => {
  it('responds 200 { success: true } and atomically updates passwordHash + clears mustChangePassword', async () => {
    const userDoc = {
      _id: 'user-1',
      passwordHash: '$2a$12$existinghash',
      mustChangePassword: true
    };
    User.findById.mockResolvedValueOnce(userDoc);
    bcrypt.compare.mockResolvedValueOnce(true); // current password matches
    bcrypt.hash.mockResolvedValueOnce('$2a$12$newhash');
    User.updateOne.mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });

    const req = buildReq({
      body: {
        currentPassword: 'currentPass1',
        newPassword: 'newValidPass123'
      }
    });
    const res = buildRes();

    await changePassword(req, res);

    // bcrypt.compare MUST be called with the supplied currentPassword
    // against the persisted hash.
    expect(bcrypt.compare).toHaveBeenCalledWith(
      'currentPass1',
      userDoc.passwordHash
    );

    // bcrypt.hash MUST use cost factor 12 per Requirement 4.10.
    expect(bcrypt.hash).toHaveBeenCalledWith('newValidPass123', 12);

    // The single updateOne call MUST set both `passwordHash` and clear
    // `mustChangePassword` — this is the atomicity invariant.
    expect(User.updateOne).toHaveBeenCalledTimes(1);
    const updateCall = User.updateOne.mock.calls[0];
    expect(updateCall[0]).toEqual({ _id: userDoc._id });
    expect(updateCall[1]).toEqual(
      expect.objectContaining({
        $set: expect.objectContaining({
          passwordHash: '$2a$12$newhash',
          mustChangePassword: false
        })
      })
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });
});
