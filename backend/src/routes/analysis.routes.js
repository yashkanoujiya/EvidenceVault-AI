/**
 * Analysis Routes
 *
 * Convenience surface that mirrors `GET /api/evidence/:id/analysis`. Both
 * paths resolve through the same `evidenceController.getAnalysis` handler
 * so the response shape is identical regardless of which the frontend
 * hits — see `evidence.controller#getAnalysis` for the resolution order
 * (persisted `AIAnalysis` document first, deterministic fallback second).
 *
 * Mounted at `/api/analysis` by the parent application module.
 */

const express = require('express');
const router = express.Router();

const authMiddleware = require('../middleware/auth.middleware');
const rbac = require('../middleware/rbac.middleware');
const evidenceController = require('../controllers/evidence.controller');

/**
 * Express path params let us forward the analysis lookup straight to the
 * shared controller. The controller reads `req.params.id`, so we rename
 * the route param accordingly.
 */
router.get(
  '/:id',
  authMiddleware,
  rbac({
    permissions: [
      'upload',
      'analyze',
      'verify',
      'manage_custody',
      'read_reports',
      'view_verification'
    ]
  }),
  evidenceController.getAnalysis
);

module.exports = router;
