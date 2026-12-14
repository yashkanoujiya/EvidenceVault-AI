/**
 * withAudit
 *
 * Audit-atomicity wrapper that guarantees Requirement 5.9: no client-observable
 * state change exists without a matching audit entry, and an audit-append
 * failure rolls back the originating action with HTTP 500 `AUDIT_WRITE_FAILED`.
 *
 * Two execution modes:
 *
 *   1. Transactional (preferred). Begin a Mongo session/transaction, run `fn`
 *      inside the same session, then call `auditLogger.log` inside the same
 *      session. Any failure of `fn` or the audit append aborts the transaction
 *      and rolls back every write that participated in it — User documents,
 *      RecoveryToken, SessionRevocation, AuditLog entries are all reverted.
 *
 *   2. Compensating fallback ("log-then-write-then-finalize") when transactions
 *      are unavailable (e.g. a standalone development MongoDB without a replica
 *      set). Run `fn`, append the audit entry, and on audit-append failure
 *      invoke the caller-supplied `compensate(result, error)` callback to
 *      revert the mutation, then append a best-effort failure marker. The
 *      user-visible contract — no half-applied effect ever observable — is
 *      preserved.
 *
 * Mode selection is automatic. The first transactional attempt that fails with
 * the well-known "Transaction numbers are only allowed on a replica set member
 * or mongos" error pins the wrapper to the compensating fallback for the
 * remainder of the process lifetime; controllers do not have to know which
 * mode is in use.
 *
 * Usage from a controller:
 *
 *   const result = await withAudit(
 *     {
 *       userId: actorUserId,
 *       actionType: 'password_reset_completed',
 *       resourceType: 'user',
 *       resourceId: targetUserId
 *     },
 *     async ({ session }) => {
 *       // perform the mutation, passing `session` to every Mongoose call
 *       return await passwordRecoveryService.redeem({ ... }, { session });
 *     },
 *     {
 *       compensate: async (result) => {
 *         // best-effort revert when transactions are unavailable
 *         await passwordRecoveryService.unredeem(result.tokenId);
 *       }
 *     }
 *   );
 *
 * On audit-append failure the wrapper throws `AuditWriteFailedError`, which the
 * global `errorHandler.middleware` converts to the standard envelope:
 *
 *   { error, code: 'AUDIT_WRITE_FAILED', details, timestamp, requestId }
 *
 * with HTTP status 500.
 *
 * Requirements: 5.9
 */

const mongoose = require('mongoose');
const auditLogger = require('../middleware/audit.logger');

/**
 * Error type emitted when the audit append fails. Carries the metadata the
 * global error handler needs to produce the standard envelope.
 */
class AuditWriteFailedError extends Error {
  constructor(cause) {
    super('Audit append failed; originating action has been rolled back.');
    this.name = 'AuditWriteFailedError';
    this.statusCode = 500;
    this.code = 'AUDIT_WRITE_FAILED';
    this.cause = cause || null;
  }
}

// Latched after the first transactional attempt that proves transactions are
// unavailable. `null` means "unknown — try the transactional path"; `false`
// means "do not bother trying again". We never latch to `true` because a
// previously-supported transaction can still fail for other reasons.
let transactionsSupported = null;

/**
 * Detect the standalone-Mongo "transactions not supported" error class so the
 * wrapper can pin itself to the compensating fallback. Recognises the error
 * shape produced by the Node driver across Mongoose 6/7/8.
 *
 * @param {Error} err
 * @returns {boolean}
 */
function isTransactionUnsupportedError(err) {
  if (!err) return false;
  const message = String(err.message || '');
  if (/Transaction numbers are only allowed on a replica set/i.test(message)) {
    return true;
  }
  if (/Transactions are not supported/i.test(message)) {
    return true;
  }
  if (err.codeName === 'IllegalOperation') return true;
  // Some driver versions surface NoSuchTransaction when the standalone server
  // refuses to begin one.
  if (err.codeName === 'NoSuchTransaction') return true;
  return false;
}

