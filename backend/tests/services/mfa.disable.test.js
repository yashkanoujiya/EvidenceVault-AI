/**
 * Unit tests for MfaService.disable (task 5.10).
 *
 * Covers Requirements 2.8 and 2.9:
 *
 *   - Successful TOTP verification clears `mfaEnabled`,
 *     `mfaPendingActivation`, the `(mfaSecretCiphertext, mfaSecretIv,
 *     mfaSecretTag)` triple, and `recoveryCodeHashes`, then revokes every
 *     refresh-token `jti` for the user via SessionService with reason
 *     `mfa_reset`.
 *   - Successful recovery-code verification produces the same end state
 *     when TOTP fails first.
 *   - When `user.role` is in `appConfig.mfaRequiredRoles`, the call is
 *     rejected with HTTP 403 `MFA_ENROLLMENT_REQUIRED` BEFORE any code
 *     verification, no MFA fields are modified, and no sessions are
 *     revoked.
 *   - When `user.mfaEnabled !== true`, the call is rejected with HTTP 409
 *     `MFA_NOT_ENABLED`; no MFA fields are modified and no sessions are
 *     revoked.
 *   - When neither TOTP nor any recovery code matches the supplied
 *     `code`, the call is rejected with HTTP 401 `MFA_CHALLENGE_FAILED`,
 *     no MFA fields are modified, and no sessions are revoked.
 *   - When the user does not exist, the call is rejected with HTTP 404
 *     `USER_NOT_FOUND`.
 */

'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { authenticator } = require('otplib');

// JWT_MFA_CHALLENGE_SECRET is required to even import app.config.validate;
// the disable flow does not use it, but app.config is loaded transitively
// by mfa.service. The unit tests do not invoke `validate()`.
process.env.JWT_MFA_CHALLENGE_SECRET =
  process.env.JWT_MFA_CHALLENGE_SECRET || 'unit-test-mfa-challenge-secret';

// --- Mock the User model so we can drive the load and write paths. ---------
const mockUserFindById = jest.fn();
const mockUserFindOneAndUpdate = jest.fn();
jest.mock('../../src/models/User', () => ({
  findById: (...args) => mockUserFindById(...args),
  findOneAndUpdate: (...args) => mockUserFindOneAndUpdate(...args)
}));

// --- Mock the encryption service so we can route decrypt through a
// deterministic identity transform. The test supplies the secret bytes the
// disable flow will see; we never need to hit the real AES-256-GCM layer
// to drive the TOTP / recovery-code branches.
const mockEncrypt = jest.fn();
const mockDecrypt = jest.fn();
jest.mock('../../src/utils/encryption.service', () => ({
  encrypt: (...args) => mockEncrypt(...args),
  decrypt: (...args) => mockDecrypt(...args)
}));

// --- Mock SessionService.revokeAllForUser so disable's revocation step is
// observable without touching the SessionRevocation collection. The default
// resolves to a `{ revoked }` shape consistent with the real service.
const mockRevokeAllForUser = jest.fn();
jest.mock('../../src/services/session.service', () => ({
  revokeAllForUser: (...args) => mockRevokeAllForUser(...args)
}));

const mfaService = require('../../src/services/mfa.service');
const appConfig = require('../../src/config/app.config');

const VALID_USER_ID = '507f1f77bcf86cd799439011';

// ----- Helpers ---------------------------------------------------------------

function makeFindByIdResult(userOrNull) {
  return {
    select: jest.fn().mockResolvedValue(userOrNull)
  };
}

function setUser(user) {
  mockUserFindById.mockReturnValue(makeFindByIdResult(user));
}

function setNoUser() {
  mockUserFindById.mockReturnValue(makeFindByIdResult(null));
}

function freshSecret() {
  const secretBytes = crypto.randomBytes(20);
  const secretBase32 = authenticator.encode(secretBytes);
  return { secretBytes, secretBase32 };
}

/**
 * Wire up the User mock to return an MFA-enabled user with the supplied
 * role and recovery-code hashes; the secret triple is populated and
 * `decrypt` will resolve to `secretBytes`.
 */
function setupEnabledUser({
  role = 'investigator',
  secretBytes,
  recoveryCodeHashes = []
} = {}) {
  setUser({
    _id: VALID_USER_ID,
    role,
    mfaEnabled: true,
    mfaPendingActivation: false,
    mfaSecretCiphertext: 'deadbeef',
    mfaSecretIv: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    mfaSecretTag: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    recoveryCodeHashes,
    failedAttempts: 0,
    isLocked: false
  });
  if (secretBytes) {
    mockDecrypt.mockReturnValue(secretBytes);
  }
}

// Snapshot mfaRequiredRoles so each test can mutate it in isolation. Restored
// in afterEach so cross-test contamination is impossible.
const ORIGINAL_MFA_REQUIRED_ROLES = appConfig.mfaRequiredRoles;

