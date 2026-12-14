/**
 * PasswordRecoveryService
 *
 * Issues, validates, and consumes single-use password reset tokens for the
 * auth-onboarding-completion feature. This module is the trust boundary for
 * the forgot-password / reset-password flow:
 *
 *   - The raw recovery token is generated here, dispatched once via the
 *     EmailTransport, and never persisted in plaintext.
 *   - Only the SHA-256 hash of the raw token is stored on the
 *     RecoveryToken document, so the raw value is recoverable only by the
 *     email recipient (Requirement 1.2 tamper-evidence).
 *   - The "at most one active token per user" invariant (Requirement 1.4)
 *     is enforced both at write time by a partial unique index on the
 *     RecoveryToken model AND defensively here, by marking any prior
 *     unconsumed tokens for the user as consumed before inserting the new
 *     record.
 *
 * The HTTP response shape and latency for `POST /api/auth/forgot-password`
 * MUST be byte-for-byte and timing-indistinguishable across the cases
 * (a) existing active user, (b) DisabledUser, (c) no matching user
 * (Requirement 1.1, "email enumeration resistance"). The response shape is
 * the controller's responsibility; this service guarantees the latency
 * floor by padding with `Math.max(0, floor - elapsed)` before returning.
 *
 * Public surface implemented in this task:
 *
 *   async function requestRecovery({ email, requestStartedAt })
 *     -> { delivered: boolean }
 *
 *   async function redeem({ rawToken, newPassword })
 *     -> { userId: string }   // throws RecoveryError on validation failure
 *
 *   async function invalidateAllForUser(userId)
 *     -> void                 // used by force-password-reset orchestration
 *
 * Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 4.9
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

const User = require('../models/User');
const RecoveryToken = require('../models/RecoveryToken');
const appConfig = require('../config/app.config');
const { getEmailTransport } = require('./email/emailTransport.factory');
const sessionService = require('./session.service');

/**
 * Default minimum response latency floor in milliseconds for the
 * forgot-password flow (Requirement 1.1 / design: 1500 ms). Overridable via
 * the `RESPONSE_FLOOR_MS` environment variable so tests and ops can shorten
 * it without changing code.
 */
const RESPONSE_FLOOR_MS_DEFAULT = 1500;

/**
 * Resolve the effective response-floor latency, in milliseconds. Falls back
 * to the design default when `RESPONSE_FLOOR_MS` is unset, blank, or
 * non-numeric. Negative values are clamped to zero so a misconfiguration
 * cannot make the floor negative (which would shorten timing and leak hit/
 * miss information).
 *
 * @returns {number} non-negative integer milliseconds
 */
function resolveResponseFloorMs() {
  const raw = process.env.RESPONSE_FLOOR_MS;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return RESPONSE_FLOOR_MS_DEFAULT;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    return RESPONSE_FLOOR_MS_DEFAULT;
  }
  return Math.max(0, parsed);
}

/**
 * Resolve the public base URL the recovery email link should target. The
 * email body must include the raw token in a redeemable URL pointing at the
 * frontend; we prefer the explicit `FRONTEND_BASE_URL` and fall back to the
 * existing CORS origin (which is itself defaulted to `http://localhost:4200`
 * by `app.config.js`).
 *
 * @returns {string} base URL with no trailing slash
 */
function resolveFrontendBaseUrl() {
  const fromEnv = process.env.FRONTEND_BASE_URL;
  const candidate =
    typeof fromEnv === 'string' && fromEnv.trim().length > 0
      ? fromEnv.trim()
      : appConfig.corsOrigin || 'http://localhost:4200';
  return candidate.replace(/\/+$/, '');
}

/**
 * Sleep for at least `ms` milliseconds. Negative or non-finite inputs
 * resolve immediately so callers can pass `floor - elapsed` without
 * pre-clamping.
 *
 * @param {number} ms
 * @returns {Promise<void>}
 */
