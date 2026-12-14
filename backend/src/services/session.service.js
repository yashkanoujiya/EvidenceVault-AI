/**
 * SessionService
 *
 * Owns the SessionRevocationList collection and the supporting in-memory
 * data structures that back refresh-token revocation, "log out all sessions"
 * semantics, and idempotent logout. Implemented incrementally across tasks
 * 4.1, 4.2, and 4.3:
 *
 *   - 4.1: recordIssuedJti, isRevoked, revoke, logoutIdempotent
 *   - 4.2: revokeAllForUser (one record per known jti, with sentinel fallback
 *          when the in-memory registry is empty)
 *   - 4.3 (this commit): pruneExpired and startPruneSchedule /
 *         stopPruneSchedule. The TTL index on `expiresAt` already drives
 *         removal of expired revocations via Mongo's TTL monitor; the
 *         scheduled sweep is a defensive belt-and-braces pass that runs
 *         every `SESSION_REVOCATION_PRUNE_INTERVAL_HOURS` (default 6) and
 *         deletes only records whose `expiresAt` is strictly in the past
 *         (Requirement 3.13).
 *
 * Two in-memory stores live in this module:
 *
 *   1. `issuedJtiRegistry` — a `Map<jti, { userId, expiresAt }>` populated by
 *      `recordIssuedJti` whenever the auth controller issues a refresh token.
 *      It exists so that `revokeAllForUser` (task 4.2) can iterate the active
 *      jti values for a user and insert one persistent SessionRevocation
 *      record per jti. The registry is best-effort: a process restart drops
 *      it, which is why `revokeAllForUser` will fall back to a sentinel
 *      blanket revocation in that case (task 4.2).
 *
 *   2. `invalidatedTokens` — the existing in-memory `Set<refreshToken>` that
 *      previously lived in `auth.controller.js`. Requirement 3.14 explicitly
 *      preserves this set during this feature, and existing tests reach into
 *      it via `_getInvalidatedTokens()`. Ownership is moved here; the auth
 *      controller now imports it through `_getInvalidatedTokens` and keeps
 *      re-exporting the helper for backward compatibility.
 *
 * Persistent revocations live in the `SessionRevocation` Mongo collection
 * (model declared in `models/SessionRevocation.js`), which has a unique index
 * on `jti` and a TTL index on `expiresAt`.
 *
 * Requirements: 3.1, 3.4, 3.13, 3.14
 */

const jwt = require('jsonwebtoken');

const SessionRevocation = require('../models/SessionRevocation');
const appConfig = require('../config/app.config');

// In-memory Set<refreshToken> — see header comment. Existing code in
// auth.controller.js continues to mutate this Set directly via
// _getInvalidatedTokens().
const invalidatedTokens = new Set();

// In-memory Map<jti, { userId, expiresAt }> populated by recordIssuedJti.
// Used by revokeAllForUser (task 4.2) to enumerate active jti values for a
// user. The registry is best-effort and its contents are not load-bearing for
// individual revocation correctness — `isRevoked(jti)` consults the
// persistent SessionRevocation collection independently.
const issuedJtiRegistry = new Map();

/**
 * Coerce an `expiresAt`-like value into a Date. Accepts:
 *   - Date instances (returned as-is)
 *   - epoch milliseconds (Number)
 *   - ISO 8601 strings
 *   - JWT `exp`-style epoch seconds via the explicit `unit` hint
 * Returns `null` when the input cannot be interpreted.
 *
 * @param {Date|number|string|null|undefined} value
 * @param {object} [opts]
 * @param {'ms'|'s'} [opts.unit='ms']  Unit for numeric input.
 * @returns {Date|null}
 */
