/**
 * MfaService
 *
 * Multi-factor authentication (TOTP) for the auth-onboarding-completion
 * feature. This module currently implements:
 *
 *   - task 5.1 — `enroll(userId)`
 *   - task 5.3 — `activate(userId, code)` plus the `verifyTotp` wrapper
 *   - task 5.5 — `issueChallenge(userId)` and `verify({ challengeToken, code })`
 *               with replay protection via an inline 5-minute / 10k-capacity
 *               consumed-jti LRU.
 *   - task 5.10 — `disable(userId, code)` with `MFA_REQUIRED_ROLES` gating.
 *   - task 5.12 — `adminReset(targetUserId, adminUserId)` for admin-driven
 *                 MFA clearing without code verification.
 *
 * Behaviour (task 5.1):
 *
 *   - Look up the user by id.
 *   - When `user.mfaEnabled === true`, reject with HTTP 409
 *     `MFA_ALREADY_ENROLLED` and do not modify any field on the user.
 *   - Otherwise, generate a fresh 160-bit (20-byte) TOTP secret, derive a
 *     standards-compliant `otpauth://totp/...` provisioning URI with the
 *     parameter ordering required by the spec
 *     (`secret&issuer&algorithm&digits&period`), generate exactly
 *     `appConfig.recoveryCodeCount` (default 10) raw 10-character
 *     `[A-Z0-9]` recovery codes, bcrypt-hash each at cost 10, and encrypt
 *     the TOTP secret with the existing AES-256-GCM `encryption.service`.
 *   - Persist `(mfaSecretCiphertext, mfaSecretIv, mfaSecretTag,
 *     recoveryCodeHashes)` on the user *atomically*, replacing any prior
 *     pending material in a single document update. Set
 *     `mfaEnabled = false` and `mfaPendingActivation = true` in the same
 *     update.
 *   - Return `{ otpauthUri, secretBase32, recoveryCodes }` so the controller
 *     can surface the raw secret + raw codes to the user exactly once.
 *
 * The function never persists the plaintext secret or any plaintext recovery
 * code, satisfying Requirement 2.11 (encrypted-at-rest) and the design's
 * "encrypted-only persistence" property (Property 6).
 *
 * Errors carry `statusCode` and `code` so the global `errorHandler.middleware`
 * converts them to the standard envelope.
 *
 * Requirements: 2.1, 2.2, 2.11
 */

'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { authenticator } = require('otplib');

const User = require('../models/User');
const encryptionService = require('../utils/encryption.service');
const appConfig = require('../config/app.config');
const sessionService = require('./session.service');

// ----- Constants -------------------------------------------------------------

const TOTP_SECRET_BYTES = 20;            // 160 bits, RFC 6238 / Requirement 2.1
const RECOVERY_CODE_LENGTH = 10;         // 10 characters per recovery code
const RECOVERY_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const RECOVERY_CODE_BCRYPT_COST = 10;    // Per design: cost 10 for short-lived codes
const ISSUER = 'EvidenceVault';

// --- Challenge token ---------------------------------------------------------

/** JWT `purpose` claim value used to discriminate MFA challenge tokens from
 *  any other JWT in the system (Requirement 2.4 / design). */
const MFA_CHALLENGE_PURPOSE = 'mfa_challenge';

/** Lifetime of an MFA challenge token (Requirement 2.4): 5 minutes. */
const MFA_CHALLENGE_TTL_SECONDS = 300;

/** Capacity of the consumed-jti LRU. */
const CONSUMED_JTI_CAPACITY = 10_000;

/** TTL of an entry in the consumed-jti LRU, in milliseconds. */
const CONSUMED_JTI_TTL_MS = 5 * 60 * 1000;

// --- Failed-attempts / lockout (task 5.8) ------------------------------------

/**
 * Maximum consecutive `MfaService.verify` failures before the account is
 * locked under the 5-attempt policy (Requirement 2.7). Mirrors the value
 * used by the existing login lockout in `auth.controller.js`.
 */
const MFA_MAX_FAILED_ATTEMPTS = 5;

/**
 * Lock duration applied when `failedAttempts` reaches
 * `MFA_MAX_FAILED_ATTEMPTS`, in milliseconds (30 minutes). Matches the
 * existing login-lockout duration in `auth.controller.js`.
 */
const MFA_LOCK_DURATION_MS = 30 * 60 * 1000;

// ----- Errors ----------------------------------------------------------------

/**
 * 409 — user already has MFA fully enabled. The originating request must not
 * regenerate or replace the existing TotpSecret / recovery codes.
 */
class MfaAlreadyEnrolledError extends Error {
  constructor() {
    super('MFA is already enrolled for this user.');
    this.name = 'MfaAlreadyEnrolledError';
    this.statusCode = 409;
    this.code = 'MFA_ALREADY_ENROLLED';
  }
}

/**
 * 404 — caller referenced a userId that does not exist. Surfaced as
 * `USER_NOT_FOUND` per the standard error envelope.
 */
class UserNotFoundError extends Error {
  constructor() {
    super('User not found.');
    this.name = 'UserNotFoundError';
    this.statusCode = 404;
    this.code = 'USER_NOT_FOUND';
  }
}

/**
 * 400 — the caller supplied a TOTP `code` that did not verify against the
 * user's pending TotpSecret (Requirement 2.3, error code
 * `MFA_CODE_INVALID`). The activation state of the user is left untouched.
 */
class MfaCodeInvalidError extends Error {
  constructor() {
    super('The supplied MFA code is invalid.');
    this.name = 'MfaCodeInvalidError';
    this.statusCode = 400;
    this.code = 'MFA_CODE_INVALID';
  }
}

/**
 * 409 — the caller invoked `/auth/mfa/activate` while the user is not in
 * the pending-activation state (Requirement 2.3, error code
 * `MFA_NOT_PENDING`). No code is verified and no state is mutated. This
 * covers two scenarios:
 *   - The user has not yet enrolled (`mfaPendingActivation === false` and
 *     `mfaEnabled === false`).
 *   - The user has already activated (`mfaEnabled === true`); a separate
 *     enrollment-replacement flow is required to roll new pending material.
 */
class MfaNotPendingError extends Error {
  constructor() {
    super('MFA is not pending activation for this user.');
    this.name = 'MfaNotPendingError';
    this.statusCode = 409;
    this.code = 'MFA_NOT_PENDING';
  }
}