function delay(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Compute the SHA-256 hex digest of a UTF-8 string. The persisted form of a
 * recovery token (Requirement 1.2 tamper-evidence: raw token is never
 * stored in plaintext).
 *
 * @param {string} input
 * @returns {string} 64-char lowercase hex
 */
function sha256Hex(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * Build the human-readable email body for a password-reset dispatch. The
 * raw token is conveyed via a clickable reset link the recipient can use to
 * redeem the token through `POST /api/auth/reset-password` within the
 * 15-minute validity window (Requirement 1.2).
 *
 * @param {string} rawToken hex-encoded 256-bit recovery token
 * @returns {string} plain-text email body
 */
function buildResetEmailBody(rawToken) {
  const link = `${resolveFrontendBaseUrl()}/auth/reset-password?token=${rawToken}`;
  return [
    'A password reset has been requested for your EvidenceVault account.',
    '',
    'Use the link below to set a new password. This link expires in 15 minutes',
    'and can be used only once.',
    '',
    link,
    '',
    'If you did not request this, you can safely ignore this email — your',
    'current password will continue to work.'
  ].join('\n');
}

/**
 * Mark every unconsumed RecoveryToken for the supplied user as consumed.
 * Used both as the "invalidate prior on issue" pre-write step for
 * existing-active users (Requirement 1.4) and as the cleanup step for
 * DisabledUsers (Requirement 1.3).
 *
 * @param {string|object} userId Mongo ObjectId (or any value Mongoose can cast)
 * @returns {Promise<void>}
 */
async function invalidatePriorUnconsumedTokens(userId) {
  await RecoveryToken.updateMany(
    { userId, consumedAt: null },
    { $set: { consumedAt: new Date() } }
  );
}

/**
 * Mark every unconsumed RecoveryToken for the supplied user as consumed.
 *
 * This is the public entry point used by the admin "force password reset"
 * orchestration (Requirement 4.9 / task 9.10): when an AdminUser forces a
 * password reset on a target, every prior outstanding recovery token MUST
 * be invalidated before a fresh one is issued, so a stale token sitting in
 * a stolen mailbox cannot be used after the admin action.
 *
 * Semantically identical to `invalidatePriorUnconsumedTokens`, exposed
 * under a name that matches the orchestration vocabulary in the design
 * (`PasswordRecoveryService.invalidateAllForUser`). Kept as a thin wrapper
 * so the two call sites read in their own domain language and so future
 * differentiation (e.g. emitting an audit hint specific to the admin path)
 * has a single place to evolve.
 *
 * @param {string|object} userId Mongo ObjectId (or any value Mongoose can cast)
 * @returns {Promise<void>}
 */
async function invalidateAllForUser(userId) {
  await invalidatePriorUnconsumedTokens(userId);
}

/**
 * Issue a fresh recovery token for `user`, persist its SHA-256 hash, and
 * dispatch the raw token to the user via the configured EmailTransport.
 * Caller MUST have already validated that `user` is a non-disabled,
 * existing-match user.
 *
 * Failure modes:
 *   - Persistence failure throws — the originating caller treats it as an
 *     internal error. The latency floor still applies because
 *     `requestRecovery` catches at the outer scope.
 *   - Transport failure throws — Requirement 1.13 mandates the token
 *     remains persisted so the user can still redeem it via a manually
 *     surfaced channel; the audit-trail entry recording the dispatch
 *     failure is emitted by the controller wrapping this service.
 *
 * @param {object} user Mongoose User document
 * @returns {Promise<void>}
 */
async function issueAndDispatchToken(user) {
  // Requirement 1.4: invalidate prior unconsumed tokens before persisting
  // the new record. The partial unique index on RecoveryToken would refuse
  // a second active record, so this step is both a correctness and a
  // defensive measure.
  await invalidatePriorUnconsumedTokens(user._id);

  // 256-bit (32-byte) cryptographically random raw token, hex-encoded so
  // it can travel safely in URL query strings.
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);

  const ttlSeconds =
    Number.isFinite(appConfig.passwordResetTokenTtlSeconds) &&
    appConfig.passwordResetTokenTtlSeconds > 0
      ? appConfig.passwordResetTokenTtlSeconds
      : 900;
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

  await RecoveryToken.create({
    userId: user._id,
    tokenHash,
    expiresAt,
    consumedAt: null
  });

  const transport = getEmailTransport();
  await transport.send({
    to: user.email,
    subject: 'EvidenceVault password reset',
    body: buildResetEmailBody(rawToken)
  });
}

/**
 * Look up the user matching `email` (case-insensitive, trimmed). Returns
 * `null` when the email is missing, malformed, or matches no user. Wrapped
 * in a single try/catch so transient datastore errors do not leak as
 * exceptions through the constant-latency boundary.
 *
 * @param {string} email
 * @returns {Promise<object|null>}
 */
async function findUserByEmail(email) {
  if (typeof email !== 'string') return null;
  const normalised = email.toLowerCase().trim();
  if (normalised.length === 0) return null;
  try {
    return await User.findOne({ email: normalised });
  } catch (_lookupError) {
    return null;
  }
}

/**
 * Request a password recovery for the supplied email. Branching is
 * deliberately uniform across the three cases so the response timing,
 * shape, and side-channel observability are indistinguishable to an
 * attacker:
 *
 *   1. Existing active user → invalidate priors, issue + persist new
 *      token, dispatch email. Returns `{ delivered: true }` on success.
 *   2. DisabledUser → invalidate priors, no new token, no email
 *      (Requirement 1.3). Returns `{ delivered: false }`.
 *   3. No matching user → no persistence, no email (Requirement 1.1).
 *      Returns `{ delivered: false }`.
 *
 * Regardless of branch, the function pads its execution time to at least
 * the configured `RESPONSE_FLOOR_MS` floor (default 1500 ms) so the
 * three cases are timing-indistinguishable (Requirement 1.1, "email
 * enumeration resistance").
 *
 * The returned `{ delivered }` is intended for the controller's audit-
 * trail entry; the controller MUST still emit a constant HTTP response
 * shape regardless of `delivered`.
 *
 * @param {object} params
 * @param {string} params.email Submitted email address.
 * @param {number} [params.requestStartedAt] Wall-clock millisecond
 *   timestamp at which the controller received the request. When omitted
 *   the function uses its own entry timestamp; passing the controller's
 *   value gives a tighter floor.
 * @returns {Promise<{ delivered: boolean }>}
 */
async function requestRecovery({ email, requestStartedAt } = {}) {
  const startedAt =
    Number.isFinite(requestStartedAt) ? requestStartedAt : Date.now();
  const floorMs = resolveResponseFloorMs();

  let delivered = false;

  try {
    const user = await findUserByEmail(email);

    if (user && !user.isDisabled) {
      // Branch (1): existing active user — issue + persist + dispatch.
      try {
        await issueAndDispatchToken(user);
        delivered = true;
      } catch (_dispatchError) {
        // Token may have been persisted but the email transport failed.
        // Per Requirement 1.13 the persisted token is intentionally kept;
        // the controller layer records the failure outcome in the audit
        // chain. The constant-shape HTTP response is unchanged.
        delivered = false;
      }
    } else if (user && user.isDisabled) {
      // Branch (2): DisabledUser — no new token, no email, but still
      // invalidate any prior unconsumed token (Requirement 1.3).
      try {
        await invalidatePriorUnconsumedTokens(user._id);
      } catch (_cleanupError) {
        /* swallowed: this branch is observably a no-op to the caller */
      }
      delivered = false;
    } else {
      // Branch (3): no matching user — strictly skip persistence and email.
      delivered = false;
    }
  } catch (_unexpectedError) {
    // Defensive: any error escaping the per-branch handlers must not
    // shorten the latency floor. Treat as no-delivery.
    delivered = false;
  }

  // Latency-pad to >= floor so the three branches are
  // timing-indistinguishable (Requirement 1.1).
  const elapsed = Date.now() - startedAt;
  await delay(floorMs - elapsed);

  return { delivered };
}

/**
 * Structured error type emitted by `redeem` for the two failure outcomes
 * defined in Requirements 1.7 and 1.8. The global `errorHandler.middleware`
 * looks at `statusCode` and `code` (and optional `details`) to produce the
 * canonical envelope:
 *
 *   { error, code, details, timestamp, requestId }
 *
 * Two emitted codes:
 *   - `RESET_TOKEN_INVALID` — token missing/consumed/expired/not-found (1.7).
 *   - `VALIDATION_ERROR`   — newPassword length out of [8, 128]      (1.8).
 *
 * Throwing a typed error (rather than returning a discriminated union)
 * matches the controller's existing pattern: a single `await` whose rejection
 * is forwarded to the error handler with the right HTTP status.
 */
class RecoveryError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'RecoveryError';
    this.statusCode = 400;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/**
 * Validate the `newPassword` against the 8 ≤ length ≤ 128 bound from
 * Requirement 1.8. The bound is on character length, not byte length —
 * passwords are persisted as bcrypt hashes regardless. Returns silently on
 * success and throws a `RecoveryError(VALIDATION_ERROR)` otherwise.
 *
 * @param {string} newPassword
 */
function assertPasswordLength(newPassword) {
  if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
    throw new RecoveryError(
      'VALIDATION_ERROR',
      'New password must be between 8 and 128 characters',
      { field: 'newPassword' }
    );
  }
}

