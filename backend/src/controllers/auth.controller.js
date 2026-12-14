/**
 * Authentication Controller
 * Handles user registration, login, token refresh, and logout.
 *
 * Requirements: 2.1, 7.2, 7.3, 7.4, 7.6
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const appConfig = require('../config/app.config');
const auditLogger = require('../middleware/audit.logger');
const sessionService = require('../services/session.service');
const mfaService = require('../services/mfa.service');
const passwordRecoveryService = require('../services/passwordRecovery.service');

/**
 * Constant acknowledgement body for `POST /api/auth/forgot-password`.
 *
 * Requirement 1.1 (email enumeration resistance) requires that the response
 * status, body, and latency be byte-for-byte identical across the cases of
 * existing-active user, DisabledUser, and no-match. The service handles the
 * latency floor; the controller is responsible for shape constancy by always
 * emitting this exact payload.
 */
const FORGOT_PASSWORD_ACK_BODY = Object.freeze({
  message:
    'If an account with that email exists, a recovery link has been sent.'
});

/**
 * RFC 5321-compatible upper bound on email-address length. Used as a hard
 * pre-validation gate for `POST /api/auth/forgot-password` (Requirement 1.9).
 */
const EMAIL_MAX_LENGTH = 254;

/**
 * Lower / upper bounds for new-password length used by reset-password
 * (Requirements 1.6 / 1.8). The PasswordRecoveryService re-validates these
 * bounds defensively, but the controller pre-checks so VALIDATION_ERROR
 * responses do not have to round-trip into the service.
 */
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

// Lightweight email format heuristic. We deliberately do NOT 400 on
// format-only failure for forgot-password — Requirement 1.1 demands the
// constant-shape 202 body for any otherwise-acceptable input. Length and
// presence are still hard 400s per Requirement 1.9.
const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Convert `appConfig.jwtRefreshExpiresIn` (e.g. `'7d'`, `'15m'`, `3600`) to
 * an absolute `Date` representing the refresh-token expiry, measured from
 * `now`. Used both to compute the `expiresAt` we record in the
 * SessionRevocation registry (Requirement 3.2 — every refresh-token `jti`
 * carries enough metadata to be revoked) and to anchor the optional
 * sentinel-revocation fallback in `sessionService`. The supported shorthand
 * is the same `Ns/Nm/Nh/Nd` form the JWT library accepts; falls back to 7
 * days when the value is not parseable so the registry entry is never
 * missing an expiry.
 *
 * @returns {Date}
 */
function computeRefreshTokenExpiresAt() {
  const raw = appConfig.jwtRefreshExpiresIn;
  let lifetimeMs;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    lifetimeMs = raw * 1000;
  } else if (typeof raw === 'string') {
    const match = raw.trim().match(/^(\d+)\s*([smhd])?$/i);
    if (match) {
      const value = parseInt(match[1], 10);
      const unit = (match[2] || 's').toLowerCase();
      const factor =
        unit === 's' ? 1000 :
        unit === 'm' ? 60 * 1000 :
        unit === 'h' ? 60 * 60 * 1000 :
        unit === 'd' ? 24 * 60 * 60 * 1000 : 1000;
      lifetimeMs = value * factor;
    }
  }
  if (!Number.isFinite(lifetimeMs) || lifetimeMs <= 0) {
    lifetimeMs = 7 * 24 * 60 * 60 * 1000;
  }
  return new Date(Date.now() + lifetimeMs);
}

// In-memory store for invalidated refresh tokens. Ownership of this Set was
// moved into `session.service.js` as part of task 4.1 (Requirement 3.14
// preserves the in-memory set). The reference is re-exported below via
// `_getInvalidatedTokens` so existing tests that mutate the set directly
// continue to work.
const invalidatedTokens = sessionService._getInvalidatedTokens();

/**
 * POST /api/auth/register
 * Validate input, hash password with bcrypt, create User, return userId.
 */