/**
 * 401 — the MFA challenge token is missing, malformed, has an invalid
 * signature, has expired, carries the wrong `purpose` claim, or has
 * already been consumed (replay). Surfaced as `MFA_CHALLENGE_INVALID`
 * per Requirement 2.5 / 2.7 (the spec lumps signature/expiry/wrong-purpose
 * failures alongside replay failures into the broader 401 family; we
 * distinguish replay from invalid-token using a separate error code so the
 * controller can audit them with different reasons).
 *
 * Replay rejections use the more specific `MFA_CHALLENGE_REPLAY` code
 * (also 401) so the auth controller can tell the cases apart in audit logs
 * without leaking the distinction to the client (the HTTP envelope is the
 * same 401).
 */
class MfaChallengeInvalidError extends Error {
  constructor(code = 'MFA_CHALLENGE_INVALID', message = 'The MFA challenge token is invalid.') {
    super(message);
    this.name = 'MfaChallengeInvalidError';
    this.statusCode = 401;
    this.code = code;
  }
}

/**
 * 401 — the user-supplied `code` did not verify as either a TOTP (within
 * the ±1 step window) or any of the user's stored recovery-code bcrypt
 * hashes. The challenge token itself is still valid for retry, subject to
 * the 5-minute expiry and the existing failed-attempts lockout policy
 * (Requirement 2.7). Surfaced as `MFA_CHALLENGE_FAILED`.
 */
class MfaChallengeFailedError extends Error {
  constructor() {
    super('MFA verification failed.');
    this.name = 'MfaChallengeFailedError';
    this.statusCode = 401;
    this.code = 'MFA_CHALLENGE_FAILED';
  }
}

/**
 * 409 — the user does not currently have MFA enabled, so a `disable` call
 * has nothing to disable. Distinguished from `MFA_NOT_PENDING` (which
 * applies to the `activate` flow) so the caller and audit trail can tell
 * the cases apart. Surfaced as `MFA_NOT_ENABLED` per task 5.10.
 */
class MfaNotEnabledError extends Error {
  constructor() {
    super('MFA is not enabled for this user.');
    this.name = 'MfaNotEnabledError';
    this.statusCode = 409;
    this.code = 'MFA_NOT_ENABLED';
  }
}

/**
 * 403 — the user's role is in `appConfig.mfaRequiredRoles`, so MFA is
 * mandatory for the account and cannot be disabled by the user. Raised
 * BEFORE any code verification so no MFA fields are mutated and the
 * supplied code's validity is not leaked through differential behaviour.
 * Also surfaced from the `/auth/login` path (Requirement 2.9) when an
 * MFA-required-role user has not yet enrolled. Surfaced as
 * `MFA_ENROLLMENT_REQUIRED` per task 5.10 / Requirement 2.8 / 2.9.
 */
class MfaEnrollmentRequiredError extends Error {
  constructor() {
    super('MFA enrollment is required for this user.');
    this.name = 'MfaEnrollmentRequiredError';
    this.statusCode = 403;
    this.code = 'MFA_ENROLLMENT_REQUIRED';
  }
}

// ----- Helpers ---------------------------------------------------------------

/**
 * Generate a fresh 160-bit TOTP secret as both raw bytes and base32.
 *
 * The base32 encoding is produced by `otplib`'s authenticator key encoder so
 * that the same library used for verification (task 5.3) round-trips the
 * value without surprises.
 *
 * @returns {{ secretBytes: Buffer, secretBase32: string }}
 */
function generateTotpSecret() {
  const secretBytes = crypto.randomBytes(TOTP_SECRET_BYTES);
  const secretBase32 = authenticator.encode(secretBytes);
  return { secretBytes, secretBase32 };
}

/**
 * Generate exactly one `[A-Z0-9]` recovery code of `RECOVERY_CODE_LENGTH`
 * characters. Uses `crypto.randomInt` for a uniform draw from the alphabet
 * (`randomBytes` modulo length would bias the distribution).
 *
 * @returns {string}
 */
function generateOneRecoveryCode() {
  const chars = new Array(RECOVERY_CODE_LENGTH);
  for (let i = 0; i < RECOVERY_CODE_LENGTH; i += 1) {
    chars[i] = RECOVERY_CODE_ALPHABET.charAt(
      crypto.randomInt(RECOVERY_CODE_ALPHABET.length)
    );
  }
  return chars.join('');
}

/**
 * Generate `count` recovery codes. The default count is sourced from
 * `appConfig.recoveryCodeCount` (which itself defaults to 10).
 *
 * @param {number} count
 * @returns {string[]}
 */
function generateRecoveryCodes(count) {
  const out = new Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = generateOneRecoveryCode();
  }
  return out;
}

/**
 * Build the `otpauth://` provisioning URI in the *exact* shape demanded by
 * Requirement 2.1:
 *
 *   otpauth://totp/EvidenceVault:<email>?secret=<base32>&issuer=EvidenceVault
 *           &algorithm=SHA1&digits=6&period=30
 *
 * The label `EvidenceVault:<email>` is URL-encoded as a single path segment,
 * matching the Google Authenticator KeyUriFormat conventions. Parameter
 * ordering is fixed (not derived from object key order) because the
 * acceptance criterion lists them in a specific order.
 *
 * @param {string} email           User email — must be non-empty.
 * @param {string} secretBase32    Base32-encoded TOTP secret.
 * @returns {string}
 */
function buildOtpauthUri(email, secretBase32) {
  if (typeof email !== 'string' || email.length === 0) {
    throw new Error('MfaService.enroll: user email is required for keyuri');
  }
  // Encode the label segment ("Issuer:account") as a single URI path
  // component. encodeURIComponent encodes the colon as %3A which still
  // parses correctly in every authenticator app we target; encoding the
  // whole string keeps the function safe for emails with `+`, `&`, etc.
  const label = encodeURIComponent(`${ISSUER}:${email}`);
  const params =
    `secret=${encodeURIComponent(secretBase32)}` +
    `&issuer=${encodeURIComponent(ISSUER)}` +
    `&algorithm=SHA1` +
    `&digits=6` +
    `&period=30`;
  return `otpauth://totp/${label}?${params}`;
}

/**
 * bcrypt-hash every recovery code at cost `RECOVERY_CODE_BCRYPT_COST`.
 * Hashing is the cryptographic boundary for recovery codes — only the hash
 * is persisted, the raw code is returned to the caller exactly once.
 *
 * @param {string[]} rawCodes
 * @returns {Promise<string[]>}
 */
async function hashRecoveryCodes(rawCodes) {
  return Promise.all(
    rawCodes.map(code => bcrypt.hash(code, RECOVERY_CODE_BCRYPT_COST))
  );
}

