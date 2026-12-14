/**
 * JWT Authentication Middleware
 * Verifies JWT on protected routes, extracts user identity,
 * handles expired/invalid tokens, enforces session inactivity timeout,
 * and enforces the admin-driven `isDisabled` lockout per Requirement 4.7/4.8.
 *
 * The disabled-user check reloads `User.isDisabled` on every protected
 * request, but uses a small in-memory TTL cache (see DISABLED_CHECK_TTL_MS)
 * to avoid an extra database round-trip for every authenticated call within
 * the TTL window.
 *
 * Requirements: 7.2, 7.7 (foundation); 4.7, 4.8 (auth-onboarding-completion)
 */

const jwt = require('jsonwebtoken');
const appConfig = require('../config/app.config');
const User = require('../models/User');

// Session inactivity timeout: 15 minutes (in milliseconds)
const SESSION_INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;

// TTL for the in-memory `isDisabled` cache. Keep short so an admin disable
// takes effect quickly across requests, while still avoiding a DB round-trip
// on every protected request from the same user inside the TTL window.
const DISABLED_CHECK_TTL_MS = 30 * 1000;

/**
 * In-memory cache of recent `isDisabled` lookups keyed by userId.
 *
 * Shape: Map<userId: string, { isDisabled: boolean, expiresAt: number }>
 *
 * Only the boolean is cached — never the full User document — and entries
 * self-expire after DISABLED_CHECK_TTL_MS milliseconds.
 */
const disabledCache = new Map();

/**
 * Test-only helper to reset the in-memory disabled cache between cases.
 * Exposed on the exported middleware function as `_clearDisabledCache`.
 */
function _clearDisabledCache() {
  disabledCache.clear();
}

/**
 * Look up the cached `isDisabled` value for a user, or query the database
 * and refresh the cache when no live entry exists. Only the boolean is
 * cached.
 *
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
async function loadIsDisabled(userId) {
  const now = Date.now();
  const cached = disabledCache.get(userId);
  if (cached && cached.expiresAt > now) {
    return cached.isDisabled;
  }

  const userDoc = await User.findById(userId).select('isDisabled');
  // If the user no longer exists, treat as not-disabled here — the request
  // will fail downstream when controllers try to load the user. Caching
  // `false` for missing users avoids a thundering herd on stale tokens.
  const isDisabled = userDoc ? Boolean(userDoc.isDisabled) : false;
  disabledCache.set(userId, {
    isDisabled,
    expiresAt: now + DISABLED_CHECK_TTL_MS
  });
  return isDisabled;
}

/**
 * Authentication middleware that verifies JWT tokens on protected routes.
 * - Extracts Bearer token from Authorization header
 * - Verifies token signature and expiration
 * - Enforces 15-minute session inactivity timeout via `iat` claim
 * - Reloads `User.isDisabled` (briefly cached) and rejects disabled users
 *   with HTTP 401 `ACCOUNT_DISABLED`
 * - Attaches user info (userId, role, email) to req.user on success
 */
async function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).json({
      error: 'No token provided',
      code: 'AUTH_NO_TOKEN'
    });
  }

  // Expect "Bearer <token>" format
  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return res.status(401).json({
      error: 'Invalid token format',
      code: 'AUTH_INVALID_FORMAT'
    });
  }

  const token = parts[1];
  if (!token) {
    return res.status(401).json({
      error: 'Invalid token format',
      code: 'AUTH_INVALID_FORMAT'
    });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, appConfig.jwtSecret);
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        error: 'Token expired',
        code: 'AUTH_TOKEN_EXPIRED'
      });
    }

    return res.status(401).json({
      error: 'Invalid token',
      code: 'AUTH_INVALID_TOKEN'
    });
  }

  // Enforce 15-minute session inactivity timeout
  // The `iat` (issued at) claim represents when the token was last issued/refreshed
  if (decoded.iat) {
    const issuedAtMs = decoded.iat * 1000; // JWT iat is in seconds
    const now = Date.now();
    const elapsed = now - issuedAtMs;

    if (elapsed > SESSION_INACTIVITY_TIMEOUT_MS) {
      return res.status(401).json({
        error: 'Session expired due to inactivity',
        code: 'AUTH_SESSION_INACTIVE'
      });
    }
  }

  // Disabled-user lockout (Requirement 4.7, 4.8). Performed after every
  // other token-level check so that signature/expiry/inactivity failures
  // continue to short-circuit without reaching the database.
  if (decoded.userId) {
    let isDisabled;
    try {
      isDisabled = await loadIsDisabled(decoded.userId);
    } catch (err) {
      // Fail closed: if we cannot determine disabled status, refuse the
      // request rather than silently letting a potentially-disabled user
      // through. The client can retry once the database is reachable.
      return res.status(500).json({
        error: 'Authentication check failed',
        code: 'AUTH_LOOKUP_FAILED'
      });
    }

    if (isDisabled) {
      return res.status(401).json({
        error: 'Account disabled',
        code: 'ACCOUNT_DISABLED',
        timestamp: new Date().toISOString()
      });
    }
  }

  // Attach user identity to request
  req.user = {
    userId: decoded.userId,
    role: decoded.role,
    email: decoded.email
  };

  return next();
}

authMiddleware.DISABLED_CHECK_TTL_MS = DISABLED_CHECK_TTL_MS;
authMiddleware._clearDisabledCache = _clearDisabledCache;

module.exports = authMiddleware;
