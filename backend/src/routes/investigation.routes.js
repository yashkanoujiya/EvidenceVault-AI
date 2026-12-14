/**
 * Investigation Routes
 * Defines routes for investigation management operations.
 * All routes are protected by auth and RBAC middleware.
 *
 * Requirements: 4.4
 */

const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const rbac = require('../middleware/rbac.middleware');
const investigationController = require('../controllers/investigation.controller');

// POST /api/investigations - Create investigation (investigator/admin only)
router.post(
  '/',
  authMiddleware,
  rbac({ roles: ['investigator', 'admin'] }),
  investigationController.create
);

// GET /api/investigations - List investigations (filtered by team membership)
router.get(
  '/',
  authMiddleware,
  rbac({ roles: ['investigator', 'admin', 'reviewer'] }),
  investigationController.list
);

// GET /api/investigations/:id - Get investigation with associated evidence
router.get(
  '/:id',
  authMiddleware,
  rbac({ roles: ['investigator', 'admin', 'reviewer'] }),
  investigationController.getById
);

// PUT /api/investigations/:id - Update investigation details/status
router.put(
  '/:id',
  authMiddleware,
  rbac({ roles: ['investigator', 'admin'] }),
  investigationController.update
);

// DELETE /api/investigations/:id - Archive investigation (admin only)
router.delete(
  '/:id',
  authMiddleware,
  rbac({ roles: ['admin'] }),
  investigationController.archive
);

// POST /api/investigations/:id/team - Assign team member with role
router.post(
  '/:id/team',
  authMiddleware,
  rbac({ roles: ['investigator', 'admin'] }),
  investigationController.assignTeamMember
);

module.exports = router;
