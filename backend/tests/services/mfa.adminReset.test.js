/**
 * Unit tests for MfaService.adminReset (task 5.12).
 *
 * Covers Requirements 2.10 and 2.12:
 *
 *   - Successful reset clears `mfaEnabled`, `mfaPendingActivation`, the
 *     `(mfaSecretCiphertext, mfaSecretIv, mfaSecretTag)` triple, and
 *     `recoveryCodeHashes`, then revokes every refresh-token `jti` for the
 *     target user via SessionService with reason `mfa_reset`.
 *   - The atomic update uses `findOneAndUpdate({ _id: targetUserId }, $set)`
 *     with `{ new: true }` and DOES NOT filter on `mfaEnabled: true` — the
 *     admin path is destination-state-driven.
 *   - When the target user does not exist, the call rejects with HTTP 404
 *     `USER_NOT_FOUND`. No User document is mutated and no session
 *     revocations are issued.
 *   - When `targetUserId` is missing/empty/null, the call rejects with
 *     HTTP 404 `USER_NOT_FOUND` BEFORE any DB read, with no state changes.
 *   - The audit entry (`actionType: 'mfa_reset'`) is the CONTROLLER's
 *     responsibility (via `withAudit`); the service body does not write
 *     to the AuditLog. This file therefore does not assert on AuditLog
 *     calls — there are none from this service path.
 */

'use strict';

// JWT_MFA_CHALLENGE_SECRET is required to even import app.config.validate;
// the adminReset flow does not use it, but app.config is loaded transitively
// by mfa.service. The unit tests do not invoke `validate()`.
process.env.JWT_MFA_CHALLENGE_SECRET =
  process.env.JWT_MFA_CHALLENGE_SECRET || 'unit-test-mfa-challenge-secret';

// --- Mock the User model so we can drive the write path. ------------------
const mockUserFindOneAndUpdate = jest.fn();
jest.mock('../../src/models/User', () => ({
  findOneAndUpdate: (...args) => mockUserFindOneAndUpdate(...args)
}));

// --- Mock SessionService.revokeAllForUser so adminReset's revocation step
// is observable without touching the SessionRevocation collection. The
// default resolves to a `{ revoked }` shape consistent with the real
// service.
const mockRevokeAllForUser = jest.fn();
jest.mock('../../src/services/session.service', () => ({
  revokeAllForUser: (...args) => mockRevokeAllForUser(...args)
}));

const mfaService = require('../../src/services/mfa.service');

const TARGET_USER_ID = '507f1f77bcf86cd799439011';
const ADMIN_USER_ID = '507f1f77bcf86cd799439099';

beforeEach(() => {
  jest.clearAllMocks();

  // Default findOneAndUpdate behaviour: succeed and echo a sane post-update
  // document so adminReset proceeds to the revocation step. Tests that
  // need a different shape (e.g. user not found) override this.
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
});

// ----- Success path ----------------------------------------------------------

describe('MfaService.adminReset — success', () => {
  it('clears MFA fields and revokes all sessions with reason mfa_reset', async () => {
    const result = await mfaService.adminReset(TARGET_USER_ID, ADMIN_USER_ID);

    expect(result).toEqual({ userId: TARGET_USER_ID });

    // Atomic clear: filter is keyed by _id only (no mfaEnabled gate); the
    // $set payload nulls the secret triple and resets recoveryCodeHashes
    // wholesale. `{ new: true }` returns the post-update document so the
    // service can detect a missing user via a null return.
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, opts] = mockUserFindOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ _id: TARGET_USER_ID });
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
      userId: TARGET_USER_ID,
      reason: 'mfa_reset'
    });
  });

  it('proceeds even when the target user already has MFA cleared', async () => {
    // The admin path is destination-state-driven: it does not require
    // mfaEnabled === true. As long as the user exists, the field clear
    // and session revocation both run.
    mockUserFindOneAndUpdate.mockResolvedValueOnce({
      _id: TARGET_USER_ID,
      mfaEnabled: false,
      mfaPendingActivation: false,
      mfaSecretCiphertext: null,
      mfaSecretIv: null,
      mfaSecretTag: null,
      recoveryCodeHashes: []
    });

    const result = await mfaService.adminReset(TARGET_USER_ID, ADMIN_USER_ID);

    expect(result).toEqual({ userId: TARGET_USER_ID });
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mockRevokeAllForUser).toHaveBeenCalledWith({
      userId: TARGET_USER_ID,
      reason: 'mfa_reset'
    });
  });

  it('returns the target user id as a string regardless of input shape', async () => {
    // ObjectId-like inputs are stringified in the return value, mirroring
    // the contract of `disable` / `verify` / `activate`.
    const objectIdLike = {
      toString() { return TARGET_USER_ID; }
    };
    mockUserFindOneAndUpdate.mockResolvedValueOnce({
      _id: objectIdLike,
      mfaEnabled: false
    });

    const result = await mfaService.adminReset(objectIdLike, ADMIN_USER_ID);
    expect(result).toEqual({ userId: TARGET_USER_ID });
    expect(mockRevokeAllForUser).toHaveBeenCalledWith({
      userId: TARGET_USER_ID,
      reason: 'mfa_reset'
    });
  });
});

// ----- USER_NOT_FOUND when the target user does not exist -------------------

describe('MfaService.adminReset — target user does not exist', () => {
  it('throws USER_NOT_FOUND when findOneAndUpdate returns null', async () => {
    mockUserFindOneAndUpdate.mockResolvedValueOnce(null);

    await expect(
      mfaService.adminReset(TARGET_USER_ID, ADMIN_USER_ID)
    ).rejects.toMatchObject({
      name: 'UserNotFoundError',
      code: 'USER_NOT_FOUND',
      statusCode: 404
    });

    // Field-clear attempt was made (we cannot know the user is missing
    // without reading first), but session revocation MUST NOT run when
    // the target is absent — Requirement 2.10 says "no state changes".
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });
});

// ----- USER_NOT_FOUND when targetUserId is missing/empty/null ---------------

describe('MfaService.adminReset — missing targetUserId', () => {
  it.each([
    ['undefined', undefined],
    ['null',      null],
    ['empty string', ''],
    ['zero',      0]
  ])('throws USER_NOT_FOUND when targetUserId is %s', async (_label, value) => {
    await expect(
      mfaService.adminReset(value, ADMIN_USER_ID)
    ).rejects.toMatchObject({
      name: 'UserNotFoundError',
      code: 'USER_NOT_FOUND',
      statusCode: 404
    });

    // Defensive guard short-circuits BEFORE any DB read, so neither the
    // User update nor the session revocation are issued. Critical for the
    // "no state changes when the target is absent" guarantee.
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockRevokeAllForUser).not.toHaveBeenCalled();
  });
});

// ----- Surface from SessionService -------------------------------------------

describe('MfaService.adminReset — session revocation failure', () => {
  it('propagates SessionService.revokeAllForUser failures to the caller', async () => {
    // The User document has already been cleared at this point. A
    // transient SessionService failure surfaces to the caller (the
    // controller in production), mirroring the ordering used by the
    // `disable` flow. The User-side mutation is not rolled back —
    // `withAudit` at the controller boundary handles the broader
    // atomicity story.
    mockRevokeAllForUser.mockRejectedValueOnce(
      new Error('SessionService boom')
    );

    await expect(
      mfaService.adminReset(TARGET_USER_ID, ADMIN_USER_ID)
    ).rejects.toThrow('SessionService boom');

    expect(mockUserFindOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mockRevokeAllForUser).toHaveBeenCalledTimes(1);
  });
});
