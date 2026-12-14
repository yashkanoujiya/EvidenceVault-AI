/**
 * Unit tests for MfaService.enroll (task 5.1).
 *
 * Covers Requirements 2.1, 2.2, 2.11:
 *   - 160-bit (20-byte) TOTP secret, base32-encoded
 *   - otpauth:// provisioning URI shape and parameter ordering
 *   - exactly `appConfig.recoveryCodeCount` (default 10) recovery codes,
 *     each 10 characters from [A-Z0-9], bcrypt-hashed at cost 10
 *   - encrypted-only persistence (ciphertext, iv, tag); no plaintext secret
 *     or recovery code on the document
 *   - atomic single-document update sets `mfaEnabled=false`,
 *     `mfaPendingActivation=true` and replaces any prior pending material
 *   - HTTP 409 `MFA_ALREADY_ENROLLED` when `user.mfaEnabled === true` —
 *     no entropy generated, no fields touched
 */

'use strict';

const bcrypt = require('bcryptjs');
const { authenticator } = require('otplib');

// --- Mock the User model with controllable findById / findOneAndUpdate / exists.
const mockUserFindById = jest.fn();
const mockUserFindOneAndUpdate = jest.fn();
const mockUserExists = jest.fn();
jest.mock('../../src/models/User', () => ({
  findById: (...args) => mockUserFindById(...args),
  findOneAndUpdate: (...args) => mockUserFindOneAndUpdate(...args),
  exists: (...args) => mockUserExists(...args)
}));

// --- Spy on the encryption service so we can capture the plaintext input
// passed in and inject deterministic ciphertext output for assertion.
const mockEncrypt = jest.fn();
jest.mock('../../src/utils/encryption.service', () => ({
  encrypt: (...args) => mockEncrypt(...args),
  decrypt: jest.fn()
}));

const mfaService = require('../../src/services/mfa.service');
const encryptionService = require('../../src/utils/encryption.service');

const VALID_USER_ID = '507f1f77bcf86cd799439011';
const VALID_EMAIL = 'investigator@example.test';

