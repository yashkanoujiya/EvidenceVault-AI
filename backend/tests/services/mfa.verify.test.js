/**
 * Unit tests for MfaService.issueChallenge and MfaService.verify (task 5.5).
 *
 * Covers Requirements 2.4, 2.5, 2.6:
 *
 *   - issueChallenge returns a JWT signed with appConfig.jwtMfaChallengeSecret
 *     carrying { userId, purpose: 'mfa_challenge', jti } and exp = iat + 300.
 *   - verify rejects missing/empty/invalid/expired/wrong-purpose challenge
 *     tokens with MFA_CHALLENGE_INVALID (401).
 *   - verify rejects already-consumed challenges with MFA_CHALLENGE_REPLAY
 *     (401) and the LRU enforces the rejection across calls.
 *   - verify checks TOTP first, returning success on a valid TOTP without
 *     touching the recovery-code array.
 *   - verify falls back to bcrypt-comparing recovery codes when TOTP fails;
 *     a matching code is pulled from the user's array via $pull and the
 *     verify result reports recoveryCodesExhausted=true when the array
 *     becomes empty.
 *   - verify rejects with MFA_CHALLENGE_FAILED (401) when neither TOTP nor
 *     any recovery code matches.
 *   - issueChallenge generates a unique jti per call so distinct challenges
 *     do not collide in the consumed-jti LRU.
 */

'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { authenticator } = require('otplib');

// Set the MFA challenge secret BEFORE requiring app.config / mfa.service so
// the module-level cache picks it up. The unit tests do not invoke the
// `validate()` startup hook; they only need the secret value to be present.
process.env.JWT_MFA_CHALLENGE_SECRET =
  process.env.JWT_MFA_CHALLENGE_SECRET || 'unit-test-mfa-challenge-secret';

// --- Mock the User model so we can drive the load and write paths. ---------
const mockUserFindById = jest.fn();
const mockUserUpdateOne = jest.fn();
const mockUserFindOneAndUpdate = jest.fn();
jest.mock('../../src/models/User', () => ({
  findById: (...args) => mockUserFindById(...args),
  updateOne: (...args) => mockUserUpdateOne(...args),
  findOneAndUpdate: (...args) => mockUserFindOneAndUpdate(...args)
}));