/**
 * Build the parameter object passed to `auditLogger.log`.
 *
 * @param {object} action
 * @param {object} [extra]
 * @returns {object}
 */
function buildAuditParams(action, extra = {}) {
  return {
    userId: action.userId,
    actionType: action.actionType,
    resourceType: action.resourceType,
    resourceId: action.resourceId == null ? null : action.resourceId,
    outcome: action.outcome || 'success',
    details: { ...(action.details || {}), ...(extra.details || {}) },
    ...(extra.session ? { session: extra.session } : {})
  };
}

/**
 * Best-effort write of a `failure` audit entry. Used by the compensating path
 * to surface that the originating action was rolled back. Swallows its own
 * errors — we are already in a failure path and must not mask the original
 * cause.
 *
 * @param {object} action
 * @param {string} failureReason
 */
async function appendFailureMarkerSafely(action, failureReason) {
  try {
    await auditLogger.log(
      buildAuditParams(
        { ...action, outcome: 'failure' },
        { details: { failureReason } }
      )
    );
  } catch (_swallow) {
    /* intentional: never throw from the failure-recording path */
  }
}

/**
 * Attempt the transactional path. Returns either:
 *   { ok: true,  result }                — fn + audit append both succeeded
 *   { ok: false, unsupported: true }     — transactions are unavailable here
 * Throws otherwise.
 *
 * @param {object} action
 * @param {Function} fn
 * @returns {Promise<{ok: boolean, result?: any, unsupported?: boolean}>}
 */
async function runTransactional(action, fn) {
  let session;
  try {
    session = await mongoose.startSession();
  } catch (err) {
    // The driver itself refused to issue a session — treat as unsupported.
    if (isTransactionUnsupportedError(err)) {
      return { ok: false, unsupported: true };
    }
    throw err;
  }

  let resultRef;
  try {
    await session.withTransaction(async () => {
      // Reset on every retry — `withTransaction` may invoke the callback more
      // than once for transient transaction errors.
      resultRef = await fn({ session });
      try {
        await auditLogger.log(buildAuditParams(action, { session }));
      } catch (auditErr) {
        // Re-throw inside the transaction so `withTransaction` aborts it.
        // Tag the error so the outer catch knows this was an audit-append
        // failure (which must surface as AUDIT_WRITE_FAILED, not be swallowed
        // as a "transactions not supported" classification).
        const tagged = new Error(auditErr.message);
        tagged.__auditAppendFailure = true;
        tagged.cause = auditErr;
        throw tagged;
      }
    });
    return { ok: true, result: resultRef };
  } catch (err) {
    if (err && err.__auditAppendFailure) {
      // The transaction aborted because the audit append failed. The
      // originating mutation has been rolled back by Mongo. Surface the
      // canonical AUDIT_WRITE_FAILED error to the caller.
      throw new AuditWriteFailedError(err.cause || err);
    }
    if (isTransactionUnsupportedError(err)) {
      return { ok: false, unsupported: true };
    }
    throw err;
  } finally {
    try {
      await session.endSession();
    } catch (_swallow) {
      /* nothing useful we can do here */
    }
  }
}

/**
 * Compensating fallback used when transactions are unavailable.
 *
 * Order of operations (the "log-then-write-then-finalize" pattern adapted to
 * the existing append-only AuditLog):
 *
 *   1. Perform the mutation via `fn({ session: null })`.
 *   2. Append the success audit entry.
 *   3. If step 2 throws:
 *        a. Invoke `options.compensate(result, error)` to revert step 1.
 *        b. Append a best-effort `failure` marker explaining the rollback.
 *        c. Throw `AuditWriteFailedError`.
 *
 * If no `compensate` callback is supplied the wrapper still throws
 * `AuditWriteFailedError`, but the originating mutation may remain — callers
 * that omit `compensate` are explicitly accepting that risk and must use the
 * transactional path or otherwise guarantee idempotence/no-op safety.
 *
 * @param {object} action
 * @param {Function} fn
 * @param {object} options
 * @returns {Promise<any>}
 */