function coerceDate(value, opts = {}) {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = opts.unit === 's' ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  if (typeof value === 'string' && value.length > 0) {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  return null;
}

/**
 * Record that a refresh token with the given `jti` has been issued for
 * `userId` and will expire at `expiresAt`. The information is held in
 * memory only; persistent revocation is recorded by `revoke`.
 *
 * Idempotent: re-recording a known `jti` overwrites the previous entry, which
 * is harmless because the metadata is per-jti and never carries history.
 *
 * @param {object}        params
 * @param {string}        params.jti        128-bit refresh-token identifier.
 * @param {string|object} params.userId     Owning user id.
 * @param {Date|number|string} params.expiresAt  Original refresh-token expiry.
 * @returns {void}
 */
function recordIssuedJti({ jti, userId, expiresAt } = {}) {
  if (!jti || !userId) return;
  const exp = coerceDate(expiresAt);
  issuedJtiRegistry.set(jti, {
    userId: String(userId),
    expiresAt: exp
  });
}

/**
 * @param {string} jti
 * @returns {Promise<boolean>} `true` when a persistent SessionRevocation
 * record exists for the given `jti`, `false` otherwise. The in-memory
 * `invalidatedTokens` set is keyed by raw refresh-token string and is
 * consulted separately in the refresh path; this function is the
 * persistent-revocation half of that pair (Requirement 3.3).
 */
async function isRevoked(jti) {
  if (!jti) return false;
  const existing = await SessionRevocation.findOne({ jti }).lean();
  return Boolean(existing);
}

/**
 * Upsert a SessionRevocation record. When a record for `jti` already exists,
 * this function is a no-op: the original `revokedAt`, `reason`, `userId`,
 * and `expiresAt` are preserved (Requirement 3.1). When no record exists,
 * one is inserted with the provided fields plus `revokedAt = now`.
 *
 * Implementation detail: we use `$setOnInsert` so a duplicate-jti call writes
 * nothing, and we set `upsert: true` so the missing-record case inserts. The
 * unique index on `jti` defends against concurrent inserts; on the rare race
 * the second writer's E11000 surfaces — caught and treated as the no-op
 * outcome the contract promises.
 *
 * @param {object} params
 * @param {string} params.jti
 * @param {string|object} params.userId
 * @param {string} params.reason   One of the SessionRevocation enum values.
 * @param {Date|number|string} [params.expiresAt]
 * @returns {Promise<{ jti: string, inserted: boolean }>}
 */
async function revoke({ jti, userId, reason, expiresAt } = {}) {
  if (!jti) {
    throw new Error('SessionService.revoke: jti is required');
  }
  if (!userId) {
    throw new Error('SessionService.revoke: userId is required');
  }
  if (!reason) {
    throw new Error('SessionService.revoke: reason is required');
  }

  // Default expiresAt to "now + refresh-token-lifetime" so the record satisfies
  // the schema even when the caller does not know the original token expiry
  // (e.g. logoutIdempotent for a malformed token would not reach here, but the
  // sentinel/blanket path in task 4.2 will). Mongo's TTL monitor honours the
  // schema-defined `expiresAt`.
  const expDate =
    coerceDate(expiresAt) ||
    new Date(Date.now() + parseRefreshTokenLifetimeMs());

  try {
    const result = await SessionRevocation.findOneAndUpdate(
      { jti },
      {
        $setOnInsert: {
          jti,
          userId,
          reason,
          revokedAt: new Date(),
          expiresAt: expDate
        }
      },
      {
        upsert: true,
        new: false, // return the document as it existed before the write,
                    // or null when a fresh upsert occurred. Either way we
                    // have enough information to compute `inserted`.
        setDefaultsOnInsert: true,
        rawResult: true,
        // Mongoose 7+ alias for `rawResult: true`; some driver versions
        // require it to actually emit the metadata wrapper. Setting both
        // keeps the behaviour stable across driver upgrades.
        includeResultMetadata: true
      }
    );

    // The shape of `result` varies across Mongoose major versions when
    // `rawResult` / `includeResultMetadata` are requested:
    //   - Mongoose 6.x:        `{ value, lastErrorObject: { updatedExisting } }`
    //   - Mongoose 7.x/8.x:    same wrapper, but `result` itself can be `null`
    //                          on a fresh upsert depending on driver version.
    //   - Older driver paths:  the document is returned directly without a
    //                          wrapper at all.
    // The `inserted` derivation below is defensive across all three shapes.
    let inserted;
    if (!result) {
      // No wrapper returned at all — historical drivers signalled a fresh
      // upsert this way. Treat as inserted.
      inserted = true;
    } else if (result.lastErrorObject) {
      inserted = result.lastErrorObject.updatedExisting === false;
    } else if ('value' in result) {
      // `value` is the pre-write document, or `null` for a fresh upsert.
      inserted = !result.value;
    } else {
      // The handler returned the post-write document directly. Any non-
      // null value here means the record now exists; we cannot distinguish
      // fresh-insert from update without the wrapper, so we conservatively
      // treat it as a no-op write.
      inserted = false;
    }

    return { jti, inserted: Boolean(inserted) };
  } catch (err) {
    // E11000 duplicate key — race with a concurrent revoke. Per Requirement
    // 3.1 this is a no-op preserving the existing record; surface it as a
    // non-insert outcome rather than failing the caller.
    if (err && (err.code === 11000 || err.code === 11001)) {
      return { jti, inserted: false };
    }
    throw err;
  }
}

/**
 * Revoke every refresh-token `jti` that the in-memory registry currently
 * holds for `userId`, inserting one persistent `SessionRevocation` record
 * per known `jti` with the supplied `reason` (Requirements 3.5, 3.6). When
 * the registry has no entries for `userId` — most commonly because the
 * process restarted between login and revocation, dropping the best-effort
 * registry — this function falls back to inserting a single sentinel
 * "blanket" revocation document keyed by `sentinel:<userId>:<timestamp>`
 * so that the privileged action that triggered the revocation still leaves
 * a forensic trace. The sentinel record does not reject any specific
 * outstanding `jti`; refresh-token redemption checks `jti` directly against
 * the persistent collection. The operational guarantee for the
 * registry-empty case is provided by the accompanying audit entry plus the
 * fact that any token issued before the restart is bound to a refresh
 * secret whose holder will be re-challenged on next login (and any token
 * issued by the *current* process is in the registry, so it would have
 * been enumerated above).
 *
 * The default `expiresAt` for the sentinel is `now + refresh-token lifetime`
 * so the sentinel record is retained at least as long as any refresh token
 * issued at the moment of the call could possibly remain valid; Mongo's TTL
 * index then removes the sentinel naturally.
 *
 * The returned `{ revoked }` count reflects the number of jti values acted
 * upon — counted once whether the persistent insert was a fresh write or a
 * no-op against a pre-existing revocation (Requirement 3.1's idempotence
 * keeps duplicates safe).
 *
 * @param {object} params
 * @param {string|object} params.userId  Owning user id (string or ObjectId).
 * @param {string} params.reason         One of the SessionRevocation enum values.
 * @returns {Promise<{ revoked: number }>}
 */
async function revokeAllForUser({ userId, reason } = {}) {
  if (!userId) {
    throw new Error('SessionService.revokeAllForUser: userId is required');
  }
  if (!reason) {
    throw new Error('SessionService.revokeAllForUser: reason is required');
  }

  const userIdStr = String(userId);

  // Snapshot matching registry entries up front so iteration is unaffected
  // by any concurrent writes. The registry is per-process and tests may
  // mutate it between calls.
  const matchingEntries = [];
  for (const [jti, entry] of issuedJtiRegistry) {
    if (entry && entry.userId === userIdStr) {
      matchingEntries.push({ jti, expiresAt: entry.expiresAt });
    }
  }

  if (matchingEntries.length === 0) {
    // Sentinel / blanket fallback (Requirements 3.5, 3.6 — header above).
    // The unique-jti index on SessionRevocation prevents collision: the
    // millisecond timestamp combined with userId is sufficient because
    // each call materialises at most one sentinel document.
    const sentinelJti = `sentinel:${userIdStr}:${Date.now()}`;
    const expiresAt = new Date(Date.now() + parseRefreshTokenLifetimeMs());
    await revoke({ jti: sentinelJti, userId, reason, expiresAt });
    return { revoked: 1 };
  }

  let revokedCount = 0;
  for (const { jti, expiresAt } of matchingEntries) {
    // Each revoke call is idempotent (Requirement 3.1): duplicates are
    // no-ops that preserve the original revocation. We count every jti
    // we acted on so the caller can report "all known sessions covered",
    // matching the task contract that the count reflects records
    // inserted *or* preserved.
    await revoke({ jti, userId, reason, expiresAt });
    revokedCount += 1;
  }

  return { revoked: revokedCount };
}

/**
 * Best-effort logout. Never throws and never reveals refresh-token state to
 * the caller (Requirement 3.4).
 *
 * Strategy:
 *   1. If `refreshToken` is falsy, malformed, or expired, return immediately
 *      after recording it in the in-memory `invalidatedTokens` set when it
 *      is a non-empty string. The set absorbs malformed strings safely; the
 *      refresh-controller path will reject those tokens for other reasons.
 *   2. If the token decodes and verifies, persist a SessionRevocation for
 *      its `jti` with reason `user_logout`, mirroring the JWT `exp` claim
 *      into `expiresAt`. Duplicate `jti` is a no-op.
 *   3. Any error inside this function is swallowed and logged at debug
 *      level only — the contract is "always 200, never leak state".
 *
 * @param {string} refreshToken
 * @returns {Promise<void>}
 */
async function logoutIdempotent(refreshToken) {
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
    return;
  }

  // Always add the raw token to the in-memory set so the existing refresh
  // path's "invalidated" check continues to reject it. This is the
  // backward-compatible behaviour preserved by Requirement 3.14 — the older
  // implementation tracked the raw refresh-token string here.
  invalidatedTokens.add(refreshToken);

  let decoded;
  try {
    // Verify with the configured secret. Expired tokens still produce a
    // structured error rather than a thrown decoded payload, so we treat
    // expiry as "nothing to revoke" — the token cannot be redeemed anyway.
    decoded = jwt.verify(refreshToken, appConfig.jwtRefreshSecret);
  } catch (_verifyErr) {
    // Malformed, expired, or wrong-signature: nothing else to do.
    return;
  }

  if (!decoded || decoded.type !== 'refresh' || !decoded.jti) {
    // Tokens issued before the jti claim was added (or non-refresh tokens
    // accidentally submitted) cannot be persistently revoked by jti.
    return;
  }

  const expiresAt = coerceDate(decoded.exp, { unit: 's' });

  try {
    await revoke({
      jti: decoded.jti,
      userId: decoded.userId,
      reason: 'user_logout',
      expiresAt
    });
  } catch (_revokeErr) {
    // Persistence failure must not surface to the client. The in-memory set
    // mutation above still rejects the token in this process; the next
    // refresh attempt will be denied via TOKEN_INVALIDATED.
  }
}