/**
 * Validate `rawToken` is a non-empty string. Empty / non-string inputs map
 * to `RESET_TOKEN_INVALID` (Requirement 1.7) — they cannot match any
 * persisted hash and should fail the same way an unknown token does, so the
 * tamper-evidence boundary is uniform.
 *
 * @param {string} rawToken
 */
function assertRawTokenShape(rawToken) {
  if (typeof rawToken !== 'string' || rawToken.length === 0) {
    throw new RecoveryError(
      'RESET_TOKEN_INVALID',
      'Reset token is invalid'
    );
  }
}

/**
 * Look up the unconsumed RecoveryToken record matching the SHA-256 hash of
 * `rawToken`. Returns `null` when no record matches, when the matched record
 * is consumed, or when the matched record has expired — all three failure
 * modes collapse to the same `RESET_TOKEN_INVALID` outcome (Requirement
 * 1.7) so an attacker cannot distinguish them via the response.
 *
 * Optionally accepts a Mongo session so the read participates in the
 * transaction opened by `redeem`.
 *
 * @param {string} rawToken
 * @param {object} [opts]
 * @param {object} [opts.session] Mongoose session.
 * @returns {Promise<object|null>}
 */
async function findValidTokenRecord(rawToken, opts = {}) {
  const tokenHash = sha256Hex(rawToken);
  const query = RecoveryToken.findOne({ tokenHash });
  if (opts.session) query.session(opts.session);
  const record = await query;
  if (!record) return null;
  if (record.consumedAt != null) return null;
  if (!(record.expiresAt instanceof Date) || record.expiresAt.getTime() <= Date.now()) {
    return null;
  }
  return record;
}

