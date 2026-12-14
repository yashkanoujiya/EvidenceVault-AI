/**
 * Onboarding Routes (task 11.1)
 *
 * Routes for the onboarding state machine introduced by the
 * auth-onboarding-completion feature:
 *
 *   GET  /state                  → getOnboardingState
 *   POST /state/:step/complete   → completeOnboardingStep
 *
 * Mounted at `/api/onboarding` by the parent application module so the
 * full URLs are `/api/onboarding/state` and
 * `/api/onboarding/state/:step/complete` (Requirement 5.3).
 *
 * Both routes require a valid bearer token; the `auth` middleware
 * populates `req.user.userId` and re-checks the disabled-user gate on
 * every request. No RBAC permission gate is required because the
 * onboarding state machine is per-user — a caller may only inspect or
 * advance their OWN onboarding state, never another user's.
 */

'use strict';

const express = require('express');
const router = express.Router();

const auth = require('../middleware/auth.middleware');
const {
  getOnboardingState,
  completeOnboardingStep
} = require('../controllers/onboarding.controller');

// GET /api/onboarding/state — return the caller's onboarding state.
router.get('/state', auth, getOnboardingState);

// POST /api/onboarding/state/:step/complete — advance the caller's
// onboarding state to `:step` if and only if `:step` is the unique
// adjacent successor of their current state.
router.post('/state/:step/complete', auth, completeOnboardingStep);

module.exports = router;