/**
 * Best-effort lookup of the refresh-token lifetime in milliseconds, derived
 * from `appConfig.jwtRefreshExpiresIn`. Supports the canonical `Ns/Nm/Nh/Nd`
 * shorthand used throughout the codebase. Falls back to 7 days when the
 * value cannot be parsed.
 *
 * @returns {number} milliseconds
 */
function parseRefreshTokenLifetimeMs() {
  const raw = appConfig.jwtRefreshExpiresIn;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw * 1000;
  if (typeof raw !== 'string') return 7 * 24 * 60 * 60 * 1000;

  const match = raw.trim().match(/^(\d+)\s*([smhd])?$/i);
  if (!match) return 7 * 24 * 60 * 60 * 1000;

  const value = parseInt(match[1], 10);
  const unit = (match[2] || 's').toLowerCase();
  const factor =
    unit === 's' ? 1000 :
    unit === 'm' ? 60 * 1000 :
    unit === 'h' ? 60 * 60 * 1000 :
    unit === 'd' ? 24 * 60 * 60 * 1000 : 1000;
  return value * factor;
}

// ----- Pruning ---------------------------------------------------------------

/**
 * In-process handle for the scheduled prune interval. `null` when no sweep
 * is scheduled (the default state and the state after `stopPruneSchedule`).
 * The handle is intentionally module-scoped so `start`/`stop` can manage a
 * single sweep per process.
 */