// ----- Public API ------------------------------------------------------------

/**
 * `otplib` authenticator instance pre-cloned with the verification options
 * required by Requirement 2.3:
 *
 *   - `step: 30`       — RFC 6238 30-second time step.
 *   - `window: 1`      — accept the previous, current, and next time-step
 *                         codes (±30 s clock drift). Codes for steps S-2
 *                         or S+2 (or further) MUST NOT verify.
 *
 * Cloning rather than mutating `authenticator.options` preserves the
 * default-options behaviour expected by the `enroll` flow's
 * `authenticator.encode` and `authenticator.generate` calls in tests.
 */
const totpVerifier = authenticator.clone({ step: 30, window: 1 });

/**
 * Wrapper around `otplib.authenticator.check(code, secret)` configured with
 * a 30-second step and a ±1-step window. Returns a strict boolean.
 *
 * Inputs that are not strings (e.g. `null`, `undefined`, numbers) are
 * rejected with `false` rather than thrown so callers can compose this
 * helper into request handlers without additional input guarding.
 *
 * @param {string} secretBase32  Base32-encoded TOTP secret.
 * @param {string} code          User-supplied 6-digit TOTP code.
 * @returns {boolean}
 */
function verifyTotp(secretBase32, code) {
  if (typeof secretBase32 !== 'string' || secretBase32.length === 0) {
    return false;
  }
  if (typeof code !== 'string' || code.length === 0) {
    return false;
  }
  try {
    return totpVerifier.check(code, secretBase32) === true;
  } catch (_err) {
    // `otplib` throws on malformed secrets / codes (e.g. non-base32
    // characters). Treat any thrown error as a verification failure so the
    // caller surfaces `MFA_CODE_INVALID` rather than a 500.
    return false;
  }
}

/**
 * Enroll the given user in MFA, replacing any prior pending enrollment.
 *
 * Implementation notes:
 *
 *   1. Load the user. A missing user surfaces `USER_NOT_FOUND` (404). We do
 *      not silently ignore; the controller layer can choose to map it.
 *   2. If `user.mfaEnabled === true`, throw `MFA_ALREADY_ENROLLED` (409)
 *      immediately, before any secret generation, so no entropy is wasted
 *      and no fields on the user are touched (Requirement 2.2).
 *   3. Generate the secret, the recovery codes, and their bcrypt hashes
 *      OFF the user document. Encrypt the secret with the existing
 *      AES-256-GCM encryption service.
 *   4. Apply the new pending state in a single conditional `findOneAndUpdate`
 *      with `mfaEnabled: false` in the filter. The conditional filter
 *      defends against a TOCTOU race where the user enables MFA between
 *      step 1 and step 4 — the update simply does not match, and we
 *      surface `MFA_ALREADY_ENROLLED`. The single-document update is
 *      itself atomic in MongoDB, so any prior pending material is
 *      replaced wholesale.
 *   5. Return the raw provisioning URI, the base32 secret, and the raw
 *      recovery codes. These values are visible to the client exactly
 *      once.
 *
 * @param {string|object} userId
 * @returns {Promise<{ otpauthUri: string, secretBase32: string, recoveryCodes: string[] }>}
 * @throws {UserNotFoundError}      404 — no user exists for `userId`.
 * @throws {MfaAlreadyEnrolledError} 409 — `user.mfaEnabled === true`.
 */
async function enroll(userId) {
  if (!userId) {
    // Defensive: callers should supply an id, but a missing id is treated
    // as "user not found" rather than a 500 — this mirrors the behaviour
    // of every other service that takes an id and checks existence.
    throw new UserNotFoundError();
  }

  const user = await User.findById(userId).select(
    'email mfaEnabled mfaPendingActivation'
  );
  if (!user) {
    throw new UserNotFoundError();
  }
  if (user.mfaEnabled === true) {
    throw new MfaAlreadyEnrolledError();
  }

  // ----- Generate fresh material ------------------------------------------
  const { secretBytes, secretBase32 } = generateTotpSecret();
  const otpauthUri = buildOtpauthUri(user.email, secretBase32);

  const recoveryCodeCount = Math.max(1, Number(appConfig.recoveryCodeCount) || 10);
  const recoveryCodes = generateRecoveryCodes(recoveryCodeCount);
  const recoveryCodeHashes = await hashRecoveryCodes(recoveryCodes);

  // Encrypt the TOTP secret using the existing AES-256-GCM evidence
  // encryption service so the same key-management boundary covers all
  // sensitive material at rest (Requirement 2.11).
  const { encryptedData, iv, authTag } = encryptionService.encrypt(secretBytes);
  const mfaSecretCiphertext = encryptedData.toString('hex');

  // ----- Atomic conditional update ----------------------------------------
  // The filter `{ _id, mfaEnabled: false }` ensures we never overwrite an
  // active enrollment. The `$set` payload completely replaces any prior
  // pending secret/recovery hashes — this is what "atomically replacing any
  // prior pending TotpSecret and pending RecoveryCode hashes" means in
  // Requirement 2.1.
  const updated = await User.findOneAndUpdate(
    { _id: userId, mfaEnabled: { $ne: true } },
    {
      $set: {
        mfaEnabled: false,
        mfaPendingActivation: true,
        mfaSecretCiphertext,
        mfaSecretIv: iv,
        mfaSecretTag: authTag,
        recoveryCodeHashes
      }
    },
    { new: true }
  );

  if (!updated) {
    // Either the user disappeared between the load and the update, or
    // mfaEnabled was set to true concurrently. Both cases are surfaced to
    // the caller as MFA_ALREADY_ENROLLED rather than a 500 — the client's
    // recovery is the same (the account already has MFA on).
    const stillExists = await User.exists({ _id: userId });
    if (!stillExists) {
      throw new UserNotFoundError();
    }
    throw new MfaAlreadyEnrolledError();
  }

  return {
    otpauthUri,
    secretBase32,
    recoveryCodes
  };
}

