/**
 * Unit tests for VerificationService
 * Tests the verification workflow: retrieve → decrypt → hash → compare → return result
 */

// Set up a shared mock retrieve function that can be reconfigured per test
const mockRetrieve = jest.fn();

// Mock dependencies
jest.mock('../../src/models/Evidence');
jest.mock('../../src/models/IntegrityProof');
jest.mock('../../src/utils/encryption.service');
jest.mock('../../src/utils/hash.service');
jest.mock('../../src/utils/fileStorage.service', () => {
  return jest.fn().mockImplementation(() => ({
    retrieve: mockRetrieve
  }));
});
jest.mock('../../src/blockchain/blockchain.service');
jest.mock('../../src/middleware/audit.logger');

const { verifyEvidence, VerificationError } = require('../../src/services/verification.service');
const Evidence = require('../../src/models/Evidence');
const IntegrityProof = require('../../src/models/IntegrityProof');
const { decrypt } = require('../../src/utils/encryption.service');
const { computeHash } = require('../../src/utils/hash.service');
const auditLogger = require('../../src/middleware/audit.logger');

describe('VerificationService', () => {
  const mockEvidenceId = '507f1f77bcf86cd799439011';
  const mockUserId = '507f1f77bcf86cd799439022';
  const mockHash = 'a'.repeat(64);
  const mockTxHash = '0x' + 'b'.repeat(64);
  const mockRegisteredAt = new Date('2024-01-15T10:30:00Z');

  let mockEvidence;
  let mockIntegrityProof;

  beforeEach(() => {
    jest.clearAllMocks();

    mockEvidence = {
      _id: mockEvidenceId,
      storagePath: '/storage/2024/01/15/evidence.enc',
      encryptionIV: 'aabbccdd11223344aabbccdd11223344',
      encryptionAuthTag: 'eeff00112233445566778899aabbccdd',
      sha256Hash: mockHash,
      status: 'verified'
    };

    mockIntegrityProof = {
      evidenceId: mockEvidenceId,
      sha256Hash: mockHash,
      txHash: mockTxHash,
      blockNumber: 42,
      registeredAt: mockRegisteredAt,
      status: 'confirmed'
    };

    // Default mock implementations
    Evidence.findById = jest.fn().mockResolvedValue(mockEvidence);
    IntegrityProof.findOne = jest.fn().mockResolvedValue(mockIntegrityProof);

    mockRetrieve.mockResolvedValue(Buffer.from('encrypted-content'));

    decrypt.mockReturnValue(Buffer.from('original-content'));
    computeHash.mockReturnValue(mockHash);
    auditLogger.log = jest.fn().mockResolvedValue({});
  });

  describe('verifyEvidence - successful verification (hash match)', () => {
    it('should return verified status when hashes match', async () => {
      const result = await verifyEvidence(mockEvidenceId, mockUserId);

      expect(result.status).toBe('verified');
      expect(result.evidenceId).toBe(mockEvidenceId);
      expect(result.computedHash).toBe(mockHash);
      expect(result.expectedHash).toBe(mockHash);
      expect(result.registeredAt).toBe(mockRegisteredAt);
      expect(result.txHash).toBe(mockTxHash);
      expect(result.blockNumber).toBe(42);
    });

    it('should retrieve evidence metadata from database', async () => {
      await verifyEvidence(mockEvidenceId, mockUserId);

      expect(Evidence.findById).toHaveBeenCalledWith(mockEvidenceId);
    });

    it('should retrieve integrity proof for the evidence', async () => {
      await verifyEvidence(mockEvidenceId, mockUserId);

      expect(IntegrityProof.findOne).toHaveBeenCalledWith({ evidenceId: mockEvidenceId });
    });

    it('should decrypt the file using stored IV and auth tag', async () => {
      await verifyEvidence(mockEvidenceId, mockUserId);

      expect(decrypt).toHaveBeenCalledWith(
        Buffer.from('encrypted-content'),
        mockEvidence.encryptionIV,
        mockEvidence.encryptionAuthTag
      );
    });

    it('should compute SHA-256 hash of decrypted content', async () => {
      const decryptedBuffer = Buffer.from('decrypted-file-data');
      decrypt.mockReturnValue(decryptedBuffer);

      await verifyEvidence(mockEvidenceId, mockUserId);

      expect(computeHash).toHaveBeenCalledWith(decryptedBuffer);
    });

    it('should log successful verification to audit trail', async () => {
      await verifyEvidence(mockEvidenceId, mockUserId);

      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: mockUserId,
        actionType: 'verify',
        resourceType: 'evidence',
        resourceId: mockEvidenceId,
        outcome: 'success',
        details: expect.objectContaining({
          status: 'verified',
          computedHash: mockHash
        })
      });
    });

    it('should work without userId (no audit logging)', async () => {
      const result = await verifyEvidence(mockEvidenceId);

      expect(result.status).toBe('verified');
      expect(auditLogger.log).not.toHaveBeenCalled();
    });
  });

  describe('verifyEvidence - tampered detection (hash mismatch)', () => {
    const tamperedHash = 'c'.repeat(64);

    beforeEach(() => {
      // Computed hash differs from the on-chain proof hash
      computeHash.mockReturnValue(tamperedHash);
    });

    it('should return tampered status when hashes do not match', async () => {
      const result = await verifyEvidence(mockEvidenceId, mockUserId);

      expect(result.status).toBe('tampered');
      expect(result.evidenceId).toBe(mockEvidenceId);
      expect(result.computedHash).toBe(tamperedHash);
      expect(result.expectedHash).toBe(mockHash);
    });

    it('should include discrepancy details with expected and actual hashes', async () => {
      const result = await verifyEvidence(mockEvidenceId, mockUserId);

      expect(result.discrepancy).toBeDefined();
      expect(result.discrepancy.expectedHash).toBe(mockHash);
      expect(result.discrepancy.actualHash).toBe(tamperedHash);
      expect(result.discrepancy.message).toContain('does not match');
    });

    it('should log tamper detection to audit trail with both hashes', async () => {
      await verifyEvidence(mockEvidenceId, mockUserId);

      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: mockUserId,
        actionType: 'verify',
        resourceType: 'evidence',
        resourceId: mockEvidenceId,
        outcome: 'failure',
        details: expect.objectContaining({
          status: 'tampered',
          expectedHash: mockHash,
          actualHash: tamperedHash,
          discrepancy: 'SHA-256 hash mismatch between stored file and on-chain proof'
        })
      });
    });

    it('should still include registration timestamp in tampered result', async () => {
      const result = await verifyEvidence(mockEvidenceId, mockUserId);

      expect(result.registeredAt).toBe(mockRegisteredAt);
      expect(result.txHash).toBe(mockTxHash);
      expect(result.blockNumber).toBe(42);
    });
  });

  describe('verifyEvidence - error cases', () => {
    it('should throw EVIDENCE_NOT_FOUND when evidence does not exist', async () => {
      Evidence.findById.mockResolvedValue(null);

      await expect(verifyEvidence(mockEvidenceId, mockUserId))
        .rejects.toThrow(VerificationError);

      await expect(verifyEvidence(mockEvidenceId, mockUserId))
        .rejects.toMatchObject({
          code: 'EVIDENCE_NOT_FOUND'
        });
    });

    it('should throw NO_INTEGRITY_PROOF when no proof exists', async () => {
      IntegrityProof.findOne.mockResolvedValue(null);

      await expect(verifyEvidence(mockEvidenceId, mockUserId))
        .rejects.toThrow(VerificationError);

      await expect(verifyEvidence(mockEvidenceId, mockUserId))
        .rejects.toMatchObject({
          code: 'NO_INTEGRITY_PROOF'
        });
    });

    it('should throw PROOF_NOT_CONFIRMED when proof is in pending state', async () => {
      mockIntegrityProof.status = 'pending';
      IntegrityProof.findOne.mockResolvedValue(mockIntegrityProof);

      await expect(verifyEvidence(mockEvidenceId, mockUserId))
        .rejects.toMatchObject({
          code: 'PROOF_NOT_CONFIRMED'
        });
    });

    it('should throw PROOF_NOT_CONFIRMED when proof is in failed state', async () => {
      mockIntegrityProof.status = 'failed';
      IntegrityProof.findOne.mockResolvedValue(mockIntegrityProof);

      await expect(verifyEvidence(mockEvidenceId, mockUserId))
        .rejects.toMatchObject({
          code: 'PROOF_NOT_CONFIRMED'
        });
    });

    it('should throw FILE_RETRIEVAL_FAILED when file cannot be read', async () => {
      mockRetrieve.mockRejectedValue(new Error('File not found at path: /storage/missing.enc'));

      await expect(verifyEvidence(mockEvidenceId, mockUserId))
        .rejects.toMatchObject({
          code: 'FILE_RETRIEVAL_FAILED'
        });
    });

    it('should throw DECRYPTION_FAILED when decryption fails', async () => {
      decrypt.mockImplementation(() => {
        throw new Error('Unsupported state or unable to authenticate data');
      });

      await expect(verifyEvidence(mockEvidenceId, mockUserId))
        .rejects.toMatchObject({
          code: 'DECRYPTION_FAILED'
        });
    });
  });

  describe('VerificationError', () => {
    it('should have correct name, code, and message', () => {
      const error = new VerificationError('TEST_CODE', 'Test message');

      expect(error.name).toBe('VerificationError');
      expect(error.code).toBe('TEST_CODE');
      expect(error.message).toBe('Test message');
      expect(error).toBeInstanceOf(Error);
    });
  });
});
