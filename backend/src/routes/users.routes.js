/**
 * Users Routes (task 10.1)
 *
 * Admin-only user management surface. Every route is protected by the
 * bearer `auth` middleware AND by the `rbac({ permissions: ['manage_users'] })`
 * middleware, so:
 *
 *   - The caller must present a valid (non-expired, non-disabled) bearer
 *     token. `auth.middleware` populates `req.user.userId` and re-checks
 *     `User.isDisabled` on every request (Requirement 4.7).
 *
 *   - The caller's role must carry the `manage_users` permission. The
 *     `PERMISSION_MATRIX` in `rbac.middleware` grants `manage_users` to
 *     the `admin` role only; investigators and reviewers receive HTTP 403
 *     `FORBIDDEN` (Requirement 4.2).
 *
 * Routes:
 *
 *   GET    /                         → listUsers
 *   GET    /stats/overview           → getOverviewStats
 *   GET    /stats/recent-audit       → getRecentAuditEvents
 *   POST   /                         → createUser
 *   PATCH  /:id                      → updateUser
 *   POST   /:id/mfa/reset            → resetMfa
 *   POST   /:id/force-password-reset → forcePasswordReset
 *   POST   /:id/sessions/terminate   → terminateSessions
 *
 * Mounted at `/api/users` by the parent application module.
 *
 * Requirements: 4.2, 4.12, 4.14
 */

'use strict';

const express = require('express');
const router = express.Router();

const auth = require('../middleware/auth.middleware');
const rbac = require('../middleware/rbac.middleware');
const usersController = require('../controllers/users.controller');

// Single middleware chain reused on every route below. The chain order is
// `auth` first (so `req.user` is populated) then `rbac` (which reads
// `req.user.role`). Order matters: an unauthenticated request must short-
// circuit at `auth` with 401 rather than reach `rbac` and surface 403.
const adminGuard = [auth, rbac({ permissions: ['manage_users'] })];

// GET /api/users — list users with optional filters and pagination.
router.get('/', adminGuard, usersController.listUsers);

// GET /api/users/stats/overview — KPI counts for the admin overview page.
router.get('/stats/overview', adminGuard, usersController.getOverviewStats);

// GET /api/users/stats/recent-audit — recent audit log entries for the
// admin overview live-feed panel. Accepts an optional `?limit=N` query
// parameter (default 10, capped at 50).
router.get(
  '/stats/recent-audit',
  adminGuard,
  usersController.getRecentAuditEvents
);

// POST /api/users — create a user via the admin onboarding flow.
router.post('/', adminGuard, usersController.createUser);

// PATCH /api/users/:id — apply a partial admin-driven update.
router.patch('/:id', adminGuard, usersController.updateUser);

// POST /api/users/:id/mfa/reset — admin-driven MFA reset.
router.post('/:id/mfa/reset', adminGuard, usersController.resetMfa);

// POST /api/users/:id/force-password-reset — admin-driven force password reset.
router.post(
  '/:id/force-password-reset',
  adminGuard,
  usersController.forcePasswordReset
);

// POST /api/users/:id/sessions/terminate — admin-driven session termination.
router.post(
  '/:id/sessions/terminate',
  adminGuard,
  usersController.terminateSessions
);

module.exports = router;
