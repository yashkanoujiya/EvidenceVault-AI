/**
 * Onboarding Controller (task 11.1)
 *
 * HTTP surface for the onboarding state machine:
 *
 *   GET  /api/onboarding/state                       → getOnboardingState
 *   POST /api/onboarding/state/:step/complete        → completeOnboardingStep
 *
 * Both routes sit behind the bearer `auth` middleware (composed by
 * `onboarding.routes.js`), so `req.user.userId` is guaranteed to be
 * populated on entry.
 *
 * Error envelope mirrors the shape produced by `users.controller`:
 *
 *   { error, code, [details], timestamp, requestId }
 *
 * Service-error → HTTP-envelope map:
 *
 *   OnboardingInvalidTransitionError → 409 ONBOARDING_INVALID_TRANSITION
 *   UserNotFoundError                → 404 USER_NOT_FOUND
 *   anything else                    → 500 INTERNAL_ERROR
 *
 * Audit emission is intentionally NOT wired here. The onboarding state
 * machine is a per-user navigation aid; Requirement 5.3 demands the
 * adjacency invariant but does not enumerate it among the audit-bound
 * `actionType` values in Requirement 5.1. Higher-level steps that
 * happen to advance onboarding state (MFA enrollment, password change,
 * etc.) emit their own audit entries through their respective
 * controllers.
 *
 * Requirements: 5.3
 */

'use strict';

const onboardingService = require('../services/onboarding.service');

// ---------------------------------------------------------------------------
// Error-envelope helpers
// ---------------------------------------------------------------------------

/**
 * Map a service-layer error to the canonical HTTP envelope. Returns
 * `null` when the error is not a known structured error so the caller
 * can fall through to a generic 500 response. The match uses the
 * `statusCode` + `code` shape rather than `instanceof` so any error
 * class with the canonical structure surfaces correctly even when
 * imported across module boundaries.
 *
 * @param {Error} err
 * @param {object} req Express request (for timestamp/requestId).
 * @returns {{ status: number, body: object } | null}
 */
function mapServiceErrorToEnvelope(err, req) {
  if (!err || typeof err !== 'object') return null;
  const timestamp = new Date().toISOString();
  const requestId = (req && req.requestId) || null;

  if (
    err.code === 'ONBOARDING_INVALID_TRANSITION' &&
    err.statusCode === 409
  ) {
    const body = {
      error:
        err.message ||
        'The requested onboarding state transition is not permitted.',
      code: 'ONBOARDING_INVALID_TRANSITION',
      timestamp,
      requestId
    };
    if (err.details !== undefined) body.details = err.details;
    return { status: 409, body };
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

  return null;
}

/**
 * Build the canonical 500 INTERNAL_ERROR envelope for any unexpected
 * error. Mirrors the envelope produced by the global
 * `errorHandler.middleware` so the wire shape is uniform across the
 * feature endpoints.
 *
 * @param {Error} err
 * @param {object} req
 * @returns {object}
 */
function buildInternalErrorBody(err, req) {
  const body = {
    error: 'An internal server error occurred',
    code: 'INTERNAL_ERROR',
    timestamp: new Date().toISOString(),
    requestId: (req && req.requestId) || null
  };
  if (process.env.NODE_ENV === 'development' && err && err.message) {
    body.details = err.message;
  }
  return body;
}

// ---------------------------------------------------------------------------
// GET /api/onboarding/state
// ---------------------------------------------------------------------------

/**
 * Return the authenticated user's persisted onboarding state.
 *
 * Response: 200 { state }
 *   - USER_NOT_FOUND → 404 (the bearer token's user no longer exists)
 *   - other          → 500 INTERNAL_ERROR
 */
const getOnboardingState = async (req, res) => {
  try {
    const userId = req.user && req.user.userId;
    const result = await onboardingService.getState(userId);
    return res.status(200).json({ state: result.state });
  } catch (err) {
    const mapped = mapServiceErrorToEnvelope(err, req);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

// ---------------------------------------------------------------------------
// POST /api/onboarding/state/:step/complete
// ---------------------------------------------------------------------------

/**
 * Advance the authenticated user's onboarding state to `:step` if and
 * only if `:step` is the unique adjacent successor of the user's
 * current state. The service performs the adjacency check and the
 * TOCTOU-safe conditional update; this controller is pure delegation
 * plus error mapping.
 *
 * Response: 200 { state }
 *   - ONBOARDING_INVALID_TRANSITION → 409
 *   - USER_NOT_FOUND                → 404
 *   - other                         → 500 INTERNAL_ERROR
 */
const completeOnboardingStep = async (req, res) => {
  try {
    const userId = req.user && req.user.userId;
    const targetStep = req.params && req.params.step;
    const result = await onboardingService.completeStep(userId, targetStep);
    return res.status(200).json({ state: result.state });
  } catch (err) {
    const mapped = mapServiceErrorToEnvelope(err, req);
    if (mapped) return res.status(mapped.status).json(mapped.body);
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  getOnboardingState,
  completeOnboardingStep
};