/**
 * Activate a previously-enrolled MFA secret by verifying a 6-digit TOTP
 * code against the user's pending TotpSecret.
 *
 * Behaviour (Requirement 2.3):
 *
 *   1. Load the user, selecting only the MFA-relevant fields plus the
 *      encrypted-secret triple. Missing user → `USER_NOT_FOUND` (404).
 *   2. If `user.mfaPendingActivation !== true`, reject with
 *      `MFA_NOT_PENDING` (409). No code is verified — there is no pending
 *      secret to verify against, and we MUST NOT verify a code while the
 *      user is in the active-enabled state because doing so would leak
 *      information about the live secret.
 *   3. Decrypt the persisted ciphertext via the existing AES-256-GCM
 *      `encryption.service` to recover the raw 160-bit TOTP secret.
 *      Re-encode it as base32 — the same encoding the authenticator app
 *      received via the provisioning URI in `enroll`.
 *   4. Verify the supplied `code` with `verifyTotp` (`step: 30`,
 *      `window: 1`). On failure → `MFA_CODE_INVALID` (400); the user's
 *      `mfaEnabled` and `mfaPendingActivation` fields remain unchanged so
 *      the user can retry from the same enrollment.
 *   5. On success, atomically promote the user from pending to enabled
 *      via `findOneAndUpdate({ _id, mfaPendingActivation: true })`. The
 *      conditional filter prevents a TOCTOU race where a concurrent
 *      activation/disable changes the pending flag between steps 1 and 5.
 *      When the conditional update misses we surface `MFA_NOT_PENDING` so
 *      the client behaviour is consistent with state observed at the
 *      time of write.
 *
 * @param {string|object} userId
 * @param {string}        code   user-supplied TOTP code
 * @returns {Promise<{ userId: string }>}
 * @throws {UserNotFoundError}   404 — no user exists for `userId`.
 * @throws {MfaNotPendingError}  409 — `mfaPendingActivation !== true`.
 * @throws {MfaCodeInvalidError} 400 — TOTP verification failed.
 */
async function activate(userId, code) {
  if (!userId) {
    // Mirror the defensive treatment in `enroll` — a missing id is "not
    // found" rather than a 500.
    throw new UserNotFoundError();
  }

  const user = await User.findById(userId).select(
    'mfaEnabled mfaPendingActivation mfaSecretCiphertext mfaSecretIv mfaSecretTag'
  );
  if (!user) {
    throw new UserNotFoundError();
  }
  if (user.mfaPendingActivation !== true) {
    // Covers both "never enrolled" and "already activated" — neither is a
    // legal source state for the activate flow.
    throw new MfaNotPendingError();
  }
  if (
    typeof user.mfaSecretCiphertext !== 'string' ||
    user.mfaSecretCiphertext.length === 0 ||
    typeof user.mfaSecretIv !== 'string' ||
    user.mfaSecretIv.length === 0 ||
    typeof user.mfaSecretTag !== 'string' ||
    user.mfaSecretTag.length === 0
  ) {
    // The pending flag is set but the secret triple is missing — the
    // database is inconsistent with the enrollment invariant. Surface
    // `MFA_NOT_PENDING` rather than 500 so the user can re-enroll from a
    // clean state, and so the response is indistinguishable from the
    // legitimate "not pending" path.
    throw new MfaNotPendingError();
  }

  // Decrypt the secret using the same AES-256-GCM service that `enroll`
  // used. `encryptionService.decrypt` expects the ciphertext as a Buffer —
  // we stored the hex-encoded string, so convert back here. Mirrors the
  // round-trip pattern used by `enroll` for consistency.
  const ciphertextBuffer = Buffer.from(user.mfaSecretCiphertext, 'hex');
  const secretBytes = encryptionService.decrypt(
    ciphertextBuffer,
    user.mfaSecretIv,
    user.mfaSecretTag
  );
  const secretBase32 = authenticator.encode(secretBytes);

  if (!verifyTotp(secretBase32, code)) {
    throw new MfaCodeInvalidError();
  }

  // Promote pending → enabled atomically. The filter requires
  // `mfaPendingActivation: true` so a concurrent disable/activate cannot
  // cause the update to silently no-op into a misleading 200.
  const updated = await User.findOneAndUpdate(
    { _id: userId, mfaPendingActivation: true },
    {
      $set: {
        mfaEnabled: true,
        mfaPendingActivation: false
      }
    },
    { new: true }
  );

  if (!updated) {
    // Concurrent state change between the read and the write. Either the
    // user was disabled/de-enrolled or the pending flag was cleared by
    // another path. The activate flow is no longer applicable.
    throw new MfaNotPendingError();
  }

  return { userId: String(userId) };
}

// ----- Consumed-challenge LRU -----------------------------------------------

/**
 * In-memory LRU tracking the `jti` of every MFA challenge token that has
 * been successfully verified (Requirement 2.5 — a verified challenge MUST
 * NOT be replayable). Implemented inline with a `Map` so that:
 *
 *   - Iteration order is insertion order, which the LRU promotion logic
 *     exploits: deleting and re-setting an entry moves it to the end.
 *   - Eviction is lazy — entries past their TTL are skipped on read and
 *     dropped on insert when the Map is at capacity.
 *
 * Capacity: 10 000 entries. TTL: 5 minutes (matches the challenge token
 * lifetime, so the LRU never holds an entry that could still match a
 * non-expired token).
 *
 * The data structure lives at module scope so the same Map is shared across
 * every call within the process. It is process-local; in a multi-worker
 * deployment a single jti could in theory be replayed once per worker
 * before the persistent revocation list (a future hardening item) kicks in.
 * That tradeoff is acceptable for this feature per the design ("simple
 * Map-based LRU").
 *
 * The Map values store the consumption timestamp (epoch ms) so the lazy
 * eviction read can compare against `Date.now()` without parsing.
 */
const consumedChallengeJtis = new Map();

/**
 * Drop the oldest entries from the consumed-jti LRU until either the Map is
 * within capacity or it is empty. Called only on insert; reads use lazy
 * expiry.
 */
function evictIfOverCapacity() {
  while (consumedChallengeJtis.size >= CONSUMED_JTI_CAPACITY) {
    // Map iteration is in insertion order, so the first key is the LRU.
    const oldestKey = consumedChallengeJtis.keys().next().value;
    if (oldestKey === undefined) break;
    consumedChallengeJtis.delete(oldestKey);
  }
}

/**
 * Returns true when `jti` has been recorded as consumed and the recorded
 * timestamp is still within the TTL window. Lazily evicts the entry when it
 * has expired so the Map self-cleans on access.
 *
 * @param {string} jti
 * @returns {boolean}
 */
function isChallengeJtiConsumed(jti) {
  if (typeof jti !== 'string' || jti.length === 0) return false;
  const consumedAt = consumedChallengeJtis.get(jti);
  if (consumedAt === undefined) return false;
  if (Date.now() - consumedAt > CONSUMED_JTI_TTL_MS) {
    consumedChallengeJtis.delete(jti);
    return false;
  }
  return true;
}