// --- Mock the encryption service so we can short-circuit the AES-256-GCM
// round-trip with a deterministic identity transform. The test supplies the
// secret bytes to be returned by decrypt; we never need to hit the real
// crypto layer to exercise verify's TOTP path.
const mockEncrypt = jest.fn();
const mockDecrypt = jest.fn();
jest.mock('../../src/utils/encryption.service', () => ({
  encrypt: (...args) => mockEncrypt(...args),
  decrypt: (...args) => mockDecrypt(...args)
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
 * recovery-code hashes and a secret triple that decrypt will resolve to
 * `secretBytes`.
 */
function setupEnabledUser({ secretBytes, recoveryCodeHashes = [] }) {
  setUser({
    _id: VALID_USER_ID,
    mfaEnabled: true,
    mfaSecretCiphertext: 'deadbeef',
    mfaSecretIv: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    mfaSecretTag: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    recoveryCodeHashes
  });
  mockDecrypt.mockReturnValue(secretBytes);
}

beforeEach(() => {
  jest.clearAllMocks();

  // Wipe the consumed-challenge LRU between tests so replay assertions
  // operate from a clean slate.
  mfaService._getConsumedChallengeJtis().clear();

  // Default updateOne — succeeds and acknowledges the write.
  mockUserUpdateOne.mockResolvedValue({ acknowledged: true, modifiedCount: 1 });

  // Default findOneAndUpdate (used by the failure-path $inc on
  // failedAttempts) returns a post-increment document with a low counter
  // so the lockout transition does not fire under default settings.
  mockUserFindOneAndUpdate.mockResolvedValue({
    _id: VALID_USER_ID,
    failedAttempts: 1,
    isLocked: false
  });
});

// ----- issueChallenge --------------------------------------------------------

describe('MfaService.issueChallenge', () => {
  it('returns a JWT signed with jwtMfaChallengeSecret carrying purpose and 5-minute expiry', () => {
    const before = Math.floor(Date.now() / 1000);
    const token = mfaService.issueChallenge(VALID_USER_ID);
    const after = Math.floor(Date.now() / 1000);

    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThan(0);

    // Verifying with the configured secret must succeed.
    const decoded = jwt.verify(token, appConfig.jwtMfaChallengeSecret);
    expect(decoded).toMatchObject({
      userId: VALID_USER_ID,
      purpose: 'mfa_challenge'
    });
    expect(typeof decoded.jti).toBe('string');
    expect(decoded.jti.length).toBeGreaterThan(0);

    // exp = iat + 300 (Requirement 2.4).
    expect(decoded.exp - decoded.iat).toBe(300);

    // iat is roughly the call time.
    expect(decoded.iat).toBeGreaterThanOrEqual(before);
    expect(decoded.iat).toBeLessThanOrEqual(after);

    // Verifying with a different secret fails (signature must be bound to
    // the configured MFA challenge secret, not e.g. the access secret).
    expect(() =>
      jwt.verify(token, appConfig.jwtMfaChallengeSecret + 'tampered')
    ).toThrow();
  });

  it('issues a unique jti per call', () => {
    const a = jwt.decode(mfaService.issueChallenge(VALID_USER_ID));
    const b = jwt.decode(mfaService.issueChallenge(VALID_USER_ID));
    expect(a.jti).not.toBe(b.jti);
  });

  it('throws when userId is missing', () => {
    expect(() => mfaService.issueChallenge(undefined)).toThrow(
      /userId is required/i
    );
    expect(() => mfaService.issueChallenge(null)).toThrow();
    expect(() => mfaService.issueChallenge('')).toThrow();
  });
});

// ----- verify — challenge-token rejection paths ------------------------------

describe('MfaService.verify — challenge-token rejection', () => {
  it('rejects a missing or empty challengeToken with MFA_CHALLENGE_INVALID', async () => {
    await expect(
      mfaService.verify({ challengeToken: undefined, code: '123456' })
    ).rejects.toMatchObject({
      name: 'MfaChallengeInvalidError',
      code: 'MFA_CHALLENGE_INVALID',
      statusCode: 401
    });

    await expect(
      mfaService.verify({ challengeToken: '', code: '123456' })
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_INVALID',
      statusCode: 401
    });

    expect(mockUserFindById).not.toHaveBeenCalled();
  });

  it('rejects a token signed with the wrong secret', async () => {
    const bad = jwt.sign(
      { userId: VALID_USER_ID, purpose: 'mfa_challenge', jti: crypto.randomUUID() },
      'not-the-real-secret',
      { expiresIn: 300 }
    );
    await expect(
      mfaService.verify({ challengeToken: bad, code: '123456' })
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_INVALID',
      statusCode: 401
    });
    expect(mockUserFindById).not.toHaveBeenCalled();
  });

  it('rejects an expired token', async () => {
    const expired = jwt.sign(
      { userId: VALID_USER_ID, purpose: 'mfa_challenge', jti: crypto.randomUUID() },
      appConfig.jwtMfaChallengeSecret,
      { expiresIn: -1 } // already expired
    );
    await expect(
      mfaService.verify({ challengeToken: expired, code: '123456' })
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_INVALID',
      statusCode: 401
    });
  });

  it('rejects a token whose purpose claim is wrong', async () => {
    const wrongPurpose = jwt.sign(
      { userId: VALID_USER_ID, purpose: 'access', jti: crypto.randomUUID() },
      appConfig.jwtMfaChallengeSecret,
      { expiresIn: 300 }
    );
    await expect(
      mfaService.verify({ challengeToken: wrongPurpose, code: '123456' })
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_INVALID',
      statusCode: 401
    });
    expect(mockUserFindById).not.toHaveBeenCalled();
  });

  it('rejects a token whose userId is missing', async () => {
    const noUser = jwt.sign(
      { purpose: 'mfa_challenge', jti: crypto.randomUUID() },
      appConfig.jwtMfaChallengeSecret,
      { expiresIn: 300 }
    );
    await expect(
      mfaService.verify({ challengeToken: noUser, code: '123456' })
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_INVALID',
      statusCode: 401
    });
    expect(mockUserFindById).not.toHaveBeenCalled();
  });
});

