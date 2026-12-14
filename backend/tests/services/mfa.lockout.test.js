/**
 * Unit tests for the failed-attempts and lockout integration on
 * `MfaService.verify` (task 5.8).
 *
 * Covers Requirement 2.7:
 *
 *   - A failed `verify` call increments `user.failedAttempts` via `$inc`
 *     using a single `findOneAndUpdate` round-trip.
 *   - When the post-increment counter reaches 5, the account is locked:
 *     `isLocked` is set to true and `lockedUntil` is set to `now + 30
 *     minutes` (matching the existing login-lockout policy in
 *     `auth.controller.js`).
 *   - The challenge `jti` is NOT marked consumed on failure, so the same
 *     valid token remains available for retry until the 5-minute expiry
 *     elapses or the lockout itself blocks further verification.
 *   - On success, `failedAttempts` is reset to 0 and `isLocked` /
 *     `lockedUntil` are cleared, mirroring the existing successful-login
 *     reset.
 */

'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { authenticator } = require('otplib');

// The MFA challenge secret has to be present before mfa.service / app.config
// are required so the module-level cache picks it up.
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

// --- Short-circuit AES-256-GCM with a deterministic identity transform so
// the test exercises the real otplib verification path against the same
// secret bytes that the service would have generated. We never need to hit
// the real crypto layer to drive the lockout logic.
const mockEncrypt = jest.fn();
const mockDecrypt = jest.fn();
jest.mock('../../src/utils/encryption.service', () => ({
  encrypt: (...args) => mockEncrypt(...args),
  decrypt: (...args) => mockDecrypt(...args)
}));

const mfaService = require('../../src/services/mfa.service');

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

function freshSecret() {
  const secretBytes = crypto.randomBytes(20);
  const secretBase32 = authenticator.encode(secretBytes);
  return { secretBytes, secretBase32 };
}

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
  // so the lockout transition does not fire under default settings; each
  // test that exercises the lockout transition overrides this explicitly.
  mockUserFindOneAndUpdate.mockResolvedValue({
    _id: VALID_USER_ID,
    failedAttempts: 1,
    isLocked: false
  });
});

// ----- Failure-path increment ------------------------------------------------

describe('MfaService.verify — failedAttempts increment on failure', () => {
  it('increments failedAttempts via $inc when neither TOTP nor any recovery code matches', async () => {
    const { secretBytes } = freshSecret();
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });

    const token = mfaService.issueChallenge(VALID_USER_ID);

    await expect(
      mfaService.verify({ challengeToken: token, code: '000000' })
    ).rejects.toMatchObject({
      name: 'MfaChallengeFailedError',
      code: 'MFA_CHALLENGE_FAILED',
      statusCode: 401
    });

    // Exactly one findOneAndUpdate call carrying the $inc payload.
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, options] =
      mockUserFindOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ _id: VALID_USER_ID });
    expect(update).toEqual({ $inc: { failedAttempts: 1 } });
    expect(options).toEqual(expect.objectContaining({ new: true }));
  });

  it('increments failedAttempts even when the supplied code is empty', async () => {
    const { secretBytes } = freshSecret();
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });

    const token = mfaService.issueChallenge(VALID_USER_ID);

    await expect(
      mfaService.verify({ challengeToken: token, code: '' })
    ).rejects.toMatchObject({ code: 'MFA_CHALLENGE_FAILED' });

    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: VALID_USER_ID },
      { $inc: { failedAttempts: 1 } },
      expect.objectContaining({ new: true })
    );
  });

  it('does not lock the account on the 1st through 4th failure', async () => {
    const { secretBytes } = freshSecret();
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });

    for (const counter of [1, 2, 3, 4]) {
      mockUserFindOneAndUpdate.mockResolvedValueOnce({
        _id: VALID_USER_ID,
        failedAttempts: counter,
        isLocked: false
      });

      const token = mfaService.issueChallenge(VALID_USER_ID);

      // eslint-disable-next-line no-await-in-loop
      await expect(
        mfaService.verify({ challengeToken: token, code: '000000' })
      ).rejects.toMatchObject({ code: 'MFA_CHALLENGE_FAILED' });
    }

    // No lock-write should have occurred under the threshold (4 < 5).
    const lockCalls = mockUserUpdateOne.mock.calls.filter(([, update]) =>
      update && update.$set && update.$set.isLocked === true
    );
    expect(lockCalls).toHaveLength(0);
  });
});

// ----- Lockout transition at the 5th failure ---------------------------------