/**
 * Build a select-chained findById result. The service calls
 * `User.findById(id).select('email mfaEnabled mfaPendingActivation')`,
 * so the mocked thenable must support `.select()`.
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

function setEncryptionPassthrough() {
  // Default: emit a deterministic ciphertext/iv/tag so we can assert they
  // are persisted on the document. The encrypt input is the raw 20-byte
  // TOTP secret produced by the service.
  mockEncrypt.mockImplementation((buffer) => ({
    encryptedData: Buffer.concat([Buffer.from('CT|', 'utf8'), buffer]),
    iv: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    authTag: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  }));
}

beforeEach(() => {
  jest.clearAllMocks();
  setEncryptionPassthrough();

  // By default the conditional update succeeds and returns the updated doc.
  mockUserFindOneAndUpdate.mockImplementation(async (filter, update) => ({
    _id: filter._id,
    email: VALID_EMAIL,
    ...update.$set
  }));
});

describe('MfaService.enroll', () => {
  describe('happy path — user with mfaEnabled=false', () => {
    beforeEach(() => {
      setUser({
        _id: VALID_USER_ID,
        email: VALID_EMAIL,
        mfaEnabled: false,
        mfaPendingActivation: false
      });
    });

    it('returns a valid otpauth URI, base32 secret, and 10 recovery codes', async () => {
      const result = await mfaService.enroll(VALID_USER_ID);


      // Provisioning URI shape per Requirement 2.1
      expect(result.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
      // Label is encoded form of "EvidenceVault:<email>"
      expect(result.otpauthUri).toContain(
        encodeURIComponent(`EvidenceVault:${VALID_EMAIL}`)
      );
      // Required query parameters in the order the spec lists them
      const queryStart = result.otpauthUri.indexOf('?');
      const query = result.otpauthUri.slice(queryStart + 1);
      const paramOrder = query
        .split('&')
        .map(kv => kv.split('=')[0]);
      expect(paramOrder).toEqual([
        'secret',
        'issuer',
        'algorithm',
        'digits',
        'period'
      ]);
      expect(query).toContain(`secret=${result.secretBase32}`);
      expect(query).toContain('issuer=EvidenceVault');
      expect(query).toContain('algorithm=SHA1');
      expect(query).toContain('digits=6');
      expect(query).toContain('period=30');

      // Base32 secret derives from a 160-bit (20-byte) random buffer.
      // otplib's RFC 4648 base32 encoding of 20 bytes is exactly 32 chars.
      expect(result.secretBase32).toMatch(/^[A-Z2-7]{32}$/);

      // Exactly 10 recovery codes, each 10 chars from [A-Z0-9].
      expect(Array.isArray(result.recoveryCodes)).toBe(true);
      expect(result.recoveryCodes).toHaveLength(10);
      for (const code of result.recoveryCodes) {
        expect(code).toMatch(/^[A-Z0-9]{10}$/);
      }
      // All recovery codes are unique with overwhelming probability.
      expect(new Set(result.recoveryCodes).size).toBe(10);
    }, 30000);

    it('encrypts the TOTP secret via encryption.service with a 20-byte plaintext input', async () => {
      await mfaService.enroll(VALID_USER_ID);

      expect(mockEncrypt).toHaveBeenCalledTimes(1);
      const plaintext = mockEncrypt.mock.calls[0][0];
      expect(Buffer.isBuffer(plaintext)).toBe(true);
      expect(plaintext.length).toBe(20); // 160 bits
    }, 30000);

    it(
      'persists ciphertext + iv + tag and bcrypt-hashed recovery codes; never the plaintext',
      async () => {
        // bcrypt at cost 10 × 10 codes × 10 stored hashes = 100 comparisons,
        // which routinely exceeds the default 5 s Jest timeout on CI runners.
        const result = await mfaService.enroll(VALID_USER_ID);

        expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
        const [filter, update, options] = mockUserFindOneAndUpdate.mock.calls[0];

        // The conditional filter requires the user to not already have MFA on.
        expect(filter._id).toBe(VALID_USER_ID);
        expect(filter.mfaEnabled).toEqual({ $ne: true });
        expect(options).toEqual(expect.objectContaining({ new: true }));

        const persisted = update.$set;
        expect(persisted.mfaEnabled).toBe(false);
        expect(persisted.mfaPendingActivation).toBe(true);

        // Ciphertext/iv/tag come straight from the encryption service.
        expect(typeof persisted.mfaSecretCiphertext).toBe('string');
        expect(persisted.mfaSecretCiphertext.length).toBeGreaterThan(0);
        expect(persisted.mfaSecretIv).toBe(
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
        );
        expect(persisted.mfaSecretTag).toBe(
          'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
        );

        // The base32 secret is the *response* but must NOT appear on the
        // persisted document (encrypted-only persistence — Requirement 2.11).
        const persistedString = JSON.stringify(persisted);
        expect(persistedString).not.toContain(result.secretBase32);

        // Recovery codes are persisted as bcrypt hashes — not as plaintext.
        expect(Array.isArray(persisted.recoveryCodeHashes)).toBe(true);
        expect(persisted.recoveryCodeHashes).toHaveLength(10);
        for (const hash of persisted.recoveryCodeHashes) {
          // bcrypt hashes start with $2a$ / $2b$ / $2y$ followed by the cost.
          expect(hash).toMatch(/^\$2[aby]\$10\$/);
        }
        // No plaintext recovery code leaks into the persisted hash array.
        for (const raw of result.recoveryCodes) {
          for (const hash of persisted.recoveryCodeHashes) {
            expect(hash).not.toContain(raw);
          }
        }

        // Each raw code matches exactly one stored hash.
        for (const raw of result.recoveryCodes) {
          const matches = await Promise.all(
            persisted.recoveryCodeHashes.map(h => bcrypt.compare(raw, h))
          );
          expect(matches.filter(Boolean)).toHaveLength(1);
        }
      },
      90000
    );

    it('returns a base32 secret that round-trips with otplib for later TOTP verification', async () => {
      const result = await mfaService.enroll(VALID_USER_ID);

      // The base32 string is what authenticator apps consume; it must be a
      // valid input to otplib's authenticator.* family for downstream
      // activation/verification (tasks 5.3 / 5.5).
      const sampleCode = authenticator.generate(result.secretBase32);
      expect(sampleCode).toMatch(/^\d{6}$/);
      expect(authenticator.check(sampleCode, result.secretBase32)).toBe(true);
    }, 30000);

    it('replaces any prior pending material in a single conditional update', async () => {
      // Even when prior pending material exists on the user, the service
      // does NOT issue separate clear+set queries — the single $set in the
      // findOneAndUpdate replaces the fields wholesale.
      setUser({
        _id: VALID_USER_ID,
        email: VALID_EMAIL,
        mfaEnabled: false,
        mfaPendingActivation: true
      });

      await mfaService.enroll(VALID_USER_ID);

      expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
      const update = mockUserFindOneAndUpdate.mock.calls[0][1];
      // Every field that previously held pending material is overwritten.
      expect(Object.keys(update.$set).sort()).toEqual(
        [
          'mfaEnabled',
          'mfaPendingActivation',
          'mfaSecretCiphertext',
          'mfaSecretIv',
          'mfaSecretTag',
          'recoveryCodeHashes'
        ].sort()
      );
    });
  });

  describe('rejection — user already has MFA enabled', () => {
    it('throws MFA_ALREADY_ENROLLED (409) without generating any secret material', async () => {
      setUser({
        _id: VALID_USER_ID,
        email: VALID_EMAIL,
        mfaEnabled: true,
        mfaPendingActivation: false
      });

      await expect(mfaService.enroll(VALID_USER_ID)).rejects.toMatchObject({
        name: 'MfaAlreadyEnrolledError',
        code: 'MFA_ALREADY_ENROLLED',
        statusCode: 409
      });

      // No entropy generated, no fields touched on the user.
      expect(mockEncrypt).not.toHaveBeenCalled();
      expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    });

    it('throws MFA_ALREADY_ENROLLED when a TOCTOU race causes the conditional update to miss', async () => {
      // The initial load sees mfaEnabled=false, but the update finds nothing
      // (someone else flipped mfaEnabled=true between the load and the
      // update). We emulate that by returning null from findOneAndUpdate
      // and reporting that the user still exists.
      setUser({
        _id: VALID_USER_ID,
        email: VALID_EMAIL,
        mfaEnabled: false,
        mfaPendingActivation: false
      });
      mockUserFindOneAndUpdate.mockResolvedValue(null);
      mockUserExists.mockResolvedValue({ _id: VALID_USER_ID });

      await expect(mfaService.enroll(VALID_USER_ID)).rejects.toMatchObject({
        code: 'MFA_ALREADY_ENROLLED',
        statusCode: 409
      });
    });
  });

  describe('rejection — user not found', () => {
    it('throws USER_NOT_FOUND (404) when the user id resolves to nothing', async () => {
      setNoUser();

      await expect(mfaService.enroll(VALID_USER_ID)).rejects.toMatchObject({
        name: 'UserNotFoundError',
        code: 'USER_NOT_FOUND',
        statusCode: 404
      });

      expect(mockEncrypt).not.toHaveBeenCalled();
      expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    });

    it('throws USER_NOT_FOUND when no userId is supplied', async () => {
      await expect(mfaService.enroll(undefined)).rejects.toMatchObject({
        code: 'USER_NOT_FOUND',
        statusCode: 404
      });
      expect(mockUserFindById).not.toHaveBeenCalled();
    });
  });
});