beforeEach(() => {
  jest.clearAllMocks();

  // Default findOneAndUpdate behaviour: succeed and echo a sane post-update
  // document so the disable flow proceeds to the revocation step. Tests
  // that need a different shape (e.g. concurrent-clear) override this.
  mockUserFindOneAndUpdate.mockImplementation(async (filter) => ({
    _id: filter._id,
    mfaEnabled: false,
    mfaPendingActivation: false,
    mfaSecretCiphertext: null,
    mfaSecretIv: null,
    mfaSecretTag: null,
    recoveryCodeHashes: []
  }));

  // Default revokeAllForUser behaviour: resolve with a single revoked
  // session so success-path assertions can verify the count flowed through.
  mockRevokeAllForUser.mockResolvedValue({ revoked: 1 });

  // Reset the configured required-roles list for each test.
  appConfig.mfaRequiredRoles = [];
});

afterEach(() => {
  appConfig.mfaRequiredRoles = ORIGINAL_MFA_REQUIRED_ROLES;
});

// ----- Success paths ---------------------------------------------------------

describe('MfaService.disable — success', () => {
  it('clears MFA fields and revokes sessions on a valid TOTP', async () => {
    const { secretBytes, secretBase32 } = freshSecret();
    setupEnabledUser({ secretBytes });

    const code = authenticator.generate(secretBase32);

    const result = await mfaService.disable(VALID_USER_ID, code);

    expect(result).toEqual({ userId: VALID_USER_ID });

    // Atomic clear: filter scoped to mfaEnabled:true; $set null's the
    // secret triple and resets recoveryCodeHashes.
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, opts] = mockUserFindOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ _id: VALID_USER_ID, mfaEnabled: true });
    expect(update).toEqual({
      $set: {
        mfaEnabled: false,
        mfaPendingActivation: false,
        mfaSecretCiphertext: null,
        mfaSecretIv: null,
        mfaSecretTag: null,
        recoveryCodeHashes: []
      }
    });
    expect(opts).toEqual({ new: true });

    // Session revocation is invoked exactly once with reason mfa_reset.
    expect(mockRevokeAllForUser).toHaveBeenCalledTimes(1);
    expect(mockRevokeAllForUser).toHaveBeenCalledWith({
      userId: VALID_USER_ID,
      reason: 'mfa_reset'
    });
  });

  it('matches a recovery code when TOTP fails and proceeds to clear + revoke', async () => {
    const { secretBytes } = freshSecret();
    const codeA = 'AAAAAAAAAA';
    const codeB = 'BBBBBBBBBB';
    const hashA = await bcrypt.hash(codeA, 4);
    const hashB = await bcrypt.hash(codeB, 4);
    setupEnabledUser({
      secretBytes,
      recoveryCodeHashes: [hashA, hashB]
    });

    // Pass codeB — TOTP will not match (code is not 6 digits) and the
    // recovery-code iteration must find hashB on the second comparison.
    const result = await mfaService.disable(VALID_USER_ID, codeB);

    expect(result).toEqual({ userId: VALID_USER_ID });

    // The atomic clear empties recoveryCodeHashes wholesale; the disable
    // flow does not bother to $pull just the matched hash because the
    // entire array is being reset to [].
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
    const [, update] = mockUserFindOneAndUpdate.mock.calls[0];
    expect(update.$set.recoveryCodeHashes).toEqual([]);

    // Session revocation runs after the user-document write commits.
    expect(mockRevokeAllForUser).toHaveBeenCalledWith({
      userId: VALID_USER_ID,
      reason: 'mfa_reset'
    });
  });
});

// ----- MFA_ENROLLMENT_REQUIRED gating ----------------------------------------

describe('MfaService.disable — MFA_REQUIRED_ROLES gating', () => {
  it('throws MFA_ENROLLMENT_REQUIRED for a protected role and modifies no MFA fields', async () => {
    appConfig.mfaRequiredRoles = ['admin'];
    const { secretBytes, secretBase32 } = freshSecret();
    setupEnabledUser({ role: 'admin', secretBytes });

    // Even with a valid TOTP, the gating check must fire first.
    const validTotp = authenticator.generate(secretBase32);

    await expect(
      mfaService.disable(VALID_USER_ID, validTotp)
    ).rejects.toMatchObject({
      name: 'MfaEnrollmentRequiredError',
      code: 'MFA_ENROLLMENT_REQUIRED',
      statusCode: 403
    });

    // Critical invariant: no field clears, no session revocations.
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    // The decrypt mock should not have been consulted either — gating
    // precedes verification, so no secret material is touched.
    expect(mockDecrypt).not.toHaveBeenCalled();
  });

  it('proceeds normally for a non-protected role', async () => {
    appConfig.mfaRequiredRoles = ['admin'];
    const { secretBytes, secretBase32 } = freshSecret();
    setupEnabledUser({ role: 'investigator', secretBytes });

    const code = authenticator.generate(secretBase32);
    const result = await mfaService.disable(VALID_USER_ID, code);

    expect(result).toEqual({ userId: VALID_USER_ID });
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mockRevokeAllForUser).toHaveBeenCalledTimes(1);
  });
});

