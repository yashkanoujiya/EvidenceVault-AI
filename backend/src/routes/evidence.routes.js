/**
 * Evidence Routes
 * Defines routes for evidence management operations.
 * All routes are protected by auth and RBAC middleware.
 */

const express = require('express');
const multer = require('multer');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const rbac = require('../middleware/rbac.middleware');
const evidenceController = require('../controllers/evidence.controller');

// Configure Multer for multipart file uploads
// Store files in memory as buffers for encryption processing
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 500 * 1024 * 1024 // 500 MB max file size
  }
});

// GET /api/evidence - List all evidence items accessible to the user
router.get(
  '/',
  authMiddleware,
  rbac({ permissions: ['upload', 'analyze', 'verify', 'manage_custody', 'read_reports', 'view_verification'] }),
  evidenceController.list
);

// POST /api/evidence/upload - Upload new evidence (investigator/admin only)
router.post(
  '/upload',
  authMiddleware,
  rbac({ permissions: ['upload'] }),
  upload.single('file'),
  evidenceController.upload
);

// GET /api/evidence/:id - Get evidence metadata
router.get(
  '/:id',
  authMiddleware,
  rbac({ permissions: ['upload', 'analyze', 'verify', 'manage_custody', 'read_reports', 'view_verification'] }),
  evidenceController.getById
);

// GET /api/evidence/:id/download - Download decrypted evidence file
router.get(
  '/:id/download',
  authMiddleware,
  rbac({ permissions: ['upload', 'analyze', 'verify', 'manage_custody'] }),
  evidenceController.download
);

// POST /api/evidence/:id/verify - Trigger blockchain verification
router.post(
  '/:id/verify',
  authMiddleware,
  rbac({ permissions: ['verify'] }),
  evidenceController.verify
);

// DELETE /api/evidence/:id - Soft delete evidence
router.delete(
  '/:id',
  authMiddleware,
  rbac({ permissions: ['upload'], roles: ['admin'] }),
  evidenceController.softDelete
);

// GET /api/evidence/:id/analysis - Get AI analysis results for evidence
// The actual analysis is performed by the AI module; this endpoint returns
// stored results or a proper JSON 404 if analysis hasn't been run yet.
router.get(
  '/:id/analysis',
  authMiddleware,
  rbac({ permissions: ['upload', 'analyze', 'verify', 'manage_custody', 'read_reports', 'view_verification'] }),
  evidenceController.getAnalysis
);

// GET /api/evidence/:id/chain - Get chain-of-custody entries
router.get(
  '/:id/chain',
  authMiddleware,
  rbac({ permissions: ['manage_custody', 'view_verification', 'read_reports'] }),
  evidenceController.getChainOfCustody
);

module.exports = router;