async function runCompensating(action, fn, options) {
  const result = await fn({ session: null });

  try {
    await auditLogger.log(buildAuditParams(action));
    return result;
  } catch (auditErr) {
    if (typeof options.compensate === 'function') {
      try {
        await options.compensate(result, auditErr);
      } catch (compensateErr) {
        // Compensation itself failed. Record a final failure marker (best
        // effort) describing the partial state and surface AUDIT_WRITE_FAILED.
        await appendFailureMarkerSafely(
          action,
          'audit_write_failed_and_compensation_failed'
        );
        const wrapped = new AuditWriteFailedError(auditErr);
        wrapped.compensateError = compensateErr;
        throw wrapped;
      }
    }
    await appendFailureMarkerSafely(action, 'audit_write_failed');
    throw new AuditWriteFailedError(auditErr);
  }
}

/**
 * Validate caller-provided arguments. Mirrors the surface validation in
 * `auditLogger.log` so we fail fast at the wrapper boundary instead of
 * deferring to mid-transaction errors.
 *
 * @param {object} action
 * @param {Function} fn
 */
function validateArgs(action, fn) {
  if (!action || typeof action !== 'object') {
    throw new TypeError('withAudit: `action` must be an object');
  }
  if (typeof fn !== 'function') {
    throw new TypeError('withAudit: `fn` must be a function');
  }
  if (!action.userId) {
    throw new Error('withAudit: action.userId is required');
  }
  if (!action.actionType) {
    throw new Error('withAudit: action.actionType is required');
  }
  if (!action.resourceType) {
    throw new Error('withAudit: action.resourceType is required');
  }
}

/**
 * Run `fn` and append an audit entry atomically with respect to the originating
 * mutation.
 *
 * @param {object}   action
 * @param {string}   action.userId       Actor's user id (ObjectId or string).
 * @param {string}   action.actionType   AuditLog actionType enum value.
 * @param {string}   action.resourceType AuditLog resourceType enum value.
 * @param {string}   [action.resourceId] Affected resource id.
 * @param {string}   [action.outcome]    'success' (default) or 'failure'.
 * @param {object}   [action.details]    Extra audit details to merge in.
 * @param {Function} fn                  async ({ session }) => result.
 * @param {object}   [options]
 * @param {Function} [options.compensate] async (result, error) => void.
 *                   Invoked by the compensating fallback when the audit
 *                   append fails after a successful mutation. Required for
 *                   true atomicity when transactions are unavailable.
 * @param {boolean}  [options.useTransaction=true] Set to `false` to force the
 *                   compensating fallback (used by tests).
 * @returns {Promise<any>} Whatever `fn` returns.
 * @throws  {AuditWriteFailedError} when the audit append fails. The global
 *                   error handler converts this to HTTP 500
 *                   `AUDIT_WRITE_FAILED`.
 */
async function withAudit(action, fn, options = {}) {
  validateArgs(action, fn);

  const wantTransaction =
    options.useTransaction !== false && transactionsSupported !== false;

  if (wantTransaction) {
    const outcome = await runTransactional(action, fn);
    if (outcome.ok) return outcome.result;
    // Transactions unavailable on this server — pin to the compensating path
    // for subsequent calls so we stop paying the transaction-attempt cost.
    transactionsSupported = false;
  }

  return runCompensating(action, fn, options);
}

module.exports = withAudit;
module.exports.withAudit = withAudit;
module.exports.AuditWriteFailedError = AuditWriteFailedError;
// Internal helper exposed for tests so they can reset the latched flag
// between cases without resorting to module-cache surgery.
module.exports._resetTransactionSupport = function _resetTransactionSupport() {
  transactionsSupported = null;
};