const register = async (req, res) => {
  try {
    const { email, password, firstName, lastName, role } = req.body;

    // Input validation
    if (!email || !password || !firstName || !lastName) {
      return res.status(400).json({
        error: 'Missing required fields',
        code: 'VALIDATION_ERROR',
        details: { required: ['email', 'password', 'firstName', 'lastName'] }
      });
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({
        error: 'Invalid email format',
        code: 'VALIDATION_ERROR'
      });
    }

    // Validate password strength (minimum 8 characters)
    if (password.length < 8) {
      return res.status(400).json({
        error: 'Password must be at least 8 characters long',
        code: 'VALIDATION_ERROR'
      });
    }

    // Check if user already exists
    const existingUser = await User.findOne({ email: email.toLowerCase().trim() });
    if (existingUser) {
      return res.status(409).json({
        error: 'User with this email already exists',
        code: 'DUPLICATE_USER'
      });
    }

    // Hash password with bcrypt (salt rounds = 12)
    const passwordHash = await bcrypt.hash(password, 12);

    // Create user with default role 'investigator' if not specified
    const user = new User({
      email,
      passwordHash,
      role: role && ['investigator', 'reviewer', 'admin'].includes(role) ? role : 'investigator',
      firstName,
      lastName
    });

    await user.save();

    // Audit log: successful registration
    try {
      await auditLogger.log({
        userId: user._id.toString(),
        actionType: 'register',
        resourceType: 'user',
        resourceId: user._id.toString(),
        outcome: 'success',
        details: { email: user.email, role: user.role }
      });
    } catch (auditError) {
      console.error('Audit log failed (register success):', auditError.message);
    }

    return res.status(201).json({
      userId: user._id,
      message: 'User registered successfully'
    });
  } catch (error) {
    return res.status(500).json({
      error: 'Registration failed',
      code: 'INTERNAL_ERROR',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * POST /api/auth/login
 * Validate credentials, check account lock status, issue JWT access token
 * (15 min expiry) and refresh token, update lastLogin, reset failedAttempts on success.
 */
const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Input validation
    if (!email || !password) {
      return res.status(400).json({
        error: 'Email and password are required',
        code: 'VALIDATION_ERROR'
      });
    }

    // Find user by email
    const user = await User.findOne({ email: email.toLowerCase().trim() });
    if (!user) {
      return res.status(401).json({
        error: 'Invalid email or password',
        code: 'INVALID_CREDENTIALS'
      });
    }

    // Check account lock status
    if (user.isLocked) {
      // Check if lock period has expired
      if (user.lockedUntil && new Date() > user.lockedUntil) {
        // Auto-unlock: lock period has passed
        user.isLocked = false;
        user.failedAttempts = 0;
        user.lockedUntil = null;
        await user.save();
      } else {
        // Audit log: login attempt on locked account
        try {
          await auditLogger.log({
            userId: user._id.toString(),
            actionType: 'login_failed',
            resourceType: 'user',
            resourceId: user._id.toString(),
            outcome: 'failure',
            details: { reason: 'account_locked', lockedUntil: user.lockedUntil }
          });
        } catch (auditError) {
          console.error('Audit log failed (account locked):', auditError.message);
        }

        return res.status(423).json({
          error: 'Account is locked due to too many failed login attempts',
          code: 'ACCOUNT_LOCKED',
          details: { lockedUntil: user.lockedUntil }
        });
      }
    }

    // Verify password
    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) {
      // Increment failed attempts
      user.failedAttempts += 1;

      // Lock account after 5 consecutive failures for 30 minutes
      if (user.failedAttempts >= 5) {
        user.isLocked = true;
        user.lockedUntil = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes

        await user.save();

        // Audit log: account locked
        try {
          await auditLogger.log({
            userId: user._id.toString(),
            actionType: 'account_locked',
            resourceType: 'user',
            resourceId: user._id.toString(),
            outcome: 'failure',
            details: { reason: 'max_failed_attempts', failedAttempts: user.failedAttempts, lockedUntil: user.lockedUntil }
          });
        } catch (auditError) {
          console.error('Audit log failed (account locked):', auditError.message);
        }
      } else {
        await user.save();

        // Audit log: login failed
        try {
          await auditLogger.log({
            userId: user._id.toString(),
            actionType: 'login_failed',
            resourceType: 'user',
            resourceId: user._id.toString(),
            outcome: 'failure',
            details: { reason: 'invalid_password', failedAttempts: user.failedAttempts }
          });
        } catch (auditError) {
          console.error('Audit log failed (login failed):', auditError.message);
        }
      }

      return res.status(401).json({
        error: 'Invalid email or password',
        code: 'INVALID_CREDENTIALS'
      });
    }

    // Successful login: reset failedAttempts and update lastLogin
    user.failedAttempts = 0;
    user.isLocked = false;
    user.lockedUntil = null;
    user.lastLogin = new Date();
    await user.save();

    // ---------------------------------------------------------------------
    // Post-password-verification gating (task 6.3, Requirements 2.4, 2.9,
    // 4.7). The order here matters:
    //
    //   1. ACCOUNT_DISABLED outranks every other failure mode — a disabled
    //      user must never observe behavioural differences caused by
    //      downstream policy (e.g. MFA enrollment status). Requirement 4.7.
    //   2. MFA_ENROLLMENT_REQUIRED runs before the MFA-challenge branch
    //      because a user whose role is in `MFA_REQUIRED_ROLES` MUST enroll
    //      before logging in regardless of how the password verified. The
    //      challenge branch only applies when the user has actually
    //      completed enrollment (`mfaEnabled === true`). Requirement 2.9.
    //   3. The MFA-challenge branch issues a `challengeToken` and returns
    //      WITHOUT access/refresh tokens (Requirement 2.4). The successful
    //      `login` audit entry is suppressed at this stage — it is emitted
    //      by `/auth/mfa/verify` only after the second factor verifies.
    // ---------------------------------------------------------------------

    // (1) Disabled account — short-circuit with 403 ACCOUNT_DISABLED.
    if (user.isDisabled === true) {
      try {
        await auditLogger.log({
          userId: user._id.toString(),
          actionType: 'login_failed',
          resourceType: 'user',
          resourceId: user._id.toString(),
          outcome: 'failure',
          details: { reason: 'account_disabled' }
        });
      } catch (auditError) {
        console.error('Audit log failed (account disabled):', auditError.message);
      }
      return res.status(403).json({
        error: 'Account disabled',
        code: 'ACCOUNT_DISABLED',
        timestamp: new Date().toISOString()
      });
    }

    // (2) Role requires MFA but user has not enrolled — 403
    // MFA_ENROLLMENT_REQUIRED. The role list is configured via
    // `MFA_REQUIRED_ROLES` and parsed at boot in `app.config.js`.
    const mfaRequiredRoles = Array.isArray(appConfig.mfaRequiredRoles)
      ? appConfig.mfaRequiredRoles
      : [];
    if (
      mfaRequiredRoles.includes(user.role) &&
      user.mfaEnabled !== true
    ) {
      try {
        await auditLogger.log({
          userId: user._id.toString(),
          actionType: 'login_failed',
          resourceType: 'user',
          resourceId: user._id.toString(),
          outcome: 'failure',
          details: { reason: 'mfa_enrollment_required' }
        });
      } catch (auditError) {
        console.error(
          'Audit log failed (mfa enrollment required):',
          auditError.message
        );
      }
      return res.status(403).json({
        error: 'MFA enrollment required before login',
        code: 'MFA_ENROLLMENT_REQUIRED',
        timestamp: new Date().toISOString()
      });
    }

    // (3) MFA enabled — issue a challenge instead of access/refresh tokens.
    // The user has authenticated their first factor (password) successfully,
    // so we still reset failedAttempts / update lastLogin (already done
    // above), but no tokens are emitted until `/auth/mfa/verify` succeeds.
    if (user.mfaEnabled === true) {
      const challengeToken = mfaService.issueChallenge(user._id);
      return res.status(200).json({
        mfaRequired: true,
        challengeToken
      });
    }

    // ---------------------------------------------------------------------
    // (4) No MFA in play — issue access (15 min) + refresh (7 day) tokens.
    // The refresh token now carries a 128-bit `jti` claim (Requirement 3.2)
    // so each issuance is individually addressable for revocation. The
    // access token gains a `mustChangePassword: true` claim when the user
    // has been flagged for forced password reset (Requirement 4.10) so the
    // frontend route guard can redirect to the change-password screen
    // without needing a separate API round-trip.
    // ---------------------------------------------------------------------

    const jti = crypto.randomBytes(16).toString('hex');
    const refreshTokenExpiresAt = computeRefreshTokenExpiresAt();

    const accessTokenPayload = {
      userId: user._id,
      email: user.email,
      role: user.role
    };
    if (user.mustChangePassword === true) {
      accessTokenPayload.mustChangePassword = true;
    }

    // Issue JWT access token (15 min expiry)
    const accessToken = jwt.sign(
      accessTokenPayload,
      appConfig.jwtSecret,
      { expiresIn: appConfig.jwtExpiresIn }
    );

    // Issue refresh token (7 day expiry) carrying the new jti claim.
    const refreshToken = jwt.sign(
      {
        userId: user._id,
        type: 'refresh',
        jti
      },
      appConfig.jwtRefreshSecret,
      { expiresIn: appConfig.jwtRefreshExpiresIn }
    );

    // Register the issued jti so SessionService can enumerate it on
    // logout-all / privileged revocation flows (Requirement 3.5 / 3.6).
    try {
      sessionService.recordIssuedJti({
        jti,
        userId: user._id,
        expiresAt: refreshTokenExpiresAt
      });
    } catch (registryErr) {
      // The registry is best-effort (Requirement 3.14 keeps the in-memory
      // set as the primary backstop) — never fail the login on a registry
      // hiccup.
      console.error(
        'Audit log failed (jti registry):',
        registryErr && registryErr.message ? registryErr.message : registryErr
      );
    }

    // Audit log: successful login
    try {
      await auditLogger.log({
        userId: user._id.toString(),
        actionType: 'login',
        resourceType: 'user',
        resourceId: user._id.toString(),
        outcome: 'success',
        details: { email: user.email }
      });
    } catch (auditError) {
      console.error('Audit log failed (login success):', auditError.message);
    }

    return res.status(200).json({
      accessToken,
      refreshToken,
      user: {
        id: user._id,
        email: user.email,
        role: user.role,
        firstName: user.firstName,
        lastName: user.lastName
      }
    });
  } catch (error) {
    return res.status(500).json({
      error: 'Login failed',
      code: 'INTERNAL_ERROR',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * POST /api/auth/refresh
 * Validate refresh token, issue new access token.
 */
const refresh = async (req, res) => {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken) {
      return res.status(400).json({
        error: 'Refresh token is required',
        code: 'VALIDATION_ERROR'
      });
    }

    // Check if token has been invalidated (logged out)
    if (invalidatedTokens.has(refreshToken)) {
      return res.status(401).json({
        error: 'Refresh token has been invalidated',
        code: 'TOKEN_INVALIDATED'
      });
    }

    // Verify refresh token. Per Requirement 3.3, a token whose `jti` is
    // present in the SessionRevocationList must be rejected with
    // SESSION_REVOKED *regardless of signature validity*. To honour that
    // contract on the signature-failure branch, we still attempt to decode
    // the payload (without verification) and consult the revocation list
    // before falling back to the generic INVALID_TOKEN response.
    let decoded;
    try {
      decoded = jwt.verify(refreshToken, appConfig.jwtRefreshSecret);
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return res.status(401).json({
          error: 'Refresh token has expired',
          code: 'TOKEN_EXPIRED'
        });
      }
      // Signature failure or otherwise malformed — best-effort decode
      // without verification so a revoked-but-tampered token still yields
      // the canonical SESSION_REVOKED outcome (Requirement 3.3).
      let undecoded;
      try {
        undecoded = jwt.decode(refreshToken);
      } catch (_decodeErr) {
        undecoded = null;
      }
      if (undecoded && typeof undecoded === 'object' && undecoded.jti) {
        try {
          const revoked = await sessionService.isRevoked(undecoded.jti);
          if (revoked) {
            return res.status(401).json({
              error: 'Session revoked',
              code: 'SESSION_REVOKED',
              timestamp: new Date().toISOString()
            });
          }
        } catch (_revLookupErr) {
          // Fall through to INVALID_TOKEN — a transient revocation lookup
          // failure must not be surfaced as SESSION_REVOKED.
        }
      }
      return res.status(401).json({
        error: 'Invalid refresh token',
        code: 'INVALID_TOKEN'
      });
    }

    // Verify token type
    if (decoded.type !== 'refresh') {
      return res.status(401).json({
        error: 'Invalid token type',
        code: 'INVALID_TOKEN'
      });
    }

    // Persistent revocation check (Requirement 3.3). Tokens issued before
    // this feature do not carry a jti claim; for those we skip the lookup
    // and fall back to the legacy in-memory invalidation set already
    // consulted above.
    if (decoded.jti) {
      let revoked = false;
      try {
        revoked = await sessionService.isRevoked(decoded.jti);
      } catch (_revLookupErr) {
        // Fail closed only when the lookup is the *only* signal we have.
        // Here we treat a transient lookup error as "not revoked" so a
        // Mongo hiccup does not unilaterally invalidate every refresh —
        // the next refresh attempt will retry the lookup.
        revoked = false;
      }
      if (revoked) {
        return res.status(401).json({
          error: 'Session revoked',
          code: 'SESSION_REVOKED',
          timestamp: new Date().toISOString()
        });
      }
    }

    // Find user to get current role/email (in case they changed)
    const user = await User.findById(decoded.userId);
    if (!user) {
      return res.status(401).json({
        error: 'User not found',
        code: 'USER_NOT_FOUND'
      });
    }

    // Check if account is locked
    if (user.isLocked && user.lockedUntil && new Date() < user.lockedUntil) {
      return res.status(423).json({
        error: 'Account is locked',
        code: 'ACCOUNT_LOCKED'
      });
    }

    // Issue new access token
    const accessToken = jwt.sign(
      {
        userId: user._id,
        email: user.email,
        role: user.role
      },
      appConfig.jwtSecret,
      { expiresIn: appConfig.jwtExpiresIn }
    );

    return res.status(200).json({
      accessToken
    });
  } catch (error) {
    return res.status(500).json({
      error: 'Token refresh failed',
      code: 'INTERNAL_ERROR',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * POST /api/auth/logout
 *
 * Idempotent logout (Requirement 3.4). The handler delegates the persistent
 * revocation work to `sessionService.logoutIdempotent`, which never throws
 * — it adds the raw refresh-token string to the in-memory invalidation set,
 * verifies the JWT, and (on success) inserts a SessionRevocation document
 * keyed by the token's `jti` with reason `user_logout`. Missing, malformed,
 * expired, and already-revoked tokens are all absorbed silently.
 *
 * The handler always responds 200 — we wrap the service call in try/catch
 * defensively even though the service is documented as never-throwing,
 * because Requirement 3.4 promises the response is never an error.
 *
 * Best-effort audit emission preserves the existing `logout` audit entry
 * shape (controller-level audit emission, not `withAudit` — the persistent
 * revocation already committed by the time we reach this point).
 *
 * Requirements: 3.4
 */
const logout = async (req, res) => {
  const { refreshToken } = req.body || {};

  // The service is documented as never-throwing, but we still wrap to
  // guarantee the 200 response in the face of any unexpected error.
  try {
    await sessionService.logoutIdempotent(refreshToken);
  } catch (_err) {
    // Per Requirement 3.4 logout is total: never surface an error to the
    // client even if the service contract is violated.
  }

  // Audit log: successful logout. Best-effort — a transient audit failure
  // must not change the client-observable outcome.
  const userId = req.user ? req.user.userId : null;
  if (userId) {
    try {
      await auditLogger.log({
        userId: userId.toString(),
        actionType: 'logout',
        resourceType: 'user',
        resourceId: userId.toString(),
        outcome: 'success',
        details: {}
      });
    } catch (auditError) {
      console.error('Audit log failed (logout):', auditError.message);
    }
  }

  return res.status(200).json({
    success: true,
    message: 'Logged out successfully'
  });
};

/**
 * POST /api/auth/logout-all
 *
 * Revoke every refresh-token `jti` belonging to the currently-authenticated
 * user (Requirement 3.5). The route is protected by the bearer auth
 * middleware, so `req.user.userId` is always present. The handler delegates
 * to `sessionService.revokeAllForUser({ userId, reason: 'logout_all' })`,
 * which inserts one persistent `SessionRevocation` per known jti and
 * returns the count of jti values acted on. Best-effort `logout_all` audit
 * emission follows the established controller-level pattern: the
 * revocation has already committed by the time we reach this point, so a
 * transient audit failure must not roll back the user-visible state
 * change.
 *
 * Errors:
 *   - any unexpected error → 500 INTERNAL_ERROR
 *
 * Requirements: 3.5
 */
const logoutAll = async (req, res) => {
  const userId = req.user && req.user.userId;
  try {
    const result = await sessionService.revokeAllForUser({
      userId,
      reason: 'logout_all'
    });
    const revoked =
      result && typeof result.revoked === 'number' ? result.revoked : 0;

    // Best-effort audit emission (Requirement 3.5).
    try {
      await auditLogger.log({
        userId: String(userId),
        actionType: 'logout_all',
        resourceType: 'user',
        resourceId: String(userId),
        outcome: 'success',
        details: { revoked }
      });
    } catch (auditError) {
      console.error('Audit log failed (logout_all):', auditError.message);
    }

    return res.status(200).json({ revoked });
  } catch (err) {
    return res.status(500).json({
      error: 'Logout-all failed',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString(),
      details: process.env.NODE_ENV === 'development' ? err.message : undefined
    });
  }
};

/**
 * POST /api/auth/forgot-password
 *
 * Issue a single-use password recovery link for the supplied email when the
 * email matches an existing non-disabled user. The HTTP response shape and
 * status are byte-for-byte identical for the (a) existing-active,
 * (b) DisabledUser, and (c) no-match cases — the constant-floor latency
 * required by Requirement 1.1 is provided by `passwordRecoveryService.
 * requestRecovery`. The controller is responsible for shape constancy and
 * for surface-level validation (Requirement 1.9).
 *
 * Validation:
 *   - Missing / empty email          → 400 VALIDATION_ERROR { field: 'email' }
 *   - email.length > 254             → 400 VALIDATION_ERROR { field: 'email' }
 *
 * On any successful (i.e. non-validation) path the response is exactly
 * `FORGOT_PASSWORD_ACK_BODY` with status 202. Errors thrown by the service
 * MUST NOT be surfaced to the client because the body shape would change
 * across hit/miss/disabled cases — the service catches transport failures
 * internally and the latency floor still applies, so a top-level
 * try/catch fall-through that returns the same 202 acknowledgement is the
 * safe default.
 *
 * Audit emission is best-effort. The current service signature only returns
 * `{ delivered }` and does not expose the matched userId, so the controller
 * cannot bind a per-user `password_reset_requested` entry. The block below
 * is wrapped in try/catch and will become the audit emission point if/when
 * the service surface is extended to return the matched userId.
 *
 * Requirements: 1.1, 1.5, 1.6, 1.9, 1.11, 1.13
 */
const forgotPassword = async (req, res) => {
  try {
    const email = req.body && req.body.email;

    // Requirement 1.9: missing / empty email → 400 VALIDATION_ERROR.
    if (typeof email !== 'string' || email.trim().length === 0) {
      return res.status(400).json({
        error: 'Email is required',
        code: 'VALIDATION_ERROR',
        details: { field: 'email' },
        timestamp: new Date().toISOString()
      });
    }

    // Requirement 1.9: email.length > 254 → 400 VALIDATION_ERROR.
    if (email.length > EMAIL_MAX_LENGTH) {
      return res.status(400).json({
        error: 'Email exceeds maximum length',
        code: 'VALIDATION_ERROR',
        details: { field: 'email' },
        timestamp: new Date().toISOString()
      });
    }

    // Capture before service entry so the constant-latency floor is measured
    // from the controller boundary (Requirement 1.1).
    const requestStartedAt = Date.now();

    // The service handles all three cases (hit / disabled / miss) uniformly
    // and pads latency to the configured floor. Errors escaping the service
    // are unexpected and fall through to the outer try/catch where we still
    // return the constant-shape 202 to preserve enumeration resistance.
    await passwordRecoveryService.requestRecovery({
      email,
      requestStartedAt
    });

    // Best-effort audit emission. The current `requestRecovery` signature
    // returns `{ delivered }` only — no userId is exposed — so we cannot
    // bind a `password_reset_requested` audit entry to an actor here.
    // Wrapped in try/catch defensively: an audit failure must never cause
    // the constant-shape 202 to vary or fail. When the service surface is
    // later extended to return the matched userId (Property 26 / Req. 1.11)
    // the body of this block becomes the audit emission point.
    try {
      const matchedUserId = null; // service currently does not expose userId
      if (matchedUserId) {
        await auditLogger.log({
          userId: matchedUserId,
          actionType: 'password_reset_requested',
          resourceType: 'user',
          resourceId: matchedUserId,
          outcome: 'success',
          details: {}
        });
      }
    } catch (_auditErr) {
      // Never block the response on audit failures (Requirement 1.1
      // enumeration resistance preserves the constant-shape 202 body).
    }

    return res.status(202).json(FORGOT_PASSWORD_ACK_BODY);
  } catch (_unexpectedErr) {
    // Defensive: an unexpected error from the service still returns the
    // constant-shape 202. Surfacing the error would let an attacker
    // distinguish hit/miss via response variance and would break
    // Requirement 1.1.
    return res.status(202).json(FORGOT_PASSWORD_ACK_BODY);
  }
};

/**
 * POST /api/auth/reset-password
 *
 * Redeem a recovery token: validate token + new password, then delegate to
 * `passwordRecoveryService.redeem` which applies password update + token
 * consumption + lockout reset atomically and post-commit revokes every
 * refresh token for the affected user (Requirement 1.6).
 *
 * Validation (Requirement 1.9):
 *   - Missing / empty token        → 400 VALIDATION_ERROR { field: 'token' }
 *   - Missing / empty newPassword  → 400 VALIDATION_ERROR { field: 'newPassword' }
 *   - newPassword length ∉ [8,128] → 400 VALIDATION_ERROR { field: 'newPassword' }
 *
 * Service-layer outcomes (Requirements 1.7, 1.8):
 *   - RecoveryError 'RESET_TOKEN_INVALID' → 400 RESET_TOKEN_INVALID
 *   - RecoveryError 'VALIDATION_ERROR'    → 400 VALIDATION_ERROR (with details)
 *   - Unexpected error                    → 500 INTERNAL_ERROR
 *
 * On success (Requirement 1.11): emit a best-effort `password_reset_completed`
 * audit entry against the userId returned by the service, then respond
 * 200 `{ success: true }`. The audit emission is wrapped in try/catch so a
 * transient audit failure does not roll back the (already-committed)
 * password update.
 *
 * Requirements: 1.5, 1.6, 1.7, 1.8, 1.9, 1.11
 */
const resetPassword = async (req, res) => {
  try {
    const body = req.body || {};
    const token = body.token;
    const newPassword = body.newPassword;

    // Requirement 1.9: missing / empty token → 400 VALIDATION_ERROR.
    if (typeof token !== 'string' || token.length === 0) {
      return res.status(400).json({
        error: 'Reset token is required',
        code: 'VALIDATION_ERROR',
        details: { field: 'token' },
        timestamp: new Date().toISOString()
      });
    }

    // Requirement 1.9: missing / empty newPassword → 400 VALIDATION_ERROR.
    if (typeof newPassword !== 'string' || newPassword.length === 0) {
      return res.status(400).json({
        error: 'New password is required',
        code: 'VALIDATION_ERROR',
        details: { field: 'newPassword' },
        timestamp: new Date().toISOString()
      });
    }

    // Requirement 1.8: newPassword length must be within [8, 128].
    if (
      newPassword.length < PASSWORD_MIN_LENGTH ||
      newPassword.length > PASSWORD_MAX_LENGTH
    ) {
      return res.status(400).json({
        error: 'New password must be between 8 and 128 characters',
        code: 'VALIDATION_ERROR',
        details: { field: 'newPassword' },
        timestamp: new Date().toISOString()
      });
    }

    let result;
    try {
      result = await passwordRecoveryService.redeem({
        rawToken: token,
        newPassword
      });
    } catch (err) {
      // RecoveryError surfaces are mapped to canonical envelopes per the
      // error-code catalogue in design.md.
      if (err && err.name === 'RecoveryError') {
        if (err.code === 'RESET_TOKEN_INVALID') {
          return res.status(400).json({
            error: err.message || 'Reset token is invalid',
            code: 'RESET_TOKEN_INVALID',
            timestamp: new Date().toISOString()
          });
        }
        if (err.code === 'VALIDATION_ERROR') {
          return res.status(400).json({
            error: err.message || 'Validation failed',
            code: 'VALIDATION_ERROR',
            details: err.details,
            timestamp: new Date().toISOString()
          });
        }
      }
      // Anything else is a true internal failure (DB unreachable, bcrypt
      // crashed, etc.). Surface a generic 500 — never leak service internals.
      // eslint-disable-next-line no-console
      console.error(
        '[reset-password] unexpected redemption error:',
        err && err.name,
        err && err.code,
        err && err.message,
        err && err.stack
      );
      return res.status(500).json({
        error: 'Password reset failed',
        code: 'INTERNAL_ERROR',
        timestamp: new Date().toISOString()
      });
    }

    // Best-effort audit on success (Requirement 1.11). The password update
    // is already committed; an audit failure here MUST NOT roll back the
    // user-visible state change, so the call is wrapped in try/catch.
    try {
      if (result && result.userId) {
        await auditLogger.log({
          userId: result.userId,
          actionType: 'password_reset_completed',
          resourceType: 'user',
          resourceId: result.userId,
          outcome: 'success',
          details: {}
        });
      }
    } catch (_auditErr) {
      // Never block the response on audit failures — see Requirement 1.6
      // ordering rationale in passwordRecovery.service.js.
    }

    return res.status(200).json({ success: true });
  } catch (_err) {
    // eslint-disable-next-line no-console
    console.error(
      '[reset-password] outer handler error:',
      _err && _err.name,
      _err && _err.message,
      _err && _err.stack
    );
    return res.status(500).json({
      error: 'Password reset failed',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString()
    });
  }
};

/**
 * POST /api/auth/mfa/enroll
 *
 * Begin TOTP enrollment for the currently-authenticated user. The route is
 * protected by the bearer auth middleware, so `req.user.userId` is always
 * present here. The handler delegates to `mfaService.enroll`, which
 * generates a fresh 160-bit TOTP secret, derives the standards-compliant
 * `otpauth://` provisioning URI, generates exactly 10 recovery codes,
 * bcrypt-hashes them, encrypts the secret via the existing AES-256-GCM
 * service, and atomically replaces any prior pending material on the user
 * (Requirements 2.1, 2.2, 2.11).
 *
 * Note on `withAudit` (task 6.4): each MFA endpoint emits a best-effort
 * audit entry AFTER the service call instead of running through the
 * `withAudit` wrapper. The `MfaService` methods already perform their own
 * atomic state changes; wrapping with `withAudit` here would require
 * extending the service signatures to accept a Mongo session. The
 * pragmatic approach (and what the existing `forgotPassword` / `login` /
 * `register` controller paths use) is to emit `auditLogger.log` after the
 * service call, wrapped in try/catch so a transient audit failure cannot
 * roll back the (already-committed) user-document update. The audit
 * `actionType` per Requirement 2.12 is `mfa_enrolled`.
 *
 * Errors:
 *   - MfaAlreadyEnrolledError → 409 MFA_ALREADY_ENROLLED
 *   - UserNotFoundError       → 404 USER_NOT_FOUND
 *   - any other error         → 500 INTERNAL_ERROR
 *
 * Requirements: 2.1, 2.12
 */
const mfaEnroll = async (req, res) => {
  const userId = req.user && req.user.userId;
  try {
    const result = await mfaService.enroll(userId);

    // Best-effort audit emission (Requirement 2.12).
    try {
      await auditLogger.log({
        userId: String(userId),
        actionType: 'mfa_enrolled',
        resourceType: 'user',
        resourceId: String(userId),
        outcome: 'success',
        details: {}
      });
    } catch (_auditErr) {
      // Never fail the response on audit emission. The user-document update
      // is already committed; the next privileged action will still produce
      // an entry against the same chain.
    }

    return res.status(200).json({
      otpauthUri: result.otpauthUri,
      secretBase32: result.secretBase32,
      recoveryCodes: result.recoveryCodes
    });
  } catch (err) {
    if (err && err.name === 'MfaAlreadyEnrolledError') {
      return res.status(409).json({
        error: err.message || 'MFA is already enrolled',
        code: 'MFA_ALREADY_ENROLLED',
        timestamp: new Date().toISOString()
      });
    }
    if (err && err.name === 'UserNotFoundError') {
      return res.status(404).json({
        error: err.message || 'User not found',
        code: 'USER_NOT_FOUND',
        timestamp: new Date().toISOString()
      });
    }
    return res.status(500).json({
      error: 'MFA enrollment failed',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString()
    });
  }
};

/**
 * POST /api/auth/mfa/activate
 *
 * Activate a previously-enrolled TOTP secret by verifying a 6-digit code
 * against the user's pending TotpSecret. The route is protected by the
 * bearer auth middleware. The handler delegates to `mfaService.activate`
 * which:
 *
 *   1. Loads the user, requires `mfaPendingActivation === true`.
 *   2. Decrypts the persisted TOTP secret triple.
 *   3. Verifies the supplied `code` with `verifyTotp` (`step: 30`,
 *      `window: 1`).
 *   4. Atomically promotes the user from pending → enabled (sets
 *      `mfaEnabled = true`, clears `mfaPendingActivation`).
 *
 * Best-effort audit emission post-success uses `actionType: 'mfa_activated'`
 * (Requirement 2.12).
 *
 * Errors:
 *   - MfaNotPendingError    → 409 MFA_NOT_PENDING
 *   - MfaCodeInvalidError   → 400 MFA_CODE_INVALID
 *   - UserNotFoundError     → 404 USER_NOT_FOUND
 *   - any other error       → 500 INTERNAL_ERROR
 *
 * Requirements: 2.3, 2.12
 */
const mfaActivate = async (req, res) => {
  const userId = req.user && req.user.userId;
  const code = req.body && req.body.code;
  try {
    await mfaService.activate(userId, code);

    try {
      await auditLogger.log({
        userId: String(userId),
        actionType: 'mfa_activated',
        resourceType: 'user',
        resourceId: String(userId),
        outcome: 'success',
        details: {}
      });
    } catch (_auditErr) {
      // Audit is best-effort; the activate write has already committed.
    }

    return res.status(200).json({ success: true });
  } catch (err) {
    if (err && err.name === 'MfaNotPendingError') {
      return res.status(409).json({
        error: err.message || 'MFA is not pending activation',
        code: 'MFA_NOT_PENDING',
        timestamp: new Date().toISOString()
      });
    }
    if (err && err.name === 'MfaCodeInvalidError') {
      return res.status(400).json({
        error: err.message || 'MFA code is invalid',
        code: 'MFA_CODE_INVALID',
        timestamp: new Date().toISOString()
      });
    }
    if (err && err.name === 'UserNotFoundError') {
      return res.status(404).json({
        error: err.message || 'User not found',
        code: 'USER_NOT_FOUND',
        timestamp: new Date().toISOString()
      });
    }
    return res.status(500).json({
      error: 'MFA activation failed',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString()
    });
  }
};

/**
 * POST /api/auth/mfa/verify
 *
 * Exchange a server-issued MFA challenge token (returned by `/auth/login`
 * when the user has MFA enabled) for access + refresh tokens. The route
 * is intentionally PUBLIC: there is no `auth` middleware in front of it
 * because the challenge token IS the auth — it carries a signed `userId`
 * claim plus a `purpose: 'mfa_challenge'` claim and is single-use.
 *
 * Flow (Requirement 2.5):
 *
 *   1. Delegate to `mfaService.verify({ challengeToken, code })`. The
 *      service verifies the JWT signature/expiry/purpose, blocks replay
 *      via the consumed-jti LRU, then attempts TOTP first followed by
 *      bcrypt-comparing the supplied code against each recovery-code
 *      hash. On match it pulls the matched hash from the user's array.
 *   2. Load the user (the service already verified existence) so the
 *      response payload mirrors the existing `login` shape and can carry
 *      the `mustChangePassword` claim into the access token when the
 *      user is flagged for forced password reset (Requirement 4.10).
 *   3. Issue access (15 min) + refresh (7 day) tokens with a fresh 128-bit
 *      `jti` claim (Requirement 3.2) and call
 *      `sessionService.recordIssuedJti({ jti, userId, expiresAt })` so the
 *      jti is tracked for future logout-all / privileged revocation flows.
 *   4. Emit a best-effort `mfa_verified` audit entry with `outcome:
 *      'success'` (Requirement 2.12).
 *   5. Respond 200 with the same body shape as `login`:
 *      `{ accessToken, refreshToken, user, recoveryCodesExhausted }`.
 *      `recoveryCodesExhausted` is the boolean returned by the service —
 *      the frontend uses it to surface a "you have used your last recovery
 *      code" banner (Requirement 2.6).
 *
 * Errors:
 *   - MfaChallengeInvalidError (code MFA_CHALLENGE_INVALID|MFA_CHALLENGE_REPLAY)
 *                                  → 401 with the err.code
 *   - MfaChallengeFailedError      → 401 MFA_CHALLENGE_FAILED
 *   - any other error              → 500 INTERNAL_ERROR
 *
 * Requirements: 2.5, 2.12, 3.2, 4.10
 */
const mfaVerify = async (req, res) => {
  const body = req.body || {};
  const challengeToken = body.challengeToken;
  const code = body.code;

  let verifyResult;
  try {
    verifyResult = await mfaService.verify({ challengeToken, code });
  } catch (err) {
    if (err && err.name === 'MfaChallengeInvalidError') {
      // The service uses two distinct codes — `MFA_CHALLENGE_INVALID` for
      // signature/expiry/wrong-purpose and `MFA_CHALLENGE_REPLAY` for a
      // previously-consumed challenge — and both are HTTP 401. Surface the
      // service's code unchanged so the client and audit trail can tell
      // them apart.
      return res.status(401).json({
        error: err.message || 'MFA challenge is invalid',
        code: err.code || 'MFA_CHALLENGE_INVALID',
        timestamp: new Date().toISOString()
      });
    }
    if (err && err.name === 'MfaChallengeFailedError') {
      return res.status(401).json({
        error: err.message || 'MFA verification failed',
        code: 'MFA_CHALLENGE_FAILED',
        timestamp: new Date().toISOString()
      });
    }
    return res.status(500).json({
      error: 'MFA verification failed',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString()
    });
  }

  // Load the user so we can build the standard `login`-shaped response and
  // stamp the `mustChangePassword` claim onto the access token. The service
  // has already verified existence, but a user delete between the service
  // call and this lookup is conceivable — surface a 401 in that case so the
  // client behaviour matches the "challenge invalid" path rather than
  // leaking a 404.
  let user;
  try {
    user = await User.findById(verifyResult.userId);
  } catch (_lookupErr) {
    return res.status(500).json({
      error: 'MFA verification failed',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString()
    });
  }
  if (!user) {
    return res.status(401).json({
      error: 'MFA challenge is invalid',
      code: 'MFA_CHALLENGE_INVALID',
      timestamp: new Date().toISOString()
    });
  }

  // Issue access + refresh tokens with a fresh 128-bit jti (Req. 3.2). The
  // claim shape matches the existing `login` handler so downstream
  // middleware (refresh, logout, idle-timer) treats post-MFA tokens
  // identically to non-MFA tokens.
  const jti = crypto.randomBytes(16).toString('hex');
  const refreshTokenExpiresAt = computeRefreshTokenExpiresAt();

  const accessTokenPayload = {
    userId: user._id,
    email: user.email,
    role: user.role
  };
  if (user.mustChangePassword === true) {
    accessTokenPayload.mustChangePassword = true;
  }

  const accessToken = jwt.sign(
    accessTokenPayload,
    appConfig.jwtSecret,
    { expiresIn: appConfig.jwtExpiresIn }
  );

  const refreshToken = jwt.sign(
    {
      userId: user._id,
      type: 'refresh',
      jti
    },
    appConfig.jwtRefreshSecret,
    { expiresIn: appConfig.jwtRefreshExpiresIn }
  );

  // Register the issued jti so SessionService can enumerate it on
  // logout-all / privileged revocation flows (Requirement 3.5 / 3.6).
  try {
    sessionService.recordIssuedJti({
      jti,
      userId: user._id,
      expiresAt: refreshTokenExpiresAt
    });
  } catch (_registryErr) {
    // The registry is best-effort (Requirement 3.14 keeps the in-memory
    // set as the primary backstop) — never fail the response on a registry
    // hiccup.
  }

  // Best-effort audit emission (Requirement 2.12).
  try {
    await auditLogger.log({
      userId: String(user._id),
      actionType: 'mfa_verified',
      resourceType: 'user',
      resourceId: String(user._id),
      outcome: 'success',
      details: {}
    });
  } catch (_auditErr) {
    // Audit is best-effort; the tokens have already been issued.
  }

  return res.status(200).json({
    accessToken,
    refreshToken,
    user: {
      id: user._id,
      email: user.email,
      role: user.role,
      firstName: user.firstName,
      lastName: user.lastName
    },
    recoveryCodesExhausted: Boolean(verifyResult.recoveryCodesExhausted)
  });
};

/**
 * POST /api/auth/mfa/disable
 *
 * Disable MFA for the currently-authenticated user. The route is protected
 * by the bearer auth middleware. The handler delegates to
 * `mfaService.disable`, which:
 *
 *   1. Loads the user, requires `mfaEnabled === true`.
 *   2. Rejects with `MFA_ENROLLMENT_REQUIRED` (403) BEFORE any code
 *      verification when the user's role is in
 *      `appConfig.mfaRequiredRoles` — Requirements 2.8 / 2.9 / task 5.10.
 *   3. Verifies the supplied `code` as either a TOTP (`step: 30`,
 *      `window: 1`) or a recovery code (bcrypt compare against
 *      `recoveryCodeHashes`).
 *   4. Atomically clears all MFA fields and revokes every refresh-token
 *      `jti` belonging to the user with reason `mfa_reset`.
 *
 * Best-effort audit emission post-success uses `actionType: 'mfa_disabled'`
 * (Requirement 2.12).
 *
 * Errors:
 *   - MfaNotEnabledError           → 409 MFA_NOT_ENABLED
 *   - MfaEnrollmentRequiredError   → 403 MFA_ENROLLMENT_REQUIRED
 *   - MfaChallengeFailedError      → 401 MFA_CHALLENGE_FAILED
 *   - UserNotFoundError            → 404 USER_NOT_FOUND
 *   - any other error              → 500 INTERNAL_ERROR
 *
 * Requirements: 2.8, 2.12
 */
const mfaDisable = async (req, res) => {
  const userId = req.user && req.user.userId;
  const code = req.body && req.body.code;
  try {
    await mfaService.disable(userId, code);

    try {
      await auditLogger.log({
        userId: String(userId),
        actionType: 'mfa_disabled',
        resourceType: 'user',
        resourceId: String(userId),
        outcome: 'success',
        details: {}
      });
    } catch (_auditErr) {
      // Audit is best-effort; the disable write has already committed.
    }

    return res.status(200).json({ success: true });
  } catch (err) {
    if (err && err.name === 'MfaNotEnabledError') {
      return res.status(409).json({
        error: err.message || 'MFA is not enabled',
        code: 'MFA_NOT_ENABLED',
        timestamp: new Date().toISOString()
      });
    }
    if (err && err.name === 'MfaEnrollmentRequiredError') {
      return res.status(403).json({
        error: err.message || 'MFA enrollment is required for this user',
        code: 'MFA_ENROLLMENT_REQUIRED',
        timestamp: new Date().toISOString()
      });
    }
    if (err && err.name === 'MfaChallengeFailedError') {
      return res.status(401).json({
        error: err.message || 'MFA verification failed',
        code: 'MFA_CHALLENGE_FAILED',
        timestamp: new Date().toISOString()
      });
    }
    if (err && err.name === 'UserNotFoundError') {
      return res.status(404).json({
        error: err.message || 'User not found',
        code: 'USER_NOT_FOUND',
        timestamp: new Date().toISOString()
      });
    }
    return res.status(500).json({
      error: 'MFA disable failed',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString()
    });
  }
};

/**
 * POST /api/auth/change-password
 *
 * Allow an authenticated user to change their password by presenting their
 * current password. The route is protected by the bearer `auth` middleware,
 * so `req.user.userId` is always present here.
 *
 * Flow (Requirement 4.10):
 *   1. Read `currentPassword` and `newPassword` from the request body.
 *   2. Validate both are non-empty strings → 400 VALIDATION_ERROR otherwise.
 *   3. Validate `8 <= newPassword.length <= 128` → 400 VALIDATION_ERROR
 *      with `details.field = 'newPassword'` otherwise.
 *   4. Load the user via `User.findById(req.user.userId)`. If absent →
 *      401 INVALID_CREDENTIALS (we deliberately do not surface the missing
 *      user as a 404, so a delete between the auth-middleware lookup and
 *      this handler does not leak account state).
 *   5. `bcrypt.compare(currentPassword, user.passwordHash)`. On mismatch →
 *      401 INVALID_CREDENTIALS, no state change.
 *   6. On success: bcrypt-hash `newPassword` (cost 12), update
 *      `passwordHash` AND clear `mustChangePassword` in a single
 *      `User.updateOne` call so the change-of-flags is atomic with the
 *      hash update. Respond 200 `{ success: true }`.
 *
 * Atomicity invariant:
 *   Under no error condition above is `mustChangePassword` cleared. Both
 *   field updates happen in the same `$set` — there is no path that clears
 *   the flag without also persisting the new password hash.
 *
 * Note on audit: the design's audit catalogue does not include a generic
 * `password_changed` actionType (only `password_reset_*` and
 * `force_password_reset`). Per the task brief, the audit emission is
 * deliberately skipped here — change-password by the account owner with
 * the current password is treated as a user-driven account hygiene action
 * and is not separately audited.
 *
 * Errors:
 *   - missing/empty currentPassword          → 400 VALIDATION_ERROR
 *   - missing/empty newPassword              → 400 VALIDATION_ERROR
 *   - newPassword length ∉ [8,128]           → 400 VALIDATION_ERROR
 *   - user not found                         → 401 INVALID_CREDENTIALS
 *   - currentPassword mismatch               → 401 INVALID_CREDENTIALS
 *   - any other error                        → 500 INTERNAL_ERROR
 *
 * Requirements: 4.10
 */
const changePassword = async (req, res) => {
  try {
    const body = req.body || {};
    const currentPassword = body.currentPassword;
    const newPassword = body.newPassword;
    const userId = req.user && req.user.userId;

    // Validate currentPassword is a non-empty string.
    if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
      return res.status(400).json({
        error: 'Current password is required',
        code: 'VALIDATION_ERROR',
        details: { field: 'currentPassword' },
        timestamp: new Date().toISOString()
      });
    }

    // Validate newPassword is a non-empty string.
    if (typeof newPassword !== 'string' || newPassword.length === 0) {
      return res.status(400).json({
        error: 'New password is required',
        code: 'VALIDATION_ERROR',
        details: { field: 'newPassword' },
        timestamp: new Date().toISOString()
      });
    }

    // Validate newPassword length is within [8, 128].
    if (
      newPassword.length < PASSWORD_MIN_LENGTH ||
      newPassword.length > PASSWORD_MAX_LENGTH
    ) {
      return res.status(400).json({
        error: 'New password must be between 8 and 128 characters',
        code: 'VALIDATION_ERROR',
        details: { field: 'newPassword' },
        timestamp: new Date().toISOString()
      });
    }

    // Load the user. A missing user surfaces as INVALID_CREDENTIALS so the
    // response does not leak account state if the user was deleted between
    // the auth middleware's lookup and this handler.
    const user = await User.findById(userId);
    if (!user) {
      return res.status(401).json({
        error: 'Invalid current password',
        code: 'INVALID_CREDENTIALS',
        timestamp: new Date().toISOString()
      });
    }

    // Verify currentPassword. On mismatch we do NOT clear
    // `mustChangePassword` and we do NOT modify any user fields — the
    // atomicity invariant requires that the flag only clears on the
    // success path.
    const currentPasswordValid = await bcrypt.compare(
      currentPassword,
      user.passwordHash
    );
    if (!currentPasswordValid) {
      return res.status(401).json({
        error: 'Invalid current password',
        code: 'INVALID_CREDENTIALS',
        timestamp: new Date().toISOString()
      });
    }

    // Success path: bcrypt-hash the new password (cost 12) and update the
    // hash + clear `mustChangePassword` in a single $set so the flag and
    // the hash update are atomic with respect to each other.
    const newHash = await bcrypt.hash(newPassword, 12);

    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          passwordHash: newHash,
          mustChangePassword: false,
          updatedAt: new Date()
        }
      }
    );

    return res.status(200).json({ success: true });
  } catch (_err) {
    return res.status(500).json({
      error: 'Password change failed',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString()
    });
  }
};

// ---------------------------------------------------------------------------
// Self-service profile endpoints (GET /api/auth/me, PATCH /api/auth/me)
// ---------------------------------------------------------------------------

/**
 * Maximum data-URL size we accept for avatars. The User document already
 * carries credential and MFA material; we keep the avatar bound to a
 * reasonable cap so a single document never balloons past Mongo's 16 MB
 * BSON limit. Compressed JPEGs at this cap render comfortably at 256x256
 * which is the size used in the UI.
 */
const AVATAR_MAX_BYTES = 1 * 1024 * 1024; // 1 MB

/**
 * Whitelisted fields a user can update on their own profile via
 * PATCH /api/auth/me. `email` and `role` are NOT here on purpose:
 *   - `email` changes shift the login identity and therefore must go
 *     through the admin-driven flow with audit trail (Requirement 4.5).
 *   - `role` changes are admin-only by design (Requirement 4.2).
 */
const SELF_EDITABLE_FIELDS = [
  'firstName',
  'lastName',
  'phone',
  'dateOfBirth',
  'avatarDataUrl',
  'bio'
];

/**
 * Apply field-level validation to a self-service profile patch. Returns
 * `{ patch, errors }` — `errors` is empty on success, otherwise a single
 * validation error envelope describing the first offending field.
 *
 * @param {object} body raw request body
 */
function validateProfilePatch(body) {
  const patch = {};
  const errors = [];

  if (Object.prototype.hasOwnProperty.call(body, 'firstName')) {
    const v = body.firstName;
    if (typeof v !== 'string' || v.trim().length === 0 || v.length > 80) {
      errors.push({ field: 'firstName', message: 'First name must be 1-80 characters.' });
    } else {
      patch.firstName = v.trim();
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'lastName')) {
    const v = body.lastName;
    if (typeof v !== 'string' || v.trim().length === 0 || v.length > 80) {
      errors.push({ field: 'lastName', message: 'Last name must be 1-80 characters.' });
    } else {
      patch.lastName = v.trim();
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'phone')) {
    const v = body.phone;
    if (v === null || v === '') {
      patch.phone = null;
    } else if (typeof v !== 'string' || v.length > 40) {
      errors.push({ field: 'phone', message: 'Phone must be 0-40 characters.' });
    } else {
      patch.phone = v.trim();
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'dateOfBirth')) {
    const v = body.dateOfBirth;
    if (v === null || v === '') {
      patch.dateOfBirth = null;
    } else if (typeof v !== 'string') {
      errors.push({ field: 'dateOfBirth', message: 'Date of birth must be an ISO date string.' });
    } else {
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) {
        errors.push({ field: 'dateOfBirth', message: 'Date of birth must be a valid date.' });
      } else if (d.getTime() > Date.now()) {
        errors.push({ field: 'dateOfBirth', message: 'Date of birth cannot be in the future.' });
      } else {
        patch.dateOfBirth = d;
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'avatarDataUrl')) {
    const v = body.avatarDataUrl;
    if (v === null || v === '') {
      patch.avatarDataUrl = null;
    } else if (typeof v !== 'string') {
      errors.push({ field: 'avatarDataUrl', message: 'Avatar must be a data URL string.' });
    } else if (!/^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(v)) {
      errors.push({ field: 'avatarDataUrl', message: 'Avatar must be a base64-encoded PNG, JPEG, GIF, or WebP data URL.' });
    } else if (v.length > AVATAR_MAX_BYTES) {
      // Approximate byte cap — a base64 string is ~33% larger than the
      // underlying binary, so 1 MB of string is roughly 750 KB of image.
      errors.push({ field: 'avatarDataUrl', message: 'Avatar exceeds the 1 MB size limit.' });
    } else {
      patch.avatarDataUrl = v;
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'bio')) {
    const v = body.bio;
    if (v === null || v === '') {
      patch.bio = null;
    } else if (typeof v !== 'string' || v.length > 500) {
      errors.push({ field: 'bio', message: 'Bio must be 0-500 characters.' });
    } else {
      patch.bio = v.trim();
    }
  }

  return { patch, errors };
}

/**
 * GET /api/auth/me
 *
 * Return the currently-authenticated user's profile. The bearer auth
 * middleware has already populated `req.user.userId`. Sensitive fields
 * (passwordHash, MFA secret triple, recovery code hashes) are stripped by
 * the User schema's `toJSON` method.
 */
const getMe = async (req, res) => {
  try {
    const userId = req.user && req.user.userId;
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        error: 'User not found',
        code: 'USER_NOT_FOUND',
        timestamp: new Date().toISOString()
      });
    }
    return res.status(200).json({ user: user.toJSON() });
  } catch (_err) {
    return res.status(500).json({
      error: 'Failed to load profile',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString()
    });
  }
};