// ----- verify — replay protection --------------------------------------------

describe('MfaService.verify — replay protection', () => {
  it('rejects a previously-consumed challenge with MFA_CHALLENGE_REPLAY', async () => {
    const { secretBytes, secretBase32 } = freshSecret();
    setupEnabledUser({ secretBytes });
    const token = mfaService.issueChallenge(VALID_USER_ID);
    const code = authenticator.generate(secretBase32);

    // First verification succeeds and marks the jti consumed.
    const first = await mfaService.verify({ challengeToken: token, code });
    expect(first).toEqual({
      userId: VALID_USER_ID,
      recoveryCodesExhausted: true // empty recoveryCodeHashes by default
    });

    // Re-arm the mocks so a second verify call can run.
    setupEnabledUser({ secretBytes });

    // Replay must be rejected with MFA_CHALLENGE_REPLAY (still HTTP 401).
    await expect(
      mfaService.verify({ challengeToken: token, code })
    ).rejects.toMatchObject({
      name: 'MfaChallengeInvalidError',
      code: 'MFA_CHALLENGE_REPLAY',
      statusCode: 401
    });
  });

  it('does not consume the jti when verification fails', async () => {
    const { secretBytes, secretBase32 } = freshSecret();
    setupEnabledUser({ secretBytes });
    const token = mfaService.issueChallenge(VALID_USER_ID);

    // Wrong code — verification fails, the jti must remain consumable.
    await expect(
      mfaService.verify({ challengeToken: token, code: '000000' })
    ).rejects.toMatchObject({ code: 'MFA_CHALLENGE_FAILED' });

    // Now retry with a valid code: it must succeed (the LRU did not record
    // a failed attempt, satisfying Requirement 2.7's "same challengeToken
    // remains valid for retry").
    setupEnabledUser({ secretBytes });
    const code = authenticator.generate(secretBase32);
    const result = await mfaService.verify({ challengeToken: token, code });
    expect(result).toEqual({
      userId: VALID_USER_ID,
      recoveryCodesExhausted: true
    });
  });
});

// ----- verify — TOTP success path --------------------------------------------

describe('MfaService.verify — TOTP success', () => {
  it('returns userId + recoveryCodesExhausted=false when codes remain', async () => {
    const { secretBytes, secretBase32 } = freshSecret();
    // Stash a single bcrypt-hashed recovery code so the post-success array
    // is non-empty and recoveryCodesExhausted should be false.
    const recoveryCodeHashes = [await bcrypt.hash('UNUSEDCODE', 4)];
    setupEnabledUser({ secretBytes, recoveryCodeHashes });

    const token = mfaService.issueChallenge(VALID_USER_ID);
    const code = authenticator.generate(secretBase32);

    const result = await mfaService.verify({ challengeToken: token, code });
    expect(result).toEqual({
      userId: VALID_USER_ID,
      recoveryCodesExhausted: false
    });

    // TOTP success must not modify recoveryCodeHashes via $pull. The
    // failedAttempts reset is performed via a separate `updateOne` $set,
    // so we assert the only updateOne call carries that reset payload —
    // not a $pull.
    expect(mockUserUpdateOne).toHaveBeenCalledTimes(1);
    const [resetFilter, resetUpdate] = mockUserUpdateOne.mock.calls[0];
    expect(resetFilter).toEqual({ _id: VALID_USER_ID });
    expect(resetUpdate).toEqual({
      $set: {
        failedAttempts: 0,
        isLocked: false,
        lockedUntil: null
      }
    });
  });

  it('reports recoveryCodesExhausted=true when no recovery codes are stored', async () => {
    const { secretBytes, secretBase32 } = freshSecret();
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });

    const token = mfaService.issueChallenge(VALID_USER_ID);
    const code = authenticator.generate(secretBase32);

    const result = await mfaService.verify({ challengeToken: token, code });
    expect(result).toEqual({
      userId: VALID_USER_ID,
      recoveryCodesExhausted: true
    });
    // Only the failedAttempts reset is written on a TOTP success path.
    expect(mockUserUpdateOne).toHaveBeenCalledTimes(1);
    expect(mockUserUpdateOne).toHaveBeenCalledWith(
      { _id: VALID_USER_ID },
      {
        $set: {
          failedAttempts: 0,
          isLocked: false,
          lockedUntil: null
        }
      }
    );
  });
});

