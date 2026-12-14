/**
 * Users Controller (task 10.1)
 *
 * HTTP surface for the admin user-management routes:
 *
 *   GET    /api/users                          → listUsers
 *   POST   /api/users                          → createUser
 *   PATCH  /api/users/:id                      → updateUser
 *   POST   /api/users/:id/mfa/reset            → resetMfa
 *   POST   /api/users/:id/force-password-reset → forcePasswordReset
 *   POST   /api/users/:id/sessions/terminate   → terminateSessions
 *
 * The route module composes `auth` + `rbac({ permissions: ['manage_users'] })`
 * in front of every handler here, so `req.user.userId` is guaranteed to be
 * present on every entry point and the caller is guaranteed to be an admin.
 *
 * Service-layer atomicity contract:
 *   `UserManagementService` already performs every multi-step privileged
 *   action (update + session revocation + last-admin guard, force-password
 *   reset orchestration, MFA reset + session revocation, etc.) inside its
 *   own transaction (or compensating fallback when transactions are
 *   unavailable). The controller therefore does NOT wrap handlers with
 *   `withAudit` — doing so would force the service surfaces to accept a
 *   Mongo session and double-bind the same atomic boundary. Instead, the
 *   audit entry is emitted via `auditLogger.log` *after* the service call
 *   completes, wrapped in `try/catch` so a transient audit failure cannot
 *   roll back the (already-committed) user-visible state change. This is
 *   the same pattern the existing `auth.controller` uses for its login,
 *   logout, mfa-enroll, password-reset, and change-password handlers.
 *
 * Service-error → HTTP-envelope map:
 *
 *   ValidationError         → 400 VALIDATION_ERROR  + details
 *   EmailExistsError        → 409 EMAIL_EXISTS
 *   UserNotFoundError       → 404 USER_NOT_FOUND
 *   LastAdminProtectedError → 409 LAST_ADMIN_PROTECTED
 *   anything else           → 500 INTERNAL_ERROR
 *
 * Both `userManagementService` and `mfaService` expose their own
 * `UserNotFoundError` classes; both carry `statusCode: 404` and
 * `code: 'USER_NOT_FOUND'`, so the wire shape is identical regardless of
 * which throws. The error-mapping helper below uses `err.statusCode` /
 * `err.code` rather than `instanceof` so any class with the canonical
 * shape maps correctly.
 *
 * Requirements: 4.2, 4.12, 4.14
 */

'use strict';

const userManagementService = require('../services/userManagement.service');
const auditLogger = require('../middleware/audit.logger');
const User = require('../models/User');
const Evidence = require('../models/Evidence');
const Investigation = require('../models/Investigation');
const AuditLog = require('../models/AuditLog');

// ---------------------------------------------------------------------------
// Error-envelope helpers
// ---------------------------------------------------------------------------

/**
 * Map a service-layer error to the canonical HTTP envelope. Returns
 * `null` when the error is not a known structured error so the caller can
 * fall through to a generic 500 response.
 *
 * The match uses `err.statusCode` + `err.code` (not `instanceof`) so any
 * structured error from any service module that follows the convention
 * surfaces correctly. Both `userManagementService.UserNotFoundError` and
 * `mfaService.UserNotFoundError` are recognised.
 *
 * @param {Error} err
 * @param {object} req                Express request (for timestamp).
 * @returns {object|null}             `{ status, body }` or `null`.
 */
function mapServiceErrorToEnvelope(err, req) {
  if (!err || typeof err !== 'object') return null;
  const timestamp = new Date().toISOString();
  const requestId = (req && req.requestId) || null;

  if (err.code === 'VALIDATION_ERROR' && err.statusCode === 400) {
    return {
      status: 400,
      body: {
        error: err.message || 'Validation failed',
        code: 'VALIDATION_ERROR',
        details: err.details || null,
        timestamp,
        requestId
      }
    };
  }

  if (err.code === 'EMAIL_EXISTS' && err.statusCode === 409) {
    return {
      status: 409,
      body: {
        error: err.message || 'A user with this email already exists.',
        code: 'EMAIL_EXISTS',
        timestamp,
        requestId
      }
    };
  }

  if (err.code === 'USER_NOT_FOUND' && err.statusCode === 404) {
    return {
      status: 404,
      body: {
        error: err.message || 'User not found.',
        code: 'USER_NOT_FOUND',
        timestamp,
        requestId
      }
    };
  }

  if (err.code === 'LAST_ADMIN_PROTECTED' && err.statusCode === 409) {
    return {
      status: 409,
      body: {
        error:
          err.message ||
          'This change would leave the platform with no enabled administrators.',
        code: 'LAST_ADMIN_PROTECTED',
        timestamp,
        requestId
      }
    };
  }

  return null;
}