/**
 * PATCH /api/auth/me
 *
 * Apply a partial update to the currently-authenticated user's own
 * profile. Only the whitelisted fields are accepted; anything else is
 * ignored. Validation errors return 400 VALIDATION_ERROR with the
 * offending field. Empty patches are no-ops that return the unchanged
 * user.
 *
 * Audit emission is best-effort — a transient audit failure does not roll
 * back the (already-committed) profile change.
 */
const updateMe = async (req, res) => {
  try {
    const userId = req.user && req.user.userId;
    const { patch, errors } = validateProfilePatch(req.body || {});

    if (errors.length > 0) {
      const first = errors[0];
      return res.status(400).json({
        error: first.message,
        code: 'VALIDATION_ERROR',
        details: { field: first.field },
        timestamp: new Date().toISOString()
      });
    }

    if (Object.keys(patch).length === 0) {
      // No-op patch — return the current user document unchanged.
      const current = await User.findById(userId);
      if (!current) {
        return res.status(404).json({
          error: 'User not found',
          code: 'USER_NOT_FOUND',
          timestamp: new Date().toISOString()
        });
      }
      return res.status(200).json({ user: current.toJSON() });
    }

    const updated = await User.findOneAndUpdate(
      { _id: userId },
      { $set: patch },
      { new: true, runValidators: true }
    );
    if (!updated) {
      return res.status(404).json({
        error: 'User not found',
        code: 'USER_NOT_FOUND',
        timestamp: new Date().toISOString()
      });
    }

    // Best-effort audit emission. Mirrors the pattern used by other
    // controller surfaces — a transient audit failure cannot roll back
    // the user-visible state change.
    try {
      await auditLogger.log({
        userId: String(userId),
        actionType: 'user_updated',
        resourceType: 'user',
        resourceId: String(userId),
        outcome: 'success',
        details: { fields: Object.keys(patch) }
      });
    } catch (_auditErr) {
      // intentionally swallowed
    }

    return res.status(200).json({ user: updated.toJSON() });
  } catch (_err) {
    return res.status(500).json({
      error: 'Failed to update profile',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString()
    });
  }
};

// Export for testing purposes
const _getInvalidatedTokens = () => invalidatedTokens;

module.exports = {
  register,
  login,
  refresh,
  logout,
  logoutAll,
  forgotPassword,
  resetPassword,
  mfaEnroll,
  mfaActivate,
  mfaVerify,
  mfaDisable,
  changePassword,
  getMe,
  updateMe,
  _getInvalidatedTokens
};
