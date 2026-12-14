/**
 * Unit tests for MfaService.activate and the verifyTotp wrapper utility
 * (task 5.3).
 *
 * Covers Requirement 2.3:
 *   - Successful activation transitions a pending user to mfaEnabled=true
 *     and clears mfaPendingActivation, atomically via findOneAndUpdate
 *     conditional on mfaPendingActivation:true.
 *   - HTTP 409 MFA_NOT_PENDING when the user is not in the pending state
 *     (never enrolled, already enabled, or pending flag concurrently
 *     cleared).
 *   - HTTP 400 MFA_CODE_INVALID when the supplied TOTP fails verification;
 *     the user's mfaEnabled / mfaPendingActivation fields are unchanged.
 *   - HTTP 404 USER_NOT_FOUND when the user id resolves to nothing.
 *   - The TOTP wrapper accepts codes from the previous, current, and next
 *     30-second time step (window: 1) and rejects codes outside that
 *     window.
 */

'use strict';

const crypto = require('crypto');
const { authenticator } = require('otplib');

// --- Mock the User model so we can drive the load and write paths. ---------
const mockUserFindById = jest.fn();
const mockUserFindOneAndUpdate = jest.fn();
const mockUserExists = jest.fn();
jest.mock('../../src/models/User', () => ({
  findById: (...args) => mockUserFindById(...args),
  findOneAndUpdate: (...args) => mockUserFindOneAndUpdate(...args),
  exists: (...args) => mockUserExists(...args)
}));

// --- Spy on the encryption service so we can route encrypt/decrypt through
// a deterministic identity transform that lets the test exercise the real
// otplib verification path against the same secret bytes that the service
// would have generated.
const mockEncrypt = jest.fn();
const mockDecrypt = jest.fn();
jest.mock('../../src/utils/encryption.service', () => ({
  encrypt: (...args) => mockEncrypt(...args),
  decrypt: (...args) => mockDecrypt(...args)
}));

const mfaService = require('../../src/services/mfa.service');

const VALID_USER_ID = '507f1f77bcf86cd799439011';

/**
 * Build a select-chained findById result. The service calls
 * `User.findById(id).select(...)`, so the mocked thenable must support
 * `.select()`.
 */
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

/**
 * Generate a fresh 160-bit TOTP secret and return both the raw bytes (for
 * the decrypt mock) and the base32 form (for code generation in tests).
 */
function freshSecret() {
  const secretBytes = crypto.randomBytes(20);
  const secretBase32 = authenticator.encode(secretBytes);
  return { secretBytes, secretBase32 };
}

/**
 * Stub a pending user with the encrypted-secret triple wired up so the
 * decrypt mock will return the chosen plaintext bytes.
 */
function setupPendingUser({ secretBytes }) {
  setUser({
    _id: VALID_USER_ID,
    mfaEnabled: false,
    mfaPendingActivation: true,
    mfaSecretCiphertext: 'deadbeef',
    mfaSecretIv: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    mfaSecretTag: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  });
  mockDecrypt.mockReturnValue(secretBytes);
}

beforeEach(() => {
  jest.clearAllMocks();

  // Default findOneAndUpdate behaviour: succeed and echo the $set patch.
  mockUserFindOneAndUpdate.mockImplementation(async (filter, update) => ({
    _id: filter._id,
    ...update.$set
  }));
});

describe('MfaService.verifyTotp', () => {
  it('accepts the current 30-second step code', () => {
    const { secretBase32 } = freshSecret();
    const code = authenticator.generate(secretBase32);
    expect(mfaService.verifyTotp(secretBase32, code)).toBe(true);
  });

  it('accepts codes from the previous and next steps (±30 s drift)', () => {
    const { secretBase32 } = freshSecret();

    // Step S-1 (previous 30 s window)
    const prevGen = authenticator.clone({ epoch: Date.now() - 30_000 });
    const prevCode = prevGen.generate(secretBase32);
    expect(mfaService.verifyTotp(secretBase32, prevCode)).toBe(true);

    // Step S+1 (next 30 s window)
    const nextGen = authenticator.clone({ epoch: Date.now() + 30_000 });
    const nextCode = nextGen.generate(secretBase32);
    expect(mfaService.verifyTotp(secretBase32, nextCode)).toBe(true);
  });

  it('rejects codes outside the ±1 step window', () => {
    const { secretBase32 } = freshSecret();

    // Step S-2 (60 seconds in the past) — outside window: 1
    const farPastGen = authenticator.clone({ epoch: Date.now() - 60_000 });
    const farPastCode = farPastGen.generate(secretBase32);
    expect(mfaService.verifyTotp(secretBase32, farPastCode)).toBe(false);

    // Step S+2 (60 seconds in the future) — outside window: 1
    const farFutureGen = authenticator.clone({ epoch: Date.now() + 60_000 });
    const farFutureCode = farFutureGen.generate(secretBase32);
    expect(mfaService.verifyTotp(secretBase32, farFutureCode)).toBe(false);
  });

  it('rejects an obviously incorrect 6-digit code without throwing', () => {
    const { secretBase32 } = freshSecret();
    expect(mfaService.verifyTotp(secretBase32, '000000')).toBe(false);
  });

  it('returns false for malformed inputs rather than throwing', () => {
    expect(mfaService.verifyTotp(null, '123456')).toBe(false);
    expect(mfaService.verifyTotp('', '123456')).toBe(false);
    expect(mfaService.verifyTotp('JBSWY3DPEHPK3PXP', null)).toBe(false);
    expect(mfaService.verifyTotp('JBSWY3DPEHPK3PXP', '')).toBe(false);
    // Non-base32 characters in the secret cause otplib to throw — the
    // wrapper must absorb that and surface false.
    expect(mfaService.verifyTotp('not-base32!!!', '123456')).toBe(false);
  });
});

