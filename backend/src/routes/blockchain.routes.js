/**
 * Blockchain Routes
 * Defines routes for blockchain registration, verification, and proof retrieval.
 * All routes are protected by auth and RBAC middleware.
 *
 * Requirements: 5.2, 5.3, 5.5
 */

const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const rbac = require('../middleware/rbac.middleware');
const blockchainController = require('../controllers/blockchain.controller');

// POST /api/blockchain/register - Register evidence hash on-chain (investigator/admin only)
router.post(
  '/register',
  authMiddleware,
  rbac({ permissions: ['verify'] }),
  blockchainController.register
);

// POST /api/blockchain/verify - Verify evidence integrity against on-chain proof
router.post(
  '/verify',
  authMiddleware,
  rbac({ permissions: ['verify', 'view_verification'] }),
  blockchainController.verify
);

// GET /api/blockchain/proof/:id - Retrieve integrity proof details
router.get(
  '/proof/:id',
  authMiddleware,
  rbac({ permissions: ['verify', 'view_verification', 'read_reports'] }),
  blockchainController.getProof
);

module.exports = router;