/**
 * Mark `jti` as consumed in the LRU. Evicts the oldest entry on insert when
 * the Map is at capacity. Re-marking a known jti refreshes its recency by
 * deleting + re-setting (so older replays cannot hold off eviction of newer
 * legitimate consumption records).
 *
 * @param {string} jti
 */
function markChallengeJtiConsumed(jti) {
  if (typeof jti !== 'string' || jti.length === 0) return;
  if (consumedChallengeJtis.has(jti)) {
    consumedChallengeJtis.delete(jti);
  }
  evictIfOverCapacity();
  consumedChallengeJtis.set(jti, Date.now());
}

// ----- Challenge token issuance / verification (task 5.5) -------------------

/**
 * Issue a short-lived MFA challenge token for the given user. The token is
 * a JWT signed with `appConfig.jwtMfaChallengeSecret`, carries the
 * `purpose: 'mfa_challenge'` claim so it cannot be confused with an access
 * or refresh token, and includes a fresh 128-bit `jti` so individual
 * challenges are addressable and can be marked consumed in the LRU.
 *
 * Requirement 2.4: the token is valid for exactly 5 minutes
 * (`exp = iat + 300`). `jsonwebtoken` enforces this via `expiresIn`.
 *
 * @param {string|object} userId  Owning user id.
 * @returns {string}              Signed JWT challenge token.
 * @throws {Error} when `userId` is missing — callers should never invoke
 *   this without a verified user, so a thrown error is appropriate.
 */
function issueChallenge(userId) {
  if (!userId) {
    throw new Error('MfaService.issueChallenge: userId is required');
  }

  const payload = {
    userId: String(userId),
    purpose: MFA_CHALLENGE_PURPOSE,
    jti: crypto.randomUUID()
  };

  return jwt.sign(payload, appConfig.jwtMfaChallengeSecret, {
    expiresIn: MFA_CHALLENGE_TTL_SECONDS
  });
}

/**
 * Verify a previously-issued MFA challenge by exchanging it (plus the
 * user-supplied `code`) for a `{ userId, recoveryCodesExhausted }` result.
 *
 * Verification flow (Requirement 2.5 / 2.6):
 *
 *   1. Verify the JWT signature, expiry, and `purpose` claim. Any failure
 *      (missing/empty token, bad signature, expired, wrong purpose) →
 *      `MFA_CHALLENGE_INVALID` (401).
 *
 *   2. Consult the consumed-jti LRU. A challenge that has already been
 *      successfully verified MUST NOT be replayable, so a hit here →
 *      `MFA_CHALLENGE_REPLAY` (401). The HTTP status matches the broader
 *      "challenge invalid" family; the distinct `code` exists so the
 *      controller can audit replays with their own reason.
 *
 *   3. Load the user from the JWT's `userId`. A missing user is treated
 *      as `MFA_CHALLENGE_INVALID` (401) — we do not leak whether the user
 *      exists by surfacing a 404 here. An admin-cleared MFA enrollment
 *      (no encrypted secret triple) is similarly indistinguishable from
 *      a verification failure: surface `MFA_CHALLENGE_FAILED` (401).
 *
 *   4. Decrypt the persisted TOTP secret and call `verifyTotp` first
 *      (Requirement 2.5: TOTP attempt precedes recovery-code iteration).
 *      On success skip to step 6.
 *
 *   5. Iterate `recoveryCodeHashes` and `bcrypt.compare` each against the
 *      supplied `code`. On match, pull the matched hash from the array
 *      via `User.updateOne($pull)` so the same recovery code can never be
 *      reused (Requirement 2.6). If no hash matches, throw
 *      `MFA_CHALLENGE_FAILED`.
 *
 *   6. Mark the challenge `jti` consumed in the LRU. Compute
 *      `recoveryCodesExhausted` as "the post-mutation recovery-code array
 *      is empty" (Requirement 2.6 — exhaustion is reported when consumption
 *      empties the array). Pure TOTP success leaves `recoveryCodeHashes`
 *      untouched and `recoveryCodesExhausted` reflects whatever the array
 *      already was.
 *
 *   7. Return `{ userId, recoveryCodesExhausted }`.
 *
 * Failed-attempts / lockout integration (task 5.8, Requirement 2.7):
 *
 *   - When the supplied code does NOT verify as either a TOTP or a
 *     recovery code, the user's `failedAttempts` is incremented atomically
 *     via `$inc`. If the post-increment value reaches
 *     `MFA_MAX_FAILED_ATTEMPTS` (5), the account is locked: `isLocked` is
 *     set to true and `lockedUntil` is set to `now + MFA_LOCK_DURATION_MS`
 *     (30 minutes), matching the existing login-lockout behaviour in
 *     `auth.controller.js`.
 *   - The challenge `jti` is NOT marked consumed on failure: the same
 *     `challengeToken` remains valid for retry until either its 5-minute
 *     expiry elapses or the lockout itself blocks further verification —
 *     whichever occurs first (Requirement 2.7).
 *   - On success, `failedAttempts` is reset to 0 and `isLocked` /
 *     `lockedUntil` are cleared, mirroring the existing successful-login
 *     reset.
 *
 * @param {object} params
 * @param {string} params.challengeToken  Signed JWT from `issueChallenge`.
 * @param {string} params.code            User-supplied 6-digit TOTP or
 *                                        10-character recovery code.
 * @returns {Promise<{ userId: string, recoveryCodesExhausted: boolean }>}
 * @throws {MfaChallengeInvalidError} 401 — token missing/invalid/replayed.
 * @throws {MfaChallengeFailedError}  401 — neither TOTP nor any recovery
 *                                          code matches.
 */