/**
 * Apply the password-reset effects atomically:
 *
 *   1. bcrypt-hash `newPassword` (cost 12) and update `User.passwordHash`.
 *   2. Reset `User.failedAttempts` to 0; clear `User.isLocked` and
 *      `User.lockedUntil`.
 *   3. Mark the `RecoveryToken` record as consumed (`consumedAt = now`).
 *
 * The three writes participate in the supplied Mongoose `session` so they
 * commit or roll back together. Session-revocation is performed by the
 * caller AFTER the transaction commits (see `redeem`) so a transient
 * SessionService error cannot mask a successful password update — the
 * password update is the user-observable state change Requirement 1.6
 * requires to be all-or-nothing with respect to token consumption.
 *
 * @param {object} params
 * @param {object} params.tokenRecord The validated RecoveryToken document.
 * @param {string} params.newPassword Validated new password (8–128 chars).
 * @param {object} [params.session]   Mongoose session.
 * @returns {Promise<{ userId: string }>}
 */
async function applyResetEffects({ tokenRecord, newPassword, session }) {
  const passwordHash = await bcrypt.hash(newPassword, 12);

  // Update the User document. We use updateOne with the explicit fields the
  // requirement enumerates so concurrent writes to unrelated User fields do
  // not get clobbered.
  const userUpdateResult = await User.updateOne(
    { _id: tokenRecord.userId },
    {
      $set: {
        passwordHash,
        failedAttempts: 0,
        isLocked: false,
        lockedUntil: null,
        updatedAt: new Date()
      }
    },
    session ? { session } : undefined
  );

  if (!userUpdateResult || userUpdateResult.matchedCount === 0) {
    // The token referenced a user that no longer exists. Surface the same
    // RESET_TOKEN_INVALID outcome so we don't leak account state.
    throw new RecoveryError(
      'RESET_TOKEN_INVALID',
      'Reset token is invalid'
    );
  }

  // Mark the token consumed. We persist via save() so the partial-unique
  // index (consumedAt: null) immediately stops considering this record an
  // active token, and a second redemption with the same raw token will
  // correctly fail the consumed-check in `findValidTokenRecord`.
  tokenRecord.consumedAt = new Date();
  if (session) {
    await tokenRecord.save({ session });
  } else {
    await tokenRecord.save();
  }

  return { userId: String(tokenRecord.userId) };
}