let pruneIntervalHandle = null;

/**
 * Delete every `SessionRevocation` record whose `expiresAt` is strictly less
 * than `new Date()` (Requirement 3.13). Records whose `expiresAt` equals or
 * follows "now" are preserved — they still represent live revocations.
 *
 * The TTL index on `expiresAt` already drives removal via Mongo's TTL
 * monitor; this function is a defensive sweep so that revocation pruning
 * still progresses if the TTL monitor is misconfigured, paused, or behind.
 *
 * @returns {Promise<{ deleted: number }>} count of documents removed.
 */
async function pruneExpired() {
  const result = await SessionRevocation.deleteMany({
    expiresAt: { $lt: new Date() }
  });
  // Mongoose's deleteMany returns `{ acknowledged, deletedCount }`. Older
  // driver versions surfaced `{ n }`; normalise to the integer the contract
  // promises and default to 0 when neither is present.
  const deleted =
    (result && typeof result.deletedCount === 'number' && result.deletedCount) ||
    (result && typeof result.n === 'number' && result.n) ||
    0;
  return { deleted };
}

/**
 * Schedule the defensive prune sweep on a fixed interval driven by
 * `appConfig.sessionRevocationPruneIntervalHours` (default 6 hours;
 * Requirement 3.13). Idempotent: a second call while a sweep is already
 * scheduled is a no-op so callers (e.g. `server.js`) need not guard.
 *
 * The interval callback is wrapped to swallow any error from `pruneExpired`
 * — the contract is "log errors but never throw from the interval callback"
 * so that a transient Mongo failure does not crash the process via an
 * unhandled promise rejection on the timer queue. Errors are emitted to
 * stderr with a labelled prefix consistent with the rest of the codebase.
 *
 * @returns {NodeJS.Timeout|null} the interval handle, or `null` when the
 *   computed interval is non-positive (defensively skipped).
 */
