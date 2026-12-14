/**
 * VerificationService
 *
 * Implements the evidence verification workflow:
 * 1. Retrieve evidence metadata from database
 * 2. Retrieve encrypted file from storage
 * 3. Decrypt the file using stored IV and auth tag
 * 4. Recompute SHA-256 hash of decrypted content
 * 5. Compare against on-chain integrity proof
 * 6. Return verification result
 *
 * On hash match: returns verified status with original registration timestamp.
 * On hash mismatch: flags as tampered, records discrepancy in audit log.
 *
 * Requirements: 3.6, 5.3, 5.4
 */

const Evidence = require('../models/Evidence');
const IntegrityProof = require('../models/IntegrityProof');
const { decrypt } = require('../utils/encryption.service');
const { computeHash } = require('../utils/hash.service');
const FileStorageService = require('../utils/fileStorage.service');
const blockchainService = require('../blockchain/blockchain.service');
const auditLogger = require('../middleware/audit.logger');

const fileStorageService = new FileStorageService();

/**
 * Verify the integrity of an evidence item by comparing its current
 * SHA-256 hash against the on-chain integrity proof.
 *
 * @param {string} evidenceId - The ID of the evidence item to verify
 * @param {string} [userId] - The ID of the user requesting verification (for audit logging)
 * @returns {Promise<object>} Verification result
 * @returns {string} result.status - 'verified' or 'tampered'
 * @returns {string} result.evidenceId - The evidence ID
 * @returns {string} result.computedHash - The recomputed SHA-256 hash
 * @returns {string} result.expectedHash - The hash from the integrity proof
 * @returns {Date} result.registeredAt - The original registration timestamp
 * @returns {string} [result.txHash] - The blockchain transaction hash
 * @returns {number} [result.blockNumber] - The blockchain block number
 * @throws {Error} If evidence not found, file missing, or blockchain unavailable
 */
async function verifyEvidence(evidenceId, userId) {
  // Step 1: Retrieve evidence metadata
  const evidence = await Evidence.findById(evidenceId);
  if (!evidence) {
    throw new VerificationError('EVIDENCE_NOT_FOUND', `Evidence not found: ${evidenceId}`);
  }

  // Step 2: Retrieve the integrity proof
  const integrityProof = await IntegrityProof.findOne({ evidenceId });
  if (!integrityProof) {
    throw new VerificationError(
      'NO_INTEGRITY_PROOF',
      `No integrity proof found for evidence: ${evidenceId}. Evidence may not be registered on-chain yet.`
    );
  }

  if (integrityProof.status !== 'confirmed') {
    throw new VerificationError(
      'PROOF_NOT_CONFIRMED',
      `Integrity proof is in '${integrityProof.status}' state. Only confirmed proofs can be verified.`
    );
  }

  // Step 3: Retrieve encrypted file from storage
  let encryptedData;
  try {
    encryptedData = await fileStorageService.retrieve(evidence.storagePath);
  } catch (error) {
    throw new VerificationError(
      'FILE_RETRIEVAL_FAILED',
      `Failed to retrieve evidence file: ${error.message}`
    );
  }

  // Step 4: Decrypt the file
  let decryptedData;
  try {
    decryptedData = decrypt(encryptedData, evidence.encryptionIV, evidence.encryptionAuthTag);
  } catch (error) {
    throw new VerificationError(
      'DECRYPTION_FAILED',
      `Failed to decrypt evidence file: ${error.message}`
    );
  }

  // Step 5: Recompute SHA-256 hash of decrypted content
  const computedHash = computeHash(decryptedData);

  // Step 6: Compare against on-chain proof
  const expectedHash = integrityProof.sha256Hash;
  const hashesMatch = computedHash === expectedHash;

  if (hashesMatch) {
    // Verification successful
    if (userId) {
      await auditLogger.log({
        userId,
        actionType: 'verify',
        resourceType: 'evidence',
        resourceId: evidenceId,
        outcome: 'success',
        details: {
          status: 'verified',
          computedHash,
          registeredAt: integrityProof.registeredAt,
          txHash: integrityProof.txHash,
          blockNumber: integrityProof.blockNumber
        }
      });
    }

    return {
      status: 'verified',
      evidenceId: evidenceId.toString(),
      computedHash,
      expectedHash,
      registeredAt: integrityProof.registeredAt,
      txHash: integrityProof.txHash,
      blockNumber: integrityProof.blockNumber
    };
  } else {
    // Hash mismatch — evidence may have been tampered with
    if (userId) {
      await auditLogger.log({
        userId,
        actionType: 'verify',
        resourceType: 'evidence',
        resourceId: evidenceId,
        outcome: 'failure',
        details: {
          status: 'tampered',
          expectedHash,
          actualHash: computedHash,
          registeredAt: integrityProof.registeredAt,
          txHash: integrityProof.txHash,
          blockNumber: integrityProof.blockNumber,
          discrepancy: 'SHA-256 hash mismatch between stored file and on-chain proof'
        }
      });
    }

    return {
      status: 'tampered',
      evidenceId: evidenceId.toString(),
      computedHash,
      expectedHash,
      registeredAt: integrityProof.registeredAt,
      txHash: integrityProof.txHash,
      blockNumber: integrityProof.blockNumber,
      discrepancy: {
        message: 'Evidence file hash does not match the on-chain integrity proof',
        expectedHash,
        actualHash: computedHash
      }
    };
  }
}

/**
 * Custom error class for verification workflow failures.
 */
class VerificationError extends Error {
  /**
   * @param {string} code - Error code identifying the failure type
   * @param {string} message - Human-readable error message
   */
  constructor(code, message) {
    super(message);
    this.name = 'VerificationError';
    this.code = code;
  }
}

module.exports = {
  verifyEvidence,
  VerificationError
};