async function verify({ challengeToken, code } = {}) {
  // ----- 1. JWT verification ----------------------------------------------
  if (typeof challengeToken !== 'string' || challengeToken.length === 0) {
    throw new MfaChallengeInvalidError();
  }

  let decoded;
  try {
    decoded = jwt.verify(challengeToken, appConfig.jwtMfaChallengeSecret);
  } catch (_verifyErr) {
    // Includes JsonWebTokenError, TokenExpiredError, NotBeforeError. All
    // collapse to the same client-facing error code per Requirement 2.5.
    throw new MfaChallengeInvalidError();
  }

  if (
    !decoded ||
    typeof decoded !== 'object' ||
    decoded.purpose !== MFA_CHALLENGE_PURPOSE ||
    typeof decoded.jti !== 'string' ||
    decoded.jti.length === 0 ||
    !decoded.userId
  ) {
    throw new MfaChallengeInvalidError();
  }

  // ----- 2. Replay check --------------------------------------------------
  if (isChallengeJtiConsumed(decoded.jti)) {
    throw new MfaChallengeInvalidError(
      'MFA_CHALLENGE_REPLAY',
      'The MFA challenge has already been used.'
    );
  }

  // ----- 3. Load user ------------------------------------------------------
  // We need the secret triple plus the recovery-code hashes. Selecting them
  // explicitly mirrors the pattern used in `activate` and avoids hauling the
  // password hash around for no reason.
  const user = await User.findById(decoded.userId).select(
    'mfaEnabled mfaSecretCiphertext mfaSecretIv mfaSecretTag recoveryCodeHashes'
  );
  if (!user) {
    // A missing user is surfaced as MFA_CHALLENGE_INVALID rather than 404.
    // The challenge token's signature already proves the userId came from
    // a server-issued challenge, so the only way the user disappears is an
    // admin delete between issuance and verification — the safe response
    // is "this challenge is no longer valid".
    throw new MfaChallengeInvalidError();
  }

  const hasSecret =
    typeof user.mfaSecretCiphertext === 'string' &&
    user.mfaSecretCiphertext.length > 0 &&
    typeof user.mfaSecretIv === 'string' &&
    user.mfaSecretIv.length > 0 &&
    typeof user.mfaSecretTag === 'string' &&
    user.mfaSecretTag.length > 0;

  // ----- 4. TOTP attempt --------------------------------------------------
  let verifiedByTotp = false;
  if (hasSecret && typeof code === 'string' && code.length > 0) {
    let secretBase32;
    try {
      const ciphertextBuffer = Buffer.from(user.mfaSecretCiphertext, 'hex');
      const secretBytes = encryptionService.decrypt(
        ciphertextBuffer,
        user.mfaSecretIv,
        user.mfaSecretTag
      );
      secretBase32 = authenticator.encode(secretBytes);
    } catch (_decryptErr) {
      // A decrypt failure here means the persisted ciphertext was corrupted
      // or the encryption key changed — neither leaks anything useful to
      // the client. Fall through to the recovery-code path so a user with
      // intact recovery codes can still get in.
      secretBase32 = null;
    }
    if (secretBase32 && verifyTotp(secretBase32, code)) {
      verifiedByTotp = true;
    }
  }

  let recoveryCodesAfter = Array.isArray(user.recoveryCodeHashes)
    ? user.recoveryCodeHashes
    : [];

  // Helper: record a verification failure (increment failedAttempts, lock
  // at the 5th failure) and throw `MFA_CHALLENGE_FAILED`. The challenge
  // `jti` is intentionally NOT marked consumed here so the same valid
  // token can still be retried until expiry or lockout (Requirement 2.7).
  async function recordFailureAndThrow() {
    // `$inc` atomically increments the counter without a read-modify-write
    // race against concurrent verify calls. `new: true` returns the
    // post-increment document so we can decide on the lockout transition
    // from a single round-trip.
    let updated;
    try {
      updated = await User.findOneAndUpdate(
        { _id: decoded.userId },
        { $inc: { failedAttempts: 1 } },
        { new: true }
      );
    } catch (_incErr) {
      // A persistence failure here must not mask the verification failure
      // surfaced to the client; surface MFA_CHALLENGE_FAILED so the
      // response shape is identical regardless of the lockout side-effect.
      throw new MfaChallengeFailedError();
    }

    if (
      updated &&
      typeof updated.failedAttempts === 'number' &&
      updated.failedAttempts >= MFA_MAX_FAILED_ATTEMPTS &&
      updated.isLocked !== true
    ) {
      try {
        await User.updateOne(
          { _id: decoded.userId },
          {
            $set: {
              isLocked: true,
              lockedUntil: new Date(Date.now() + MFA_LOCK_DURATION_MS)
            }
          }
        );
      } catch (_lockErr) {
        // Same rationale: a lockout-write failure must not change the
        // client-observable error code.
      }
    }

    throw new MfaChallengeFailedError();
  }

  // ----- 5. Recovery-code attempt -----------------------------------------
  if (!verifiedByTotp) {
    if (typeof code !== 'string' || code.length === 0) {
      // Empty/non-string code cannot match anything — short-circuit through
      // the failure-recording path so empty-code attempts still count
      // against the lockout policy.
      await recordFailureAndThrow();
    }

    let matchedHash = null;
    for (const hash of recoveryCodesAfter) {
      // bcrypt.compare is constant-time per attempt; iterating linearly is
      // unavoidable because we must check against every stored hash. The
      // caps (10 codes per user) keep the worst case inexpensive.
      // eslint-disable-next-line no-await-in-loop
      const ok = await bcrypt.compare(code, hash);
      if (ok) {
        matchedHash = hash;
        break;
      }
    }

    if (matchedHash === null) {
      await recordFailureAndThrow();
    }

    // Persist the consumption: pull the matched hash from the user's array
    // so the same recovery code cannot be reused (Requirement 2.6).
    await User.updateOne(
      { _id: decoded.userId },
      { $pull: { recoveryCodeHashes: matchedHash } }
    );

    recoveryCodesAfter = recoveryCodesAfter.filter(h => h !== matchedHash);
  }

  // ----- 6. Reset failedAttempts / clear lock on success ------------------
  // Mirrors the existing successful-login reset in `auth.controller.js`:
  // a verified MFA challenge is the same trust signal as a verified
  // password, so the lockout counter and lock fields are cleared.
  try {
    await User.updateOne(
      { _id: decoded.userId },
      {
        $set: {
          failedAttempts: 0,
          isLocked: false,
          lockedUntil: null
        }
      }
    );
  } catch (_resetErr) {
    // A reset write failure does not invalidate the verification — the
    // controller will still issue tokens, and the next successful auth
    // event will reset the counter. Swallowing here keeps the verify
    // contract a pure success-or-fail.
  }

  // ----- 7. Mark consumed + return -----------------------------------------
  markChallengeJtiConsumed(decoded.jti);

  return {
    userId: String(decoded.userId),
    recoveryCodesExhausted: recoveryCodesAfter.length === 0
  };
}

// ----- disable (task 5.10) ---------------------------------------------------

