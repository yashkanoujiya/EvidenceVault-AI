/**
 * Authentication Routes
 * Defines routes for user authentication operations.
 */

const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const auth = require('../middleware/auth.middleware');
const {
  forgotPasswordRateLimit,
  resetPasswordRateLimit
} = require('../middleware/rateLimit.middleware');

// POST /api/auth/register - Register a new user
router.post('/register', authController.register);

// POST /api/auth/login - Authenticate user and issue tokens
router.post('/login', authController.login);

// POST /api/auth/refresh - Refresh access token
router.post('/refresh', authController.refresh);

// POST /api/auth/logout - Invalidate refresh token
router.post('/logout', authController.logout);

// POST /api/auth/logout-all - Revoke every known refresh-token jti for the
// currently-authenticated user (Requirement 3.5). The route requires bearer
// auth so `req.user.userId` is the actor whose sessions are being revoked.
router.post('/logout-all', auth, authController.logoutAll);

// POST /api/auth/forgot-password - Issue a single-use password recovery link.
// Per-IP rate limiter (5 req / 15-min rolling window) precedes the controller
// so abusive callers are rejected with 429 RATE_LIMITED before the service
// is reached (Requirement 1.10).
router.post(
  '/forgot-password',
  forgotPasswordRateLimit,
  authController.forgotPassword
);

// POST /api/auth/reset-password - Redeem a recovery token and set a new
// password. Per-IP rate limiter (10 req / 15-min rolling window) precedes
// the controller for the same reason as above (Requirement 1.10).
router.post(
  '/reset-password',
  resetPasswordRateLimit,
  authController.resetPassword
);

// ---------------------------------------------------------------------------
// MFA endpoints (task 6.4 / Requirements 2.1, 2.3, 2.5, 2.8, 2.12).
//
// Three of the four endpoints sit behind the bearer `auth` middleware: the
// caller must already be authenticated to enroll, activate, or disable
// MFA on their own account. The exception is `/mfa/verify`, which is
// PUBLIC because the challenge token issued by `/auth/login` IS the auth —
// it carries the signed `userId` claim plus a `purpose: 'mfa_challenge'`
// claim and is single-use.
// ---------------------------------------------------------------------------

// POST /api/auth/mfa/enroll - Begin TOTP enrollment.
router.post('/mfa/enroll', auth, authController.mfaEnroll);

// POST /api/auth/mfa/activate - Activate a previously-enrolled secret.
router.post('/mfa/activate', auth, authController.mfaActivate);

// POST /api/auth/mfa/verify - Exchange an MFA challenge for tokens. NO
// auth middleware — the challenge token is the auth (see header above).
router.post('/mfa/verify', authController.mfaVerify);

// POST /api/auth/mfa/disable - Disable MFA for the current user.
router.post('/mfa/disable', auth, authController.mfaDisable);

// ---------------------------------------------------------------------------
// POST /api/auth/change-password (task 6.8 / Requirement 4.10)
//
// Allow an authenticated user to change their password by presenting their
// current password. The route is protected by the bearer `auth` middleware:
// the handler reads `req.user.userId`, verifies the current password against
// `user.passwordHash`, and on success bcrypt-hashes the new password (cost
// 12) and clears `mustChangePassword`. Under no error condition is
// `mustChangePassword` cleared.
// ---------------------------------------------------------------------------
router.post('/change-password', auth, authController.changePassword);

// ---------------------------------------------------------------------------
// Self-service profile (GET /api/auth/me, PATCH /api/auth/me)
//
// Both routes sit behind bearer auth so `req.user.userId` is the resource
// owner. The PATCH only accepts a whitelist of fields; email, role, MFA
// state, and account-disabled state require admin paths.
// ---------------------------------------------------------------------------
router.get('/me', auth, authController.getMe);
router.patch('/me', auth, authController.updateMe);

module.exports = router;