/**
 * Build the canonical 500 INTERNAL_ERROR envelope. Used for any error not
 * matched by `mapServiceErrorToEnvelope`. Mirrors the envelope produced by
 * the global `errorHandler.middleware` for consistency.
 *
 * @param {Error} err
 * @param {object} req
 * @returns {object}
 */
function buildInternalErrorBody(err, req) {
  return {
    error: 'An internal server error occurred',
    code: 'INTERNAL_ERROR',
    timestamp: new Date().toISOString(),
    requestId: (req && req.requestId) || null,
    details:
      process.env.NODE_ENV === 'development' && err && err.message
        ? err.message
        : undefined
  };
}

/**
 * Best-effort audit emission. Wrapped in `try/catch` so a transient audit
 * failure cannot roll back the (already-committed) user-visible state
 * change. Logs failures to stderr only — the request response is never
 * affected.
 *
 * @param {object} params Same shape as `auditLogger.log` accepts.
 */
async function safeAudit(params) {
  try {
    await auditLogger.log(params);
  } catch (auditErr) {
    // Intentional: never propagate.
    // eslint-disable-next-line no-console
    console.error(
      'Audit log failed (users.controller %s):',
      params && params.actionType,
      auditErr && auditErr.message ? auditErr.message : auditErr
    );
  }
}

// ---------------------------------------------------------------------------
// GET /api/users (Requirement 4.3)
// ---------------------------------------------------------------------------

/**
 * GET /api/users
 *
 * Read-only list endpoint. Pure delegation to
 * `userManagementService.list(req.query)`; no audit emission because
 * Requirement 5.1 reserves audit entries for state-changing actions.
 *
 * Response: 200 { users, total, limit, skip }
 */