/**
 * Disable MFA for the given user, gated by `appConfig.mfaRequiredRoles`
 * (Requirements 2.8, 2.9 / task 5.10).
 *
 * Behaviour summary:
 *
 *   1. Load the user (selecting `role`, `mfaEnabled`, the encrypted-secret
 *      triple, `recoveryCodeHashes`, `failedAttempts`, and `isLocked`).
 *      A missing user → `USER_NOT_FOUND` (404).
 *
 *   2. If `user.mfaEnabled !== true` → `MFA_NOT_ENABLED` (409). There is
 *      nothing to disable; the call is a no-op against a user that has not
 *      completed activation.
 *
 *   3. If `user.role` is in `appConfig.mfaRequiredRoles` → throw
 *      `MFA_ENROLLMENT_REQUIRED` (403) BEFORE any code verification. This
 *      is the gating-totality property: an account whose role mandates
 *      MFA cannot be disabled by the user, and the verdict is independent
 *      of the supplied `code`. NO MFA fields are modified.
 *
 *   4. Decrypt the persisted secret triple and call `verifyTotp` with the
 *      supplied `code`. If TOTP fails, iterate `recoveryCodeHashes` and
 *      `bcrypt.compare` each one. If neither matches → throw
 *      `MFA_CHALLENGE_FAILED` (401). NO MFA fields are modified.
 *
 *   5. On verification success, atomically clear all MFA fields with a
 *      single `findOneAndUpdate` filtered on `mfaEnabled: true` so a
 *      concurrent disable cannot cause a silent no-op. Then call
 *      `sessionService.revokeAllForUser({ userId, reason: 'mfa_reset' })`.
 *      Session revocation is invoked AFTER the User write commits, mirroring
 *      the password-reset flow's tradeoff: a transient SessionService
 *      failure leaves stale refresh tokens (recoverable via
 *      `/auth/logout-all`) rather than a half-rolled-back disable.
 *
 *   6. Return `{ userId }` — the same shape as `verify` and `activate`.
 *
 * Field clearing is the inverse of `enroll`: `mfaEnabled = false`,
 * `mfaPendingActivation = false`, the `(mfaSecretCiphertext, mfaSecretIv,
 * mfaSecretTag)` triple is null'd, and `recoveryCodeHashes` is reset to
 * `[]`. We do NOT touch `failedAttempts` or `isLocked` here because the
 * existing successful-verify reset path (the `verify` flow) is separate;
 * `disable` is its own privileged action and the lockout state on success
 * remains the responsibility of the verify-style flows that surround it.
 *
 * @param {string|object} userId  Owning user id.
 * @param {string}        code    User-supplied 6-digit TOTP or recovery code.
 * @returns {Promise<{ userId: string }>}
 * @throws {UserNotFoundError}            404 — no user exists for `userId`.
 * @throws {MfaNotEnabledError}           409 — user.mfaEnabled !== true.
 * @throws {MfaEnrollmentRequiredError}   403 — user.role ∈ mfaRequiredRoles.
 * @throws {MfaChallengeFailedError}      401 — TOTP and recovery-code mismatch.
 */
async function disable(userId, code) {
  if (!userId) {
    // Mirror the defensive treatment in `enroll` / `activate` — a missing
    // id is "not found" rather than a 500.
    throw new UserNotFoundError();
  }

  const user = await User.findById(userId).select(
    'role mfaEnabled mfaPendingActivation mfaSecretCiphertext mfaSecretIv mfaSecretTag recoveryCodeHashes failedAttempts isLocked'
  );
  if (!user) {
    throw new UserNotFoundError();
  }

  if (user.mfaEnabled !== true) {
    throw new MfaNotEnabledError();
  }

  // Gating check — Requirement 2.8 / 2.9. The check runs BEFORE any code
  // verification so no MFA fields are mutated and the supplied code is
  // never compared against the stored secret. The mfaRequiredRoles list is
  // configured at startup and is read here on every call so a hot-reloaded
  // role list takes effect immediately.
  const requiredRoles = Array.isArray(appConfig.mfaRequiredRoles)
    ? appConfig.mfaRequiredRoles
    : [];
  if (typeof user.role === 'string' && requiredRoles.includes(user.role)) {
    throw new MfaEnrollmentRequiredError();
  }

  // ----- Verification -----------------------------------------------------
  // We re-implement the TOTP-then-recovery-code precedence from `verify`
  // here rather than calling `verify` directly because `verify` is bound
  // to the JWT challenge envelope and consumes the challenge jti. The
  // disable flow has no challenge — the user is already authenticated
  // through the controller, and the supplied `code` is matched against
  // the user's MFA material directly.

  const hasSecret =
    typeof user.mfaSecretCiphertext === 'string' &&
    user.mfaSecretCiphertext.length > 0 &&
    typeof user.mfaSecretIv === 'string' &&
    user.mfaSecretIv.length > 0 &&
    typeof user.mfaSecretTag === 'string' &&
    user.mfaSecretTag.length > 0;

  let verifiedByTotp = false;
  if (hasSecret && typeof code === 'string' && code.length > 0) {
    let secretBase32 = null;
    try {
      const ciphertextBuffer = Buffer.from(user.mfaSecretCiphertext, 'hex');
      const secretBytes = encryptionService.decrypt(
        ciphertextBuffer,
        user.mfaSecretIv,
        user.mfaSecretTag
      );
      secretBase32 = authenticator.encode(secretBytes);
    } catch (_decryptErr) {
      // Decrypt failure means corrupted ciphertext or a rotated key.
      // Fall through to the recovery-code path so a user with intact
      // recovery codes can still disable MFA.
      secretBase32 = null;
    }
    if (secretBase32 && verifyTotp(secretBase32, code)) {
      verifiedByTotp = true;
    }
  }

  if (!verifiedByTotp) {
    if (typeof code !== 'string' || code.length === 0) {
      throw new MfaChallengeFailedError();
    }
    const hashes = Array.isArray(user.recoveryCodeHashes)
      ? user.recoveryCodeHashes
      : [];
    let matched = false;
    for (const hash of hashes) {
      // bcrypt.compare is constant-time per attempt; iterating linearly is
      // unavoidable because we must check against every stored hash. The
      // 10-codes-per-user cap keeps the worst case inexpensive.
      // eslint-disable-next-line no-await-in-loop
      const ok = await bcrypt.compare(code, hash);
      if (ok) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      throw new MfaChallengeFailedError();
    }
  }

  // ----- Atomic field clear -----------------------------------------------
  // The filter `{ _id, mfaEnabled: true }` defends against a TOCTOU race:
  // if a concurrent disable/admin-reset already cleared mfaEnabled between
  // the read above and this write, the update misses and we surface the
  // same `MFA_NOT_ENABLED` outcome the read-side check produced.
  const updated = await User.findOneAndUpdate(
    { _id: userId, mfaEnabled: true },
    {
      $set: {
        mfaEnabled: false,
        mfaPendingActivation: false,
        mfaSecretCiphertext: null,
        mfaSecretIv: null,
        mfaSecretTag: null,
        recoveryCodeHashes: []
      }
    },
    { new: true }
  );
  if (!updated) {
    // Concurrent disable/admin-reset cleared mfaEnabled between the read
    // and this write. The end state matches what the caller asked for, but
    // we surface MFA_NOT_ENABLED so the audit trail and response match
    // observed pre-write state, consistent with the `activate` flow.
    throw new MfaNotEnabledError();
  }

  // ----- Revoke all sessions ---------------------------------------------
  // Revocation runs AFTER the user-document update so a transient
  // SessionService failure cannot leave the disable half-applied. The
  // session revocation list is a separate consistency domain queried on
  // every refresh; in the worst case the user can run /auth/logout-all to
  // clean up. The reason `mfa_reset` matches the SessionRevocation enum
  // and the wording in Requirement 2.8.
  await sessionService.revokeAllForUser({
    userId: String(userId),
    reason: 'mfa_reset'
  });

  return { userId: String(userId) };
}