describe('MfaService.verify — lockout at the 5th consecutive failure', () => {
  it('locks the account when the post-increment failedAttempts reaches 5', async () => {
    const { secretBytes } = freshSecret();
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });

    // The post-$inc document reports failedAttempts === 5 — the threshold
    // for the 30-minute lockout.
    mockUserFindOneAndUpdate.mockResolvedValueOnce({
      _id: VALID_USER_ID,
      failedAttempts: 5,
      isLocked: false
    });

    const token = mfaService.issueChallenge(VALID_USER_ID);

    const before = Date.now();
    await expect(
      mfaService.verify({ challengeToken: token, code: '000000' })
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_FAILED',
      statusCode: 401
    });
    const after = Date.now();

    // Exactly one updateOne call applying the lock $set. Must include
    // isLocked=true and a lockedUntil ~30 minutes in the future.
    expect(mockUserUpdateOne).toHaveBeenCalledTimes(1);
    const [filter, update] = mockUserUpdateOne.mock.calls[0];
    expect(filter).toEqual({ _id: VALID_USER_ID });
    expect(update.$set).toBeDefined();
    expect(update.$set.isLocked).toBe(true);
    expect(update.$set.lockedUntil).toBeInstanceOf(Date);

    const lockedUntilMs = update.$set.lockedUntil.getTime();
    // 30 minutes = 1800000 ms. Allow a few seconds of slack for test
    // scheduling and clock granularity.
    expect(lockedUntilMs).toBeGreaterThanOrEqual(before + 30 * 60 * 1000 - 500);
    expect(lockedUntilMs).toBeLessThanOrEqual(after + 30 * 60 * 1000 + 500);
  });

  it('does not re-lock when the user is already locked', async () => {
    const { secretBytes } = freshSecret();
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });

    // failedAttempts is already past the threshold and the user is
    // already locked from a prior failed attempt — the verify path
    // should not issue a redundant lock-write.
    mockUserFindOneAndUpdate.mockResolvedValueOnce({
      _id: VALID_USER_ID,
      failedAttempts: 6,
      isLocked: true
    });

    const token = mfaService.issueChallenge(VALID_USER_ID);

    await expect(
      mfaService.verify({ challengeToken: token, code: '000000' })
    ).rejects.toMatchObject({ code: 'MFA_CHALLENGE_FAILED' });

    expect(mockUserUpdateOne).not.toHaveBeenCalled();
  });
});

// ----- Challenge jti is NOT consumed on failure ------------------------------

describe('MfaService.verify — challenge jti not consumed on failure', () => {
  it('leaves the consumed-jti LRU empty after a failed verify', async () => {
    const { secretBytes } = freshSecret();
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });

    const lru = mfaService._getConsumedChallengeJtis();
    expect(lru.size).toBe(0);

    const token = mfaService.issueChallenge(VALID_USER_ID);
    await expect(
      mfaService.verify({ challengeToken: token, code: '000000' })
    ).rejects.toMatchObject({ code: 'MFA_CHALLENGE_FAILED' });

    // The challenge jti must remain unconsumed so the same token can be
    // retried until expiry or lockout (Requirement 2.7).
    expect(lru.size).toBe(0);
  });

  it('still rejects a failed-then-replayed valid attempt as a replay only after success', async () => {
    const { secretBytes, secretBase32 } = freshSecret();
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });

    const token = mfaService.issueChallenge(VALID_USER_ID);

    // Failed attempt — the jti must remain available for retry.
    await expect(
      mfaService.verify({ challengeToken: token, code: '000000' })
    ).rejects.toMatchObject({ code: 'MFA_CHALLENGE_FAILED' });

    // Re-arm the user for the next call (the prior call's mocks may
    // have been consumed depending on `mockReturnValue` vs
    // `mockReturnValueOnce`).
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });

    // A subsequent valid TOTP attempt with the same token must succeed.
    const validCode = authenticator.generate(secretBase32);
    const ok = await mfaService.verify({
      challengeToken: token,
      code: validCode
    });
    expect(ok).toEqual({
      userId: VALID_USER_ID,
      recoveryCodesExhausted: true
    });

    // After success, the jti is consumed — replaying must now reject.
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });
    await expect(
      mfaService.verify({ challengeToken: token, code: validCode })
    ).rejects.toMatchObject({
      code: 'MFA_CHALLENGE_REPLAY',
      statusCode: 401
    });
  });
});

// ----- Success-path counter reset --------------------------------------------

describe('MfaService.verify — success resets failedAttempts and clears lock', () => {
  it('resets failedAttempts to 0 and clears isLocked/lockedUntil on TOTP success', async () => {
    const { secretBytes, secretBase32 } = freshSecret();
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [] });

    const token = mfaService.issueChallenge(VALID_USER_ID);
    const code = authenticator.generate(secretBase32);

    const result = await mfaService.verify({ challengeToken: token, code });
    expect(result).toEqual({
      userId: VALID_USER_ID,
      recoveryCodesExhausted: true
    });

    // Exactly one updateOne carrying the reset $set. No findOneAndUpdate
    // (that one is reserved for the failure-path $inc).
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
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

  it('resets failedAttempts and clears lock fields on recovery-code success', async () => {
    const { secretBytes } = freshSecret();
    const bcrypt = require('bcryptjs');
    const rawCode = 'AAAAAAAAAA';
    const hash = await bcrypt.hash(rawCode, 4);
    setupEnabledUser({ secretBytes, recoveryCodeHashes: [hash] });

    const token = mfaService.issueChallenge(VALID_USER_ID);

    const result = await mfaService.verify({
      challengeToken: token,
      code: rawCode
    });
    expect(result).toEqual({
      userId: VALID_USER_ID,
      recoveryCodesExhausted: true
    });

    // Two updateOne calls: $pull of the matched recovery hash, then the
    // failedAttempts reset.
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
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