// ----- verify — recovery-code path -------------------------------------------

describe('MfaService.verify — recovery-code success', () => {
  it('matches a recovery code when TOTP fails and removes the matched hash', async () => {
    const { secretBytes } = freshSecret();
    const codeA = 'AAAAAAAAAA';
    const codeB = 'BBBBBBBBBB';
    const hashA = await bcrypt.hash(codeA, 4);
    const hashB = await bcrypt.hash(codeB, 4);
    setupEnabledUser({
      secretBytes,
      recoveryCodeHashes: [hashA, hashB]
    });

    const token = mfaService.issueChallenge(VALID_USER_ID);

    const result = await mfaService.verify({
      challengeToken: token,
      code: codeB
    });

    expect(result).toEqual({
      userId: VALID_USER_ID,
      recoveryCodesExhausted: false // hashA still remains
    });

    // Two updateOne calls: $pull of the matched recovery hash, then the
    // failedAttempts reset on the success path.
    expect(mockUserUpdateOne).toHaveBeenCalledTimes(2);
    const [pullFilter, pullUpdate] = mockUserUpdateOne.mock.calls[0];
    expect(pullFilter).toEqual({ _id: VALID_USER_ID });
    expect(pullUpdate).toEqual({ $pull: { recoveryCodeHashes: hashB } });

    const [resetFilter, resetUpdate] = mockUserUpdateOne.mock.calls[1];
    expect(resetFilter).toEqual({ _id: VALID_USER_ID });
    expect(resetUpdate).toEqual({
      $set: {
        failedAttempts: 0,
        isLocked: false,
        lockedUntil: null
      }
    });
  });

  it('reports recoveryCodesExhausted=true when consuming the last recovery code', async () => {
    const { secretBytes } = freshSecret();
    const lastCode = 'LASTCODEXX';
    const hash = await bcrypt.hash(lastCode, 4);
    setupEnabledUser({
      secretBytes,
      recoveryCodeHashes: [hash]
    });

    const token = mfaService.issueChallenge(VALID_USER_ID);

    const result = await mfaService.verify({
      challengeToken: token,
      code: lastCode
    });

    expect(result).toEqual({
      userId: VALID_USER_ID,
      recoveryCodesExhausted: true
    });
    // $pull of the matched recovery hash followed by failedAttempts reset.
    expect(mockUserUpdateOne).toHaveBeenCalledTimes(2);
    expect(mockUserUpdateOne).toHaveBeenNthCalledWith(
      1,
      { _id: VALID_USER_ID },
      { $pull: { recoveryCodeHashes: hash } }
    );
    expect(mockUserUpdateOne).toHaveBeenNthCalledWith(
      2,
      { _id: VALID_USER_ID },
      {
        $set: {
          failedAttempts: 0,
          isLocked: false,
          lockedUntil: null
        }
      }
    );
  });
});

// ----- verify — failure path -------------------------------------------------