/**
 * Redeem a recovery token: validate token + new password, apply password
 * update + token consumption + lockout reset atomically, then revoke every
 * refresh token for the affected user.
 *
 * Effect ordering (Requirement 1.6 atomicity):
 *
 *   - Token + password validation occur before any persistence change.
 *   - The password update, token consumption, and lockout reset run inside
 *     a Mongo transaction so partial completion is not observable.
 *   - SessionService.revokeAllForUser is called AFTER the transaction
 *     commits. The session-revocation list is a separate consistency domain
 *     (and is also queried separately on every refresh) so applying it
 *     post-commit keeps the password-reset transition observable as a
 *     single step from the client's perspective; the worst-case failure
 *     mode (transaction succeeds, revocation fails) leaves stale refresh
 *     tokens that the user can clean up via /auth/logout-all, rather than
 *     leaving a half-rolled-back password change.
 *
 * Failure outcomes (mapped to HTTP via the global error handler):
 *
 *   - Missing / non-string token            → 400 RESET_TOKEN_INVALID (1.7)
 *   - Token not matching any persisted hash → 400 RESET_TOKEN_INVALID (1.7)
 *   - Token already consumed                → 400 RESET_TOKEN_INVALID (1.7)
 *   - Token past `expiresAt`                → 400 RESET_TOKEN_INVALID (1.7)
 *   - newPassword length outside [8, 128]   → 400 VALIDATION_ERROR     (1.8)
 *
 * Note: the password-length check runs BEFORE the token lookup so an
 * attacker cannot use response timing on length errors to fingerprint
 * persisted tokens.
 *
 * @param {object} params
 * @param {string} params.rawToken     Raw recovery token from the URL.
 * @param {string} params.newPassword  Plaintext new password.
 * @returns {Promise<{ userId: string }>}
 */