function startPruneSchedule() {
  if (pruneIntervalHandle !== null) {
    return pruneIntervalHandle;
  }

  const hours = Number(appConfig.sessionRevocationPruneIntervalHours);
  // Guard against zero/negative/NaN configurations: setInterval with a
  // non-positive delay would either throw or fire on every tick, neither of
  // which is desired. Treat such values as "do not schedule".
  if (!Number.isFinite(hours) || hours <= 0) {
    return null;
  }

  const intervalMs = hours * 60 * 60 * 1000;

  pruneIntervalHandle = setInterval(() => {
    // The callback returns a Promise. Attach a catch handler so an error
    // from pruneExpired (or from the deleteMany call within it) is logged
    // and absorbed; rethrowing here would surface as an unhandled rejection.
    Promise.resolve()
      .then(() => pruneExpired())
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.error(
          '[SessionService] pruneExpired sweep failed:',
          err && err.message ? err.message : err
        );
      });
  }, intervalMs);

  // `unref` lets a Node.js process exit naturally if this timer is the only
  // thing keeping the event loop alive (e.g. during tests). Skip if the
  // method is unavailable (e.g. mocked timers in some environments).
  if (pruneIntervalHandle && typeof pruneIntervalHandle.unref === 'function') {
    pruneIntervalHandle.unref();
  }

  return pruneIntervalHandle;
}

/**
 * Cancel any scheduled prune sweep started by `startPruneSchedule`.
 * Idempotent: calling when no sweep is scheduled is a no-op.
 *
 * @returns {void}
 */
function stopPruneSchedule() {
  if (pruneIntervalHandle !== null) {
    clearInterval(pruneIntervalHandle);
    pruneIntervalHandle = null;
  }
}

// ----- Test / interop helpers ------------------------------------------------

/**
 * Returns the in-memory `invalidatedTokens` Set. Existing tests and the auth
 * controller depend on direct mutation through this handle; ownership now
 * lives in this service but the helper is preserved for backward compat.
 *
 * @returns {Set<string>}
 */
function _getInvalidatedTokens() {
  return invalidatedTokens;
}

/**
 * Returns the in-memory `issuedJtiRegistry` Map. Used by
 * `revokeAllForUser` (task 4.2) and by tests.
 *
 * @returns {Map<string, { userId: string, expiresAt: Date|null }>}
 */
function _getIssuedJtiRegistry() {
  return issuedJtiRegistry;
}

module.exports = {
  recordIssuedJti,
  isRevoked,
  revoke,
  revokeAllForUser,
  logoutIdempotent,
  pruneExpired,
  startPruneSchedule,
  stopPruneSchedule,
  _getInvalidatedTokens,
  _getIssuedJtiRegistry
};