const listUsers = async (req, res) => {
  try {
    const result = await userManagementService.list(req.query || {});
    return res.status(200).json(result);
  } catch (err) {
    const mapped = mapServiceErrorToEnvelope(err, req);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

// ---------------------------------------------------------------------------
// POST /api/users (Requirements 4.4, 4.16)
// ---------------------------------------------------------------------------

/**
 * POST /api/users
 *
 * Create a user via the admin onboarding flow. Validates input via the
 * service layer, surfaces the temporary password to the admin UI exactly
 * once, and emits a best-effort `user_created` audit entry on success.
 *
 * Response: 201 { user, temporaryPassword }
 *   - VALIDATION_ERROR → 400 with details
 *   - EMAIL_EXISTS     → 409
 *   - other            → 500 INTERNAL_ERROR
 */
const createUser = async (req, res) => {
  const actorId = req.user && req.user.userId;
  try {
    const { email, firstName, lastName, role, temporaryPassword } =
      req.body || {};

    const result = await userManagementService.create({
      email,
      firstName,
      lastName,
      role,
      temporaryPassword,
      actorId
    });

    // Best-effort audit emission (Requirement 4.12).
    await safeAudit({
      userId: actorId ? String(actorId) : 'system',
      actionType: 'user_created',
      resourceType: 'user',
      resourceId: result.user && result.user._id ? String(result.user._id) : null,
      outcome: 'success',
      details: {
        email: result.user && result.user.email,
        role: result.user && result.user.role
      }
    });

    return res.status(201).json({
      user: result.user,
      temporaryPassword: result.temporaryPassword
    });
  } catch (err) {
    const mapped = mapServiceErrorToEnvelope(err, req);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

// ---------------------------------------------------------------------------
// PATCH /api/users/:id (Requirements 4.5, 4.6, 4.15)
// ---------------------------------------------------------------------------

/**
 * Map the service's `disableTransition` outcome to the audit `actionType`
 * per the design's user-management section:
 *   - `'disable'` → `user_disabled`
 *   - `'enable'`  → `user_enabled`
 *   - `null`      → `user_updated`
 *
 * @param {'disable'|'enable'|null} disableTransition
 * @returns {string}
 */
function selectUpdateActionType(disableTransition) {
  if (disableTransition === 'disable') return 'user_disabled';
  if (disableTransition === 'enable') return 'user_enabled';
  return 'user_updated';
}

/**
 * PATCH /api/users/:id
 *
 * Apply an admin-driven partial update. The audit `actionType` reflects
 * whether the patch caused a `false → true` (`user_disabled`) or
 * `true → false` (`user_enabled`) transition on `isDisabled`, otherwise
 * `user_updated`.
 *
 * Response: 200 { user }
 *   - VALIDATION_ERROR        → 400 with details
 *   - USER_NOT_FOUND          → 404
 *   - LAST_ADMIN_PROTECTED    → 409
 *   - other                   → 500 INTERNAL_ERROR
 */
const updateUser = async (req, res) => {
  const actorId = req.user && req.user.userId;
  const targetId = req.params && req.params.id;
  try {
    const result = await userManagementService.update(
      targetId,
      req.body || {},
      actorId
    );

    const actionType = selectUpdateActionType(result.disableTransition);

    await safeAudit({
      userId: actorId ? String(actorId) : 'system',
      actionType,
      resourceType: 'user',
      resourceId: targetId ? String(targetId) : null,
      outcome: 'success',
      details: {
        disableTransition: result.disableTransition || null
      }
    });

    return res.status(200).json({ user: result.user });
  } catch (err) {
    const mapped = mapServiceErrorToEnvelope(err, req);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

// ---------------------------------------------------------------------------
// POST /api/users/:id/mfa/reset (Requirements 2.10, 2.12, 4.14)
// ---------------------------------------------------------------------------

/**
 * POST /api/users/:id/mfa/reset
 *
 * Admin-driven MFA reset. The service delegates the field clear and the
 * session revocation (reason `mfa_reset`) to `mfaService.adminReset`; the
 * controller emits the `mfa_reset` audit entry after the service call.
 *
 * Response: 200 { userId }
 *   - USER_NOT_FOUND → 404
 *   - other          → 500 INTERNAL_ERROR
 */
const resetMfa = async (req, res) => {
  const actorId = req.user && req.user.userId;
  const targetId = req.params && req.params.id;
  try {
    const result = await userManagementService.adminResetMfa(targetId, actorId);

    await safeAudit({
      userId: actorId ? String(actorId) : 'system',
      actionType: 'mfa_reset',
      resourceType: 'user',
      resourceId: result && result.userId ? String(result.userId) : (targetId ? String(targetId) : null),
      outcome: 'success',
      details: {}
    });

    return res.status(200).json({ userId: result.userId });
  } catch (err) {
    const mapped = mapServiceErrorToEnvelope(err, req);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

// ---------------------------------------------------------------------------
// POST /api/users/:id/force-password-reset (Requirements 4.9, 4.12)
// ---------------------------------------------------------------------------

/**
 * POST /api/users/:id/force-password-reset
 *
 * Admin-driven force password reset. The service orchestrates four
 * effects: `mustChangePassword=true`, prior recovery tokens invalidated,
 * a fresh recovery token issued + email dispatched, and every refresh-
 * token jti revoked (reason `password_reset`). The controller emits a
 * single `force_password_reset` audit entry after the service call.
 *
 * Response: 200 { userId }
 *   - USER_NOT_FOUND → 404
 *   - other          → 500 INTERNAL_ERROR
 */
const forcePasswordReset = async (req, res) => {
  const actorId = req.user && req.user.userId;
  const targetId = req.params && req.params.id;
  try {
    const result = await userManagementService.adminForcePasswordReset(
      targetId,
      actorId
    );

    await safeAudit({
      userId: actorId ? String(actorId) : 'system',
      actionType: 'force_password_reset',
      resourceType: 'user',
      resourceId: result && result.userId ? String(result.userId) : (targetId ? String(targetId) : null),
      outcome: 'success',
      details: {}
    });

    return res.status(200).json({ userId: result.userId });
  } catch (err) {
    const mapped = mapServiceErrorToEnvelope(err, req);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

// ---------------------------------------------------------------------------
// POST /api/users/:id/sessions/terminate (Requirements 3.12, 4.14)
// ---------------------------------------------------------------------------

/**
 * POST /api/users/:id/sessions/terminate
 *
 * Force-terminate every refresh-token jti for the target user. The
 * service revokes the sessions with reason `admin_force_logout`; the
 * controller emits the `admin_force_logout` audit entry and surfaces
 * `{ revoked: n }` to the admin UI.
 *
 * Response: 200 { revoked }
 *   - USER_NOT_FOUND → 404
 *   - other          → 500 INTERNAL_ERROR
 */
const terminateSessions = async (req, res) => {
  const actorId = req.user && req.user.userId;
  const targetId = req.params && req.params.id;
  try {
    const result = await userManagementService.adminTerminateSessions(
      targetId,
      actorId
    );

    const revoked =
      result && typeof result.revoked === 'number' ? result.revoked : 0;

    await safeAudit({
      userId: actorId ? String(actorId) : 'system',
      actionType: 'admin_force_logout',
      resourceType: 'user',
      resourceId: targetId ? String(targetId) : null,
      outcome: 'success',
      details: { revoked }
    });

    return res.status(200).json({ revoked });
  } catch (err) {
    const mapped = mapServiceErrorToEnvelope(err, req);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

// ---------------------------------------------------------------------------
// GET /api/users/stats/overview (admin overview dashboard)
// ---------------------------------------------------------------------------

/**
 * GET /api/users/stats/overview
 *
 * Aggregate KPI counts powering the Admin Command Center overview page.
 * Runs four independent count queries in parallel — `Promise.all` short-
 * circuits on the first rejection, so a partial failure surfaces a single
 * 500 INTERNAL_ERROR rather than a half-populated payload.
 *
 * The "evidence verified" count maps to terminal verification states
 * (`verified`), and "evidence pending" maps to the in-flight processing
 * statuses (`uploaded`, `encrypting`, `encrypted`, `hashed`, `stored`,
 * `analyzing`, `analyzed`, `registering`, `pending_verification`,
 * `pending_analysis`, `manual_review`). Investigations counts mirror the
 * `Investigation.status` enum.
 *
 * Read-only — no audit emission (Requirement 5.1 reserves the chain for
 * state-changing actions).
 *
 * Response: 200 {
 *   users:          { total, active, disabled, mfaEnabled },
 *   evidence:       { total, verified, pending },
 *   investigations: { total, open, inProgress, closed },
 *   audit:          { last24h }
 * }
 */
const getOverviewStats = async (req, res) => {
  try {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const evidenceVerifiedStatuses = ['verified'];
    const evidencePendingStatuses = [
      'uploaded',
      'encrypting',
      'encrypted',
      'hashed',
      'stored',
      'analyzing',
      'analyzed',
      'registering',
      'pending_verification',
      'pending_analysis',
      'manual_review'
    ];

    const [
      usersTotal,
      usersDisabled,
      usersMfaEnabled,
      evidenceTotal,
      evidenceVerified,
      evidencePending,
      investigationsTotal,
      investigationsOpen,
      investigationsInProgress,
      investigationsClosed,
      auditLast24h
    ] = await Promise.all([
      User.countDocuments({}),
      User.countDocuments({ isDisabled: true }),
      User.countDocuments({ mfaEnabled: true }),
      Evidence.countDocuments({}),
      Evidence.countDocuments({ status: { $in: evidenceVerifiedStatuses } }),
      Evidence.countDocuments({ status: { $in: evidencePendingStatuses } }),
      Investigation.countDocuments({}),
      Investigation.countDocuments({ status: 'open' }),
      Investigation.countDocuments({ status: 'in-progress' }),
      Investigation.countDocuments({ status: 'closed' }),
      AuditLog.countDocuments({ timestamp: { $gte: since24h } })
    ]);

    return res.status(200).json({
      users: {
        total: usersTotal,
        active: Math.max(0, usersTotal - usersDisabled),
        disabled: usersDisabled,
        mfaEnabled: usersMfaEnabled
      },
      evidence: {
        total: evidenceTotal,
        verified: evidenceVerified,
        pending: evidencePending
      },
      investigations: {
        total: investigationsTotal,
        open: investigationsOpen,
        inProgress: investigationsInProgress,
        closed: investigationsClosed
      },
      audit: {
        last24h: auditLast24h
      }
    });
  } catch (err) {
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

// ---------------------------------------------------------------------------
// GET /api/users/stats/recent-audit (admin overview audit feed)
// ---------------------------------------------------------------------------

/**
 * GET /api/users/stats/recent-audit?limit=10
 *
 * Returns the most recent N audit log entries for the live-feed panel on
 * the Admin Command Center page. The query sorts by `timestamp` descending
 * (with `_id` as the deterministic tiebreaker for entries that share a
 * millisecond) and populates `userId` so the frontend can render the
 * operator's name without an extra round-trip.
 *
 * `limit` is clamped to `[1, 50]` with a default of 10 — anything outside
 * that range is silently coerced. Non-numeric values fall back to the
 * default. The on-the-wire field is named `createdAt` (not `timestamp`)
 * to match the contract documented in the design.
 *
 * Read-only — no audit emission.
 *
 * Response: 200 { events: [{ _id, actionType, outcome, userId, resourceType, createdAt, details }, ...] }
 */
const getRecentAuditEvents = async (req, res) => {
  try {
    const rawLimit = req.query && req.query.limit;
    let limit = parseInt(rawLimit, 10);
    if (!Number.isFinite(limit) || limit <= 0) {
      limit = 10;
    }
    if (limit > 50) {
      limit = 50;
    }

    const entries = await AuditLog.find({})
      .sort({ timestamp: -1, _id: -1 })
      .limit(limit)
      .populate('userId', 'email firstName lastName')
      .lean();

    const events = (entries || []).map(entry => ({
      _id: entry._id,
      actionType: entry.actionType,
      outcome: entry.outcome,
      userId: entry.userId || null,
      resourceType: entry.resourceType,
      createdAt: entry.timestamp,
      details: entry.details || {}
    }));

    return res.status(200).json({ events });
  } catch (err) {
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  listUsers,
  createUser,
  updateUser,
  resetMfa,
  forcePasswordReset,
  terminateSessions,
  getOverviewStats,
  getRecentAuditEvents
};