async function redeem({ rawToken, newPassword } = {}) {
  // Validate inputs first. Length validation runs before any database
  // touch so VALIDATION_ERROR cannot be used as a timing oracle for
  // recovery-token existence.
  assertPasswordLength(newPassword);
  assertRawTokenShape(rawToken);

  // First, look up the token outside any transaction so the cheap
  // RESET_TOKEN_INVALID failure path doesn't pay the cost of opening a
  // Mongo session. The lookup is repeated inside the transaction below so
  // a TOCTOU race cannot let two concurrent redemptions both win.
  const preflightRecord = await findValidTokenRecord(rawToken);
  if (!preflightRecord) {
    throw new RecoveryError('RESET_TOKEN_INVALID', 'Reset token is invalid');
  }

  let session;
  let result;
  let useTransaction = true;

  try {
    session = await mongoose.startSession();
  } catch (_sessionErr) {
    // Standalone Mongo (no replica set) cannot open sessions. Fall back to
    // the non-transactional path below; the partial-unique index on
    // RecoveryToken still serialises concurrent redemptions through the
    // consumed-marker write.
    session = null;
    useTransaction = false;
  }

  try {
    if (useTransaction && session) {
      try {
        await session.withTransaction(async () => {
          // Re-read inside the transaction to defeat TOCTOU: a parallel
          // redemption may have consumed the token between the preflight
          // lookup and now.
          const record = await findValidTokenRecord(rawToken, { session });
          if (!record) {
            throw new RecoveryError(
              'RESET_TOKEN_INVALID',
              'Reset token is invalid'
            );
          }
          result = await applyResetEffects({
            tokenRecord: record,
            newPassword,
            session
          });
        });
      } catch (txErr) {
        // Recognise the standalone-Mongo "transactions not supported" error
        // class and retry without a transaction. Other errors propagate.
        const msg = String(txErr && txErr.message);
        const unsupported =
          /Transaction numbers are only allowed on a replica set/i.test(msg) ||
          /Transactions are not supported/i.test(msg) ||
          (txErr && (txErr.codeName === 'IllegalOperation' ||
                     txErr.codeName === 'NoSuchTransaction'));
        if (unsupported) {
          useTransaction = false;
        } else {
          throw txErr;
        }
      }
    }

    if (!useTransaction) {
      // Non-transactional fallback. The partial-unique index on
      // RecoveryToken (consumedAt: null) plus the consumed-marker write
      // serialise concurrent redemptions: only the first writer can flip
      // `consumedAt` from null to a date.
      const record = await findValidTokenRecord(rawToken);
      if (!record) {
        throw new RecoveryError(
          'RESET_TOKEN_INVALID',
          'Reset token is invalid'
        );
      }
      result = await applyResetEffects({
        tokenRecord: record,
        newPassword
      });
    }
  } finally {
    if (session) {
      try {
        await session.endSession();
      } catch (_swallow) {
        /* nothing useful we can do here */
      }
    }
  }

  // Post-commit: revoke every refresh token for the affected user with
  // reason 'password_reset' (Requirement 1.6). A failure here does not
  // roll back the password update — see ordering rationale in the doc
  // comment above. We still let the error propagate so the caller (and
  // the audit wrapper) can record the partial failure if desired.
  await sessionService.revokeAllForUser({
    userId: result.userId,
    reason: 'password_reset'
  });

  return result;
}

module.exports = {
  requestRecovery,
  redeem,
  // Public orchestration entry point used by the admin force-password-reset
  // path (Requirement 4.9). Marks every unconsumed recovery token for the
  // supplied user as consumed.
  invalidateAllForUser,
  // Exposed for unit tests and for orchestration tasks (3.6 / 9.10) that
  // need to share token-invalidation semantics.
  invalidatePriorUnconsumedTokens,
  // Exposed for tests that want to verify the constant-floor mechanism
  // without resorting to environment-variable surgery.
  RESPONSE_FLOOR_MS_DEFAULT,
  // Exported so callers / tests can perform `instanceof` checks on the
  // structured error.
  RecoveryError
};
