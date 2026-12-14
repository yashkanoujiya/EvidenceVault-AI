/**
 * Blockchain Controller
 * Handles blockchain registration, verification, and proof retrieval endpoints.
 *
 * Requirements: 5.2, 5.3, 5.5, 7.3, 7.4
 */

const Evidence = require('../models/Evidence');
const IntegrityProof = require('../models/IntegrityProof');
const auditLogger = require('../middleware/audit.logger');
const blockchainService = require('../blockchain/blockchain.service');

/**
 * POST /api/blockchain/register
 * Register evidence hash on-chain.
 * Expects: { evidenceId, hash }
 * Returns: { txHash, blockNumber, timestamp }
 */
const register = async (req, res) => {
  try {
    const { evidenceId, hash } = req.body;

    // Input validation
    if (!evidenceId) {
      return res.status(400).json({
        error: 'evidenceId is required',
        code: 'VALIDATION_ERROR'
      });
    }

    if (!hash) {
      return res.status(400).json({
        error: 'hash is required',
        code: 'VALIDATION_ERROR'
      });
    }

    // Validate hash format (64 hex characters for SHA-256)
    const hashHex = hash.replace(/^0x/, '');
    if (!/^[a-fA-F0-9]{64}$/.test(hashHex)) {
      return res.status(400).json({
        error: 'Invalid hash format. Expected a 64-character hex string (SHA-256)',
        code: 'VALIDATION_ERROR'
      });
    }

    // Verify evidence exists
    const evidence = await Evidence.findById(evidenceId);
    if (!evidence) {
      return res.status(404).json({
        error: 'Evidence not found',
        code: 'NOT_FOUND'
      });
    }

    // Check if evidence already has a confirmed integrity proof
    const existingProof = await IntegrityProof.findOne({
      evidenceId,
      status: 'confirmed'
    });
    if (existingProof) {
      return res.status(409).json({
        error: 'Evidence already has a confirmed integrity proof registered on-chain',
        code: 'DUPLICATE_REGISTRATION',
        details: {
          txHash: existingProof.txHash,
          registeredAt: existingProof.registeredAt
        }
      });
    }

    // Register hash on blockchain
    const result = await blockchainService.register(evidenceId, hashHex);

    // Save integrity proof to database
    const integrityProof = await IntegrityProof.findOneAndUpdate(
      { evidenceId },
      {
        evidenceId,
        sha256Hash: hashHex,
        txHash: result.txHash,
        blockNumber: result.blockNumber,
        registeredAt: result.timestamp,
        status: 'confirmed'
      },
      { upsert: true, new: true }
    );

    // Update evidence status to verified
    evidence.status = 'verified';
    await evidence.save();

    // Log successful registration to audit trail
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'register',
        resourceType: 'evidence',
        resourceId: evidenceId.toString(),
        outcome: 'success',
        details: { txHash: result.txHash, blockNumber: result.blockNumber, hash: hashHex }
      });
    } catch (auditError) {
      console.error('Audit log failed (blockchain register success):', auditError.message);
    }

    return res.status(201).json({
      txHash: result.txHash,
      blockNumber: result.blockNumber,
      timestamp: result.timestamp,
      evidenceId,
      status: 'confirmed'
    });
  } catch (error) {
    // Log failed registration
    try {
      await auditLogger.log({
        userId: req.user ? req.user.userId.toString() : 'system',
        actionType: 'register',
        resourceType: 'evidence',
        resourceId: req.body ? req.body.evidenceId || null : null,
        outcome: 'failure',
        details: { reason: error.message }
      });
    } catch (auditError) {
      console.error('Audit log failed (blockchain register failure):', auditError.message);
    }

    if (error.name === 'CastError') {
      return res.status(400).json({
        error: 'Invalid evidence ID format',
        code: 'VALIDATION_ERROR'
      });
    }

    // Handle blockchain unavailability
    if (error.code === 'NETWORK_ERROR' || error.code === 'SERVER_ERROR' || error.message.includes('could not detect network')) {
      return res.status(503).json({
        error: 'Blockchain network unavailable',
        code: 'BLOCKCHAIN_UNAVAILABLE',
        details: { message: 'The blockchain network is currently unreachable. Please retry later.' }
      });
    }

    return res.status(500).json({
      error: 'Blockchain registration failed',
      code: 'INTERNAL_ERROR',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * POST /api/blockchain/verify
 * Verify evidence integrity against on-chain proof.
 * Expects: { evidenceId }
 * Returns: { verified, timestamp, details }
 */
const verify = async (req, res) => {
  try {
    const { evidenceId } = req.body;

    // Input validation
    if (!evidenceId) {
      return res.status(400).json({
        error: 'evidenceId is required',
        code: 'VALIDATION_ERROR'
      });
    }

    // Verify evidence exists
    const evidence = await Evidence.findById(evidenceId);
    if (!evidence) {
      return res.status(404).json({
        error: 'Evidence not found',
        code: 'NOT_FOUND'
      });
    }

    // Check that an integrity proof exists for this evidence
    const integrityProof = await IntegrityProof.findOne({ evidenceId });
    if (!integrityProof) {
      return res.status(404).json({
        error: 'No integrity proof found for this evidence. Evidence must be registered on-chain first.',
        code: 'PROOF_NOT_FOUND'
      });
    }

    // Use the stored hash from the evidence record as the current hash
    const currentHash = evidence.sha256Hash;

    // Verify against blockchain
    const result = await blockchainService.verify(evidenceId, currentHash);
    const verified = result.matched !== undefined ? result.matched : result.verified;

    // Log verification to audit trail
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'verify',
        resourceType: 'evidence',
        resourceId: evidenceId.toString(),
        outcome: 'success',
        details: { verified, currentHash, onChainTimestamp: result.timestamp }
      });
    } catch (auditError) {
      console.error('Audit log failed (blockchain verify success):', auditError.message);
    }

    // If tampered, log the discrepancy
    if (!verified) {
      try {
        await auditLogger.log({
          userId: req.user.userId.toString(),
          actionType: 'tamper_detected',
          resourceType: 'evidence',
          resourceId: evidenceId.toString(),
          outcome: 'failure',
          details: {
            expectedHash: integrityProof.sha256Hash,
            computedHash: currentHash,
            verificationTimestamp: new Date().toISOString()
          }
        });
      } catch (auditError) {
        console.error('Audit log failed (tamper detected):', auditError.message);
      }
    }

    return res.status(200).json({
      evidenceId,
      verified,
      timestamp: result.timestamp,
      details: {
        currentHash,
        registeredHash: integrityProof.sha256Hash,
        txHash: integrityProof.txHash,
        blockNumber: integrityProof.blockNumber,
        registeredAt: integrityProof.registeredAt,
        status: verified ? 'verified' : 'tampered'
      }
    });
  } catch (error) {
    // Log failed verification
    try {
      await auditLogger.log({
        userId: req.user ? req.user.userId.toString() : 'system',
        actionType: 'verify',
        resourceType: 'evidence',
        resourceId: req.body ? req.body.evidenceId || null : null,
        outcome: 'failure',
        details: { reason: error.message }
      });
    } catch (auditError) {
      console.error('Audit log failed (blockchain verify failure):', auditError.message);
    }

    if (error.name === 'CastError') {
      return res.status(400).json({
        error: 'Invalid evidence ID format',
        code: 'VALIDATION_ERROR'
      });
    }

    // Handle blockchain unavailability
    if (error.code === 'NETWORK_ERROR' || error.code === 'SERVER_ERROR' || error.message.includes('could not detect network')) {
      return res.status(503).json({
        error: 'Blockchain network unavailable',
        code: 'BLOCKCHAIN_UNAVAILABLE',
        details: { message: 'The blockchain network is currently unreachable. Please retry later.' }
      });
    }

    return res.status(500).json({
      error: 'Blockchain verification failed',
      code: 'INTERNAL_ERROR',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * GET /api/blockchain/proof/:id
 * Retrieve integrity proof details for an evidence item.
 * Returns: { integrityProof }
 */
const getProof = async (req, res) => {
  try {
    const { id } = req.params;

    // Find integrity proof by evidence ID
    const integrityProof = await IntegrityProof.findOne({ evidenceId: id })
      .populate('evidenceId', 'originalFilename fileType status sha256Hash');

    if (!integrityProof) {
      return res.status(404).json({
        error: 'Integrity proof not found for this evidence',
        code: 'PROOF_NOT_FOUND'
      });
    }

    // Log access to audit trail
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'access',
        resourceType: 'evidence',
        resourceId: id.toString(),
        outcome: 'success',
        details: { action: 'view_integrity_proof', txHash: integrityProof.txHash }
      });
    } catch (auditError) {
      console.error('Audit log failed (access integrity proof):', auditError.message);
    }

    return res.status(200).json({
      integrityProof: {
        id: integrityProof._id,
        evidenceId: integrityProof.evidenceId,
        sha256Hash: integrityProof.sha256Hash,
        txHash: integrityProof.txHash,
        blockNumber: integrityProof.blockNumber,
        registeredAt: integrityProof.registeredAt,
        status: integrityProof.status
      }
    });
  } catch (error) {
    if (error.name === 'CastError') {
      return res.status(400).json({
        error: 'Invalid evidence ID format',
        code: 'VALIDATION_ERROR'
      });
    }

    return res.status(500).json({
      error: 'Failed to retrieve integrity proof',
      code: 'INTERNAL_ERROR',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

module.exports = {
  register,
  verify,
  getProof
};