describe('MfaService.activate — happy path', () => {
  it(
    'verifies the code and atomically promotes the user to mfaEnabled=true',
    async () => {
      const { secretBytes, secretBase32 } = freshSecret();
      setupPendingUser({ secretBytes });
      const code = authenticator.generate(secretBase32);

      const result = await mfaService.activate(VALID_USER_ID, code);

      expect(result).toEqual({ userId: VALID_USER_ID });

      // Decrypt was invoked with the persisted ciphertext bytes + iv + tag.
      expect(mockDecrypt).toHaveBeenCalledTimes(1);
      const [ctBuf, iv, tag] = mockDecrypt.mock.calls[0];
      expect(Buffer.isBuffer(ctBuf)).toBe(true);
      expect(ctBuf.equals(Buffer.from('deadbeef', 'hex'))).toBe(true);
      expect(iv).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
      expect(tag).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');

      // Atomic conditional update with the pending-flag filter.
      expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, options] =
        mockUserFindOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({
        _id: VALID_USER_ID,
        mfaPendingActivation: true
      });
      expect(update).toEqual({
        $set: {
          mfaEnabled: true,
          mfaPendingActivation: false
        }
      });
      expect(options).toEqual(expect.objectContaining({ new: true }));
    }
  );

  it('accepts a code generated for the previous step (window: 1)', async () => {
    const { secretBytes, secretBase32 } = freshSecret();
    setupPendingUser({ secretBytes });

    const prevGen = authenticator.clone({ epoch: Date.now() - 30_000 });
    const prevCode = prevGen.generate(secretBase32);

    const result = await mfaService.activate(VALID_USER_ID, prevCode);
    expect(result).toEqual({ userId: VALID_USER_ID });
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  it('accepts a code generated for the next step (window: 1)', async () => {
    const { secretBytes, secretBase32 } = freshSecret();
    setupPendingUser({ secretBytes });

    const nextGen = authenticator.clone({ epoch: Date.now() + 30_000 });
    const nextCode = nextGen.generate(secretBase32);

    const result = await mfaService.activate(VALID_USER_ID, nextCode);
    expect(result).toEqual({ userId: VALID_USER_ID });
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('MfaService.activate — rejection paths', () => {
  it('throws MFA_NOT_PENDING (409) when mfaPendingActivation is false', async () => {
    setUser({
      _id: VALID_USER_ID,
      mfaEnabled: false,
      mfaPendingActivation: false,
      mfaSecretCiphertext: null,
      mfaSecretIv: null,
      mfaSecretTag: null
    });

    await expect(
      mfaService.activate(VALID_USER_ID, '123456')
    ).rejects.toMatchObject({
      name: 'MfaNotPendingError',
      code: 'MFA_NOT_PENDING',
      statusCode: 409
    });

    // No decrypt, no write — Requirement 2.3 forbids verifying a code while
    // the user is not in the pending state.
    expect(mockDecrypt).not.toHaveBeenCalled();
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it('throws MFA_NOT_PENDING (409) when the user is already enabled', async () => {
    setUser({
      _id: VALID_USER_ID,
      mfaEnabled: true,
      mfaPendingActivation: false,
      mfaSecretCiphertext: 'deadbeef',
      mfaSecretIv: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      mfaSecretTag: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    });

    await expect(
      mfaService.activate(VALID_USER_ID, '123456')
    ).rejects.toMatchObject({
      code: 'MFA_NOT_PENDING',
      statusCode: 409
    });

    expect(mockDecrypt).not.toHaveBeenCalled();
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it('throws MFA_CODE_INVALID (400) when the TOTP code does not verify', async () => {
    const { secretBytes } = freshSecret();
    setupPendingUser({ secretBytes });

    // A six-digit code that almost certainly does not match any valid step
    // window for a freshly generated secret.
    await expect(
      mfaService.activate(VALID_USER_ID, '000000')
    ).rejects.toMatchObject({
      name: 'MfaCodeInvalidError',
      code: 'MFA_CODE_INVALID',
      statusCode: 400
    });

    // The user document is left untouched on a verification failure so the
    // user can retry from the same enrollment.
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it('throws USER_NOT_FOUND (404) when the user id resolves to nothing', async () => {
    setNoUser();

    await expect(
      mfaService.activate(VALID_USER_ID, '123456')
    ).rejects.toMatchObject({
      name: 'UserNotFoundError',
      code: 'USER_NOT_FOUND',
      statusCode: 404
    });

    expect(mockDecrypt).not.toHaveBeenCalled();
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it('throws USER_NOT_FOUND (404) when no userId is supplied', async () => {
    await expect(
      mfaService.activate(undefined, '123456')
    ).rejects.toMatchObject({
      code: 'USER_NOT_FOUND',
      statusCode: 404
    });
    expect(mockUserFindById).not.toHaveBeenCalled();
  });

  it('throws MFA_NOT_PENDING (409) when the conditional update misses (TOCTOU race)', async () => {
    // Initial load sees a pending user with the secret triple intact, but
    // the conditional findOneAndUpdate matches nothing because another
    // path concurrently flipped mfaPendingActivation to false.
    const { secretBytes, secretBase32 } = freshSecret();
    setupPendingUser({ secretBytes });
    mockUserFindOneAndUpdate.mockResolvedValue(null);

    const code = authenticator.generate(secretBase32);

    await expect(
      mfaService.activate(VALID_USER_ID, code)
    ).rejects.toMatchObject({
      code: 'MFA_NOT_PENDING',
      statusCode: 409
    });
  });
});
