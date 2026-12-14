/**
 * Report Routes
 * Defines routes for court-ready report generation.
 * All routes are protected by auth and RBAC middleware.
 *
 * Requirements: 3.7
 */

const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const rbac = require('../middleware/rbac.middleware');
const reportController = require('../controllers/report.controller');

// GET /api/reports/:evidenceId - Generate court-ready report
// Accessible by investigators (who need reports for cases) and reviewers/admins (who consume reports)
router.get(
  '/:evidenceId',
  authMiddleware,
  rbac({ permissions: ['read_reports', 'verify'] }),
  reportController.getReport
);

module.exports = router;