// ----- MFA_NOT_ENABLED -------------------------------------------------------

describe('MfaService.disable — MFA_NOT_ENABLED', () => {
  it('throws MFA_NOT_ENABLED when the user has not activated MFA', async () => {
    setUser({
      _id: VALID_USER_ID,
      role: 'investigator',
      mfaEnabled: false,
      mfaPendingActivation: false,
      mfaSecretCiphertext: null,
      mfaSecretIv: null,
      mfaSecretTag: null,
      recoveryCodeHashes: []
    });

    await expect(
      mfaService.disable(VALID_USER_ID, '123456')
    ).rejects.toMatchObject({
      name: 'MfaNotEnabledError',
      code: 'MFA_NOT_ENABLED',
      statusCode: 409
    });

    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });

  it('throws MFA_NOT_ENABLED when MFA is only pending (not yet activated)', async () => {
    setUser({
      _id: VALID_USER_ID,
      role: 'investigator',
      mfaEnabled: false,
      mfaPendingActivation: true,
      mfaSecretCiphertext: 'deadbeef',
      mfaSecretIv: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      mfaSecretTag: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      recoveryCodeHashes: []
    });

    await expect(
      mfaService.disable(VALID_USER_ID, '123456')
    ).rejects.toMatchObject({
      code: 'MFA_NOT_ENABLED',
      statusCode: 409
    });

    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });
});

// ----- MFA_CHALLENGE_FAILED --------------------------------------------------

describe('MfaService.disable — MFA_CHALLENGE_FAILED', () => {
  it('throws MFA_CHALLENGE_FAILED when neither TOTP nor any recovery code matches', async () => {
    const { secretBytes } = freshSecret();
    const hash = await bcrypt.hash('STOREDCODE', 4);
    setupEnabledUser({
      secretBytes,
      recoveryCodeHashes: [hash]
    });

    await expect(
      mfaService.disable(VALID_USER_ID, 'NOMATCHHERE')
    ).rejects.toMatchObject({
      name: 'MfaChallengeFailedError',
      code: 'MFA_CHALLENGE_FAILED',
      statusCode: 401
    });

    // Verification failure must not mutate any MFA fields and must not
    // revoke any sessions.
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });

  it('throws MFA_CHALLENGE_FAILED when code is empty/missing', async () => {
    const { secretBytes } = freshSecret();
    setupEnabledUser({ secretBytes });

    await expect(
      mfaService.disable(VALID_USER_ID, '')
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_FAILED',
      statusCode: 401
    });

    await expect(
      mfaService.disable(VALID_USER_ID, undefined)
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_FAILED',
      statusCode: 401
    });

    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });
});

// ----- USER_NOT_FOUND --------------------------------------------------------

describe('MfaService.disable — USER_NOT_FOUND', () => {
  it('throws USER_NOT_FOUND when no user exists for the supplied id', async () => {
    setNoUser();

    await expect(
      mfaService.disable(VALID_USER_ID, '123456')
    ).rejects.toMatchObject({
      name: 'UserNotFoundError',
      code: 'USER_NOT_FOUND',
      statusCode: 404
    });

    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });

  it('throws USER_NOT_FOUND when userId is missing', async () => {
    await expect(
      mfaService.disable(undefined, '123456')
    ).rejects.toMatchObject({
      code: 'USER_NOT_FOUND',
      statusCode: 404
    });
    await expect(
      mfaService.disable(null, '123456')
    ).rejects.toMatchObject({
      code: 'USER_NOT_FOUND',
      statusCode: 404
    });
    await expect(
      mfaService.disable('', '123456')
    ).rejects.toMatchObject({
      code: 'USER_NOT_FOUND',
      statusCode: 404
    });

    // No User read either, since the defensive guard short-circuits.
    expect(mockUserFindById).not.toHaveBeenCalled();
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });
});

// ----- Error class exports ---------------------------------------------------

describe('MfaService.disable — error class exports', () => {
  it('exports MfaNotEnabledError and MfaEnrollmentRequiredError', () => {
    expect(typeof mfaService.MfaNotEnabledError).toBe('function');
    expect(typeof mfaService.MfaEnrollmentRequiredError).toBe('function');

    const a = new mfaService.MfaNotEnabledError();
    expect(a.code).toBe('MFA_NOT_ENABLED');
    expect(a.statusCode).toBe(409);

    const b = new mfaService.MfaEnrollmentRequiredError();
    expect(b.code).toBe('MFA_ENROLLMENT_REQUIRED');
    expect(b.statusCode).toBe(403);
  });
});