// ----- adminReset (task 5.12) ------------------------------------------------

/**
 * Administratively reset MFA for the target user, with no code verification
 * (Requirements 2.10, 2.12 / task 5.12).
 *
 * Behaviour summary:
 *
 *   1. If `targetUserId` is missing, throw `USER_NOT_FOUND` (404). Defensive
 *      treatment mirrors the rest of this service: a missing id is "not
 *      found" rather than a 500.
 *
 *   2. Atomically clear all MFA fields on the target via a single
 *      `findOneAndUpdate({ _id: targetUserId }, { $set: ... })`. The same
 *      field set used by `disable` is applied here: `mfaEnabled = false`,
 *      `mfaPendingActivation = false`, the `(mfaSecretCiphertext,
 *      mfaSecretIv, mfaSecretTag)` triple is null'd, and `recoveryCodeHashes`
 *      is reset to `[]`. When the update returns `null` the target user
 *      does not exist — surface `USER_NOT_FOUND` (404). No other
 *      side-effects have occurred at this point so "no state changes when
 *      the target is absent" is preserved.
 *
 *   3. Call `sessionService.revokeAllForUser({ userId: targetUserId,
 *      reason: 'mfa_reset' })` so every refresh-token `jti` belonging to
 *      the target user is revoked persistently. Mirrors the
 *      `mfa_reset` reason value in the SessionRevocation enum and in
 *      Requirement 2.10.
 *
 *   4. Return `{ userId: String(targetUserId) }` — the same shape returned
 *      by `disable` / `verify` / `activate`.
 *
 * Audit responsibility: the corresponding audit entry with
 * `actionType: 'mfa_reset'` (Requirement 2.12) is the controller's
 * responsibility, emitted via `withAudit` when the controller wraps this
 * service call. The service itself does not write to the AuditLog — its
 * sole responsibilities are the field clear and the session revocation.
 *
 * The `adminUserId` parameter is accepted for symmetry with the design's
 * service signature and so callers can audit the actor without re-deriving
 * it; it is not used by the service body itself because the audit entry
 * is emitted at the controller boundary.
 *
 * @param {string|object} targetUserId  Target user whose MFA is being reset.
 * @param {string|object} adminUserId   Acting admin's user id (recorded in
 *                                      the audit entry by the controller).
 * @returns {Promise<{ userId: string }>}
 * @throws {UserNotFoundError} 404 — `targetUserId` is missing or the user
 *                                   does not exist.
 */
async function adminReset(targetUserId, adminUserId) { // eslint-disable-line no-unused-vars
  if (!targetUserId) {
    // Mirror the defensive treatment in `enroll` / `activate` / `disable` —
    // a missing id is "not found" rather than a 500. No state changes.
    throw new UserNotFoundError();
  }

  // Atomic field clear. Unlike `disable`, this update is NOT filtered on
  // `mfaEnabled: true`: the admin-reset flow is destination-state-driven —
  // it leaves the user in the no-MFA state regardless of whether MFA was
  // previously enabled, pending, or already cleared. The single-document
  // update is itself atomic in MongoDB, so the field clear lands as a
  // wholesale replacement.
  const updated = await User.findOneAndUpdate(
    { _id: targetUserId },
    {
      $set: {
        mfaEnabled: false,
        mfaPendingActivation: false,
        mfaSecretCiphertext: null,
        mfaSecretIv: null,
        mfaSecretTag: null,
        recoveryCodeHashes: []
      }
    },
    { new: true }
  );

  if (!updated) {
    // Target user does not exist. Per Requirement 2.10, no state changes
    // and no session revocation in this case — we throw before invoking
    // SessionService.
    throw new UserNotFoundError();
  }

  // Revoke all refresh-token jti for the target user. Runs AFTER the User
  // document update commits (same ordering as `disable`) so a transient
  // SessionService failure cannot leave the admin reset half-applied.
  // Reason `mfa_reset` matches the SessionRevocation enum and Requirement
  // 2.10's wording.
  await sessionService.revokeAllForUser({
    userId: String(targetUserId),
    reason: 'mfa_reset'
  });

  return { userId: String(targetUserId) };
}

module.exports = {
  enroll,
  activate,
  verifyTotp,
  issueChallenge,
  verify,
  disable,
  adminReset,
  // Errors are exported so controllers and tests can branch on `instanceof`
  // without reaching into the prototype chain.
  MfaAlreadyEnrolledError,
  UserNotFoundError,
  MfaCodeInvalidError,
  MfaNotPendingError,
  MfaChallengeInvalidError,
  MfaChallengeFailedError,
  MfaNotEnabledError,
  MfaEnrollmentRequiredError,
  // Constants exposed for tests / configuration validation.
  TOTP_SECRET_BYTES,
  RECOVERY_CODE_LENGTH,
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_BCRYPT_COST,
  ISSUER,
  MFA_CHALLENGE_PURPOSE,
  MFA_CHALLENGE_TTL_SECONDS,
  CONSUMED_JTI_CAPACITY,
  CONSUMED_JTI_TTL_MS,
  // Test-only handle on the consumed-jti LRU so unit tests can assert
  // capacity / TTL behaviour without depending on internal Map identity.
  _getConsumedChallengeJtis: () => consumedChallengeJtis
};
