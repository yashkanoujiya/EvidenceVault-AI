/**
 * Unit tests for ReportService
 * Tests court-ready report generation: compile AI analysis, chain-of-custody,
 * integrity proof, and verification into a structured report.
 */

// Mock dependencies
jest.mock('../../src/models/Evidence');
jest.mock('../../src/models/AIAnalysis');
jest.mock('../../src/models/IntegrityProof');
jest.mock('../../src/services/chainOfCustody.service');
jest.mock('../../src/services/verification.service');
jest.mock('../../src/middleware/audit.logger');

const { generateReport, ReportGenerationError } = require('../../src/services/report.service');
const Evidence = require('../../src/models/Evidence');
const AIAnalysis = require('../../src/models/AIAnalysis');
const IntegrityProof = require('../../src/models/IntegrityProof');
const chainOfCustodyService = require('../../src/services/chainOfCustody.service');
const { verifyEvidence } = require('../../src/services/verification.service');
const auditLogger = require('../../src/middleware/audit.logger');

describe('ReportService', () => {
  const mockEvidenceId = '507f1f77bcf86cd799439011';
  const mockUserId = '507f1f77bcf86cd799439022';
  const mockHash = 'a'.repeat(64);
  const mockTxHash = '0x' + 'b'.repeat(64);
  const mockRegisteredAt = new Date('2024-01-15T10:30:00Z');

  let mockEvidence;
  let mockAIAnalysis;
  let mockIntegrityProof;
  let mockChainOfCustody;

  beforeEach(() => {
    jest.clearAllMocks();

    mockEvidence = {
      _id: mockEvidenceId,
      originalFilename: 'evidence-photo.jpg',
      fileType: 'image/jpeg',
      category: 'image',
      fileSize: 2048000,
      sha256Hash: mockHash,
      status: 'verified',
      uploadedBy: {
        email: 'investigator@test.com',
        firstName: 'John',
        lastName: 'Doe',
        role: 'investigator'
      },
      uploadedAt: new Date('2024-01-15T09:00:00Z'),
      investigationId: {
        _id: '507f1f77bcf86cd799439033',
        title: 'Case #2024-001',
        status: 'open'
      }
    };

    mockAIAnalysis = {
      evidenceId: mockEvidenceId,
      authenticityScore: 87,
      extractedText: 'Sample extracted text',
      metadata: {
        creationDate: { value: new Date('2024-01-10'), confidence: 'present' },
        modificationHistory: { value: [], confidence: 'absent' },
        deviceInfo: { value: 'iPhone 15 Pro', confidence: 'present' },
        geolocation: { value: null, confidence: 'absent' }
      },
      anomalies: [
        {
          type: 'compression_artifact',
          description: 'Minor JPEG compression artifacts detected',
          region: { x: 100, y: 200, w: 50, h: 50 }
        }
      ],
      classifications: ['image', 'screenshot'],
      forensicSummary: 'Image appears authentic with minor compression artifacts.',
      status: 'complete',
      analyzedAt: new Date('2024-01-15T09:05:00Z'),
      processingTimeMs: 3200
    };

    mockIntegrityProof = {
      evidenceId: mockEvidenceId,
      sha256Hash: mockHash,
      txHash: mockTxHash,
      blockNumber: 42,
      registeredAt: mockRegisteredAt,
      status: 'confirmed'
    };

    mockChainOfCustody = [
      {
        action: 'upload',
        actorId: mockUserId,
        timestamp: new Date('2024-01-15T09:00:00Z'),
        details: { filename: 'evidence-photo.jpg' },
        previousEntryHash: 'genesis-hash'
      },
      {
        action: 'analyze',
        actorId: mockUserId,
        timestamp: new Date('2024-01-15T09:05:00Z'),
        details: { status: 'complete' },
        previousEntryHash: 'hash-of-entry-1'
      },
      {
        action: 'register',
        actorId: mockUserId,
        timestamp: new Date('2024-01-15T09:06:00Z'),
        details: { txHash: mockTxHash },
        previousEntryHash: 'hash-of-entry-2'
      }
    ];

    // Default mock implementations
    Evidence.findById = jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnValue({
        populate: jest.fn().mockResolvedValue(mockEvidence)
      })
    });

    AIAnalysis.findOne = jest.fn().mockResolvedValue(mockAIAnalysis);
    IntegrityProof.findOne = jest.fn().mockResolvedValue(mockIntegrityProof);
    chainOfCustodyService.getChain = jest.fn().mockResolvedValue(mockChainOfCustody);
    chainOfCustodyService.verifyChain = jest.fn().mockResolvedValue({
      valid: true,
      entriesVerified: 3,
      brokenAt: null
    });
    chainOfCustodyService.addEntry = jest.fn().mockResolvedValue({});
    verifyEvidence.mockResolvedValue({
      status: 'verified',
      evidenceId: mockEvidenceId,
      computedHash: mockHash,
      expectedHash: mockHash,
      registeredAt: mockRegisteredAt,
      txHash: mockTxHash,
      blockNumber: 42
    });
    auditLogger.log = jest.fn().mockResolvedValue({});
  });

  describe('generateReport - successful report generation', () => {
    it('should generate a complete court-ready report', async () => {
      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report).toBeDefined();
      expect(report.reportMetadata).toBeDefined();
      expect(report.evidenceSummary).toBeDefined();
      expect(report.authenticityAnalysis).toBeDefined();
      expect(report.integrityVerification).toBeDefined();
      expect(report.chainOfCustody).toBeDefined();
      expect(report.chainIntegrity).toBeDefined();
    });

    it('should include report metadata with generation timestamp', async () => {
      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.reportMetadata.generatedAt).toBeDefined();
      expect(report.reportMetadata.generatedBy).toBe(mockUserId);
      expect(report.reportMetadata.evidenceId).toBe(mockEvidenceId);
      expect(report.reportMetadata.reportVersion).toBe('1.0');
    });

    it('should include evidence summary with all metadata', async () => {
      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.evidenceSummary.originalFilename).toBe('evidence-photo.jpg');
      expect(report.evidenceSummary.fileType).toBe('image/jpeg');
      expect(report.evidenceSummary.category).toBe('image');
      expect(report.evidenceSummary.fileSize).toBe(2048000);
      expect(report.evidenceSummary.sha256Hash).toBe(mockHash);
      expect(report.evidenceSummary.status).toBe('verified');
    });

    it('should include uploader information', async () => {
      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.evidenceSummary.uploadedBy.email).toBe('investigator@test.com');
      expect(report.evidenceSummary.uploadedBy.firstName).toBe('John');
      expect(report.evidenceSummary.uploadedBy.lastName).toBe('Doe');
      expect(report.evidenceSummary.uploadedBy.role).toBe('investigator');
    });

    it('should include investigation details', async () => {
      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.evidenceSummary.investigation.title).toBe('Case #2024-001');
      expect(report.evidenceSummary.investigation.status).toBe('open');
    });

    it('should include AI analysis results with authenticity score', async () => {
      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.authenticityAnalysis.authenticityScore).toBe(87);
      expect(report.authenticityAnalysis.extractedText).toBe('Sample extracted text');
      expect(report.authenticityAnalysis.forensicSummary).toBe('Image appears authentic with minor compression artifacts.');
      expect(report.authenticityAnalysis.classifications).toEqual(['image', 'screenshot']);
      expect(report.authenticityAnalysis.anomalies).toHaveLength(1);
      expect(report.authenticityAnalysis.analysisStatus).toBe('complete');
    });

    it('should include integrity verification with blockchain metadata', async () => {
      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.integrityVerification.status).toBe('confirmed');
      expect(report.integrityVerification.sha256Hash).toBe(mockHash);
      expect(report.integrityVerification.blockchainMetadata.txHash).toBe(mockTxHash);
      expect(report.integrityVerification.blockchainMetadata.blockNumber).toBe(42);
      expect(report.integrityVerification.blockchainMetadata.registeredAt).toBe(mockRegisteredAt);
    });

    it('should include verification result', async () => {
      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.integrityVerification.verificationResult.status).toBe('verified');
    });

    it('should include chain-of-custody history', async () => {
      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.chainOfCustody).toHaveLength(3);
      expect(report.chainOfCustody[0].action).toBe('upload');
      expect(report.chainOfCustody[1].action).toBe('analyze');
      expect(report.chainOfCustody[2].action).toBe('register');
    });

    it('should include chain integrity verification', async () => {
      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.chainIntegrity.valid).toBe(true);
      expect(report.chainIntegrity.entriesVerified).toBe(3);
      expect(report.chainIntegrity.brokenAt).toBeNull();
    });
  });

  describe('generateReport - audit and chain-of-custody recording', () => {
    it('should record report generation in audit log', async () => {
      await generateReport(mockEvidenceId, mockUserId);

      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: mockUserId,
        actionType: 'report_generated',
        resourceType: 'evidence',
        resourceId: mockEvidenceId,
        outcome: 'success',
        details: expect.objectContaining({
          reportVersion: '1.0',
          hasAIAnalysis: true,
          hasIntegrityProof: true,
          chainOfCustodyEntries: 3
        })
      });
    });

    it('should record report generation in chain-of-custody', async () => {
      await generateReport(mockEvidenceId, mockUserId);

      expect(chainOfCustodyService.addEntry).toHaveBeenCalledWith(
        mockEvidenceId,
        'report_generated',
        mockUserId,
        expect.objectContaining({
          reportVersion: '1.0',
          generatedAt: expect.any(String)
        })
      );
    });

    it('should not fail if audit logging throws', async () => {
      auditLogger.log.mockRejectedValue(new Error('Audit DB unavailable'));

      const report = await generateReport(mockEvidenceId, mockUserId);
      expect(report).toBeDefined();
    });

    it('should not fail if chain-of-custody entry throws', async () => {
      chainOfCustodyService.addEntry.mockRejectedValue(new Error('DB error'));

      const report = await generateReport(mockEvidenceId, mockUserId);
      expect(report).toBeDefined();
    });
  });

  describe('generateReport - missing data handling', () => {
    it('should handle missing AI analysis gracefully', async () => {
      AIAnalysis.findOne.mockResolvedValue(null);

      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.authenticityAnalysis.authenticityScore).toBeNull();
      expect(report.authenticityAnalysis.status).toBe('not_available');
    });

    it('should handle missing integrity proof gracefully', async () => {
      IntegrityProof.findOne.mockResolvedValue(null);

      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.integrityVerification.status).toBe('not_registered');
      expect(report.integrityVerification.reason).toContain('not been registered');
    });

    it('should handle verification failure gracefully', async () => {
      verifyEvidence.mockRejectedValue(new Error('Blockchain unavailable'));

      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.integrityVerification.verificationResult.status).toBe('unavailable');
      expect(report.integrityVerification.verificationResult.error).toBe('Blockchain unavailable');
    });

    it('should skip verification when integrity proof is not confirmed', async () => {
      mockIntegrityProof.status = 'pending';
      IntegrityProof.findOne.mockResolvedValue(mockIntegrityProof);

      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(verifyEvidence).not.toHaveBeenCalled();
      expect(report.integrityVerification.verificationResult).toBeNull();
    });

    it('should handle empty chain-of-custody', async () => {
      chainOfCustodyService.getChain.mockResolvedValue([]);

      const report = await generateReport(mockEvidenceId, mockUserId);

      expect(report.chainOfCustody).toHaveLength(0);
      expect(report.chainIntegrity.valid).toBe(true);
      expect(report.chainIntegrity.entriesVerified).toBe(0);
    });
  });

  describe('generateReport - error cases', () => {
    it('should throw EVIDENCE_NOT_FOUND when evidence does not exist', async () => {
      Evidence.findById = jest.fn().mockReturnValue({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockResolvedValue(null)
        })
      });

      await expect(generateReport(mockEvidenceId, mockUserId))
        .rejects.toThrow(ReportGenerationError);

      await expect(generateReport(mockEvidenceId, mockUserId))
        .rejects.toMatchObject({
          code: 'EVIDENCE_NOT_FOUND'
        });
    });
  });

  describe('ReportGenerationError', () => {
    it('should have correct name, code, and message', () => {
      const error = new ReportGenerationError('TEST_CODE', 'Test message');

      expect(error.name).toBe('ReportGenerationError');
      expect(error.code).toBe('TEST_CODE');
      expect(error.message).toBe('Test message');
      expect(error).toBeInstanceOf(Error);
    });
  });
});