describe('MfaService.verify — failure path', () => {
  it('throws MFA_CHALLENGE_FAILED when neither TOTP nor any recovery code matches', async () => {
    const { secretBytes } = freshSecret();
    const hash = await bcrypt.hash('STOREDCODE', 4);
    setupEnabledUser({
      secretBytes,
      recoveryCodeHashes: [hash]
    });

    const token = mfaService.issueChallenge(VALID_USER_ID);

    await expect(
      mfaService.verify({ challengeToken: token, code: 'NOMATCHHERE' })
    ).rejects.toMatchObject({
      name: 'MfaChallengeFailedError',
      code: 'MFA_CHALLENGE_FAILED',
      statusCode: 401
    });

    // No $pull on failure.
    expect(mockUserUpdateOne).not.toHaveBeenCalled();
  });

  it('throws MFA_CHALLENGE_FAILED when code is empty/missing', async () => {
    const { secretBytes } = freshSecret();
    setupEnabledUser({ secretBytes });

    const token = mfaService.issueChallenge(VALID_USER_ID);

    await expect(
      mfaService.verify({ challengeToken: token, code: '' })
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_FAILED',
      statusCode: 401
    });

    await expect(
      mfaService.verify({ challengeToken: token, code: undefined })
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_FAILED',
      statusCode: 401
    });
  });

  it('throws MFA_CHALLENGE_INVALID when the user has been deleted', async () => {
    setNoUser();
    const token = mfaService.issueChallenge(VALID_USER_ID);

    await expect(
      mfaService.verify({ challengeToken: token, code: '123456' })
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_INVALID',
      statusCode: 401
    });
  });
});

// ----- verify — LRU capacity -------------------------------------------------

describe('MfaService verify — consumed-jti LRU', () => {
  it('exposes the configured 10 000 capacity and 5-minute TTL constants', () => {
    expect(mfaService.CONSUMED_JTI_CAPACITY).toBe(10_000);
    expect(mfaService.CONSUMED_JTI_TTL_MS).toBe(5 * 60 * 1000);
  });

  it('evicts the oldest entry when the LRU is at capacity', () => {
    const lru = mfaService._getConsumedChallengeJtis();
    lru.clear();

    // Stuff the LRU exactly to capacity by hand.
    for (let i = 0; i < mfaService.CONSUMED_JTI_CAPACITY; i += 1) {
      lru.set(`jti-${i}`, Date.now());
    }
    expect(lru.size).toBe(mfaService.CONSUMED_JTI_CAPACITY);

    // Issuing + verifying a new challenge would mark a new jti consumed.
    // The verify path is exercised end-to-end above; here we directly use
    // the public surface to drive the eviction logic via a fresh verify
    // call so we don't reach into private functions.
    const fresh = jwt.sign(
      {
        userId: VALID_USER_ID,
        purpose: 'mfa_challenge',
        jti: 'jti-fresh-eviction'
      },
      appConfig.jwtMfaChallengeSecret,
      { expiresIn: 300 }
    );
    const { secretBytes, secretBase32 } = freshSecret();
    setupEnabledUser({ secretBytes });

    return mfaService
      .verify({
        challengeToken: fresh,
        code: authenticator.generate(secretBase32)
      })
      .then(() => {
        // Capacity is preserved (10 000) and the oldest entry was evicted
        // to make room for the new one.
        expect(lru.size).toBe(mfaService.CONSUMED_JTI_CAPACITY);
        expect(lru.has('jti-0')).toBe(false);
        expect(lru.has('jti-fresh-eviction')).toBe(true);
      });
  });

  it('treats entries past the TTL as not consumed (lazy eviction)', async () => {
    const lru = mfaService._getConsumedChallengeJtis();
    lru.clear();

    // Pre-seed with a stale entry that is well past the 5-minute TTL.
    const staleJti = 'jti-stale';
    const staleTimestamp = Date.now() - mfaService.CONSUMED_JTI_TTL_MS - 1;
    lru.set(staleJti, staleTimestamp);

    // A challenge bearing the stale jti must not be treated as a replay.
    const token = jwt.sign(
      { userId: VALID_USER_ID, purpose: 'mfa_challenge', jti: staleJti },
      appConfig.jwtMfaChallengeSecret,
      { expiresIn: 300 }
    );
    const { secretBytes, secretBase32 } = freshSecret();
    setupEnabledUser({ secretBytes });

    const result = await mfaService.verify({
      challengeToken: token,
      code: authenticator.generate(secretBase32)
    });
    expect(result.userId).toBe(VALID_USER_ID);
  });
});
