/**
 * Unit tests for ReportController
 * Tests the GET /api/reports/:evidenceId endpoint.
 */

jest.mock('../../src/middleware/audit.logger');

// Get the real ReportGenerationError class before mocking
const { ReportGenerationError } = jest.requireActual('../../src/services/report.service');

jest.mock('../../src/services/report.service', () => {
  const actual = jest.requireActual('../../src/services/report.service');
  return {
    ...actual,
    generateReport: jest.fn()
  };
});

const { getReport } = require('../../src/controllers/report.controller');
const { generateReport } = require('../../src/services/report.service');
const auditLogger = require('../../src/middleware/audit.logger');

describe('ReportController', () => {
  let req;
  let res;

  const mockEvidenceId = '507f1f77bcf86cd799439011';
  const mockUserId = '507f1f77bcf86cd799439022';

  beforeEach(() => {
    jest.clearAllMocks();

    req = {
      params: { evidenceId: mockEvidenceId },
      user: { userId: mockUserId, role: 'investigator', email: 'test@test.com' }
    };

    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };

    auditLogger.log = jest.fn().mockResolvedValue({});
  });

  describe('getReport', () => {
    it('should return 200 with the generated report', async () => {
      const mockReport = {
        reportMetadata: { generatedAt: '2024-01-15T10:00:00Z', evidenceId: mockEvidenceId },
        evidenceSummary: { originalFilename: 'test.jpg' },
        authenticityAnalysis: { authenticityScore: 85 },
        integrityVerification: { status: 'confirmed' },
        chainOfCustody: [],
        chainIntegrity: { valid: true }
      };

      generateReport.mockResolvedValue(mockReport);

      await getReport(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ report: mockReport });
    });

    it('should call generateReport with evidenceId and userId', async () => {
      generateReport.mockResolvedValue({});

      await getReport(req, res);

      expect(generateReport).toHaveBeenCalledWith(mockEvidenceId, mockUserId);
    });

    it('should return 404 when evidence is not found', async () => {
      generateReport.mockRejectedValue(
        new ReportGenerationError('EVIDENCE_NOT_FOUND', 'Evidence not found')
      );

      await getReport(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Evidence not found',
        code: 'EVIDENCE_NOT_FOUND'
      });
    });

    it('should return 400 for other ReportGenerationError codes', async () => {
      generateReport.mockRejectedValue(
        new ReportGenerationError('INVALID_STATE', 'Evidence is in invalid state')
      );

      await getReport(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Evidence is in invalid state',
        code: 'INVALID_STATE'
      });
    });

    it('should return 400 for invalid evidence ID format (CastError)', async () => {
      const castError = new Error('Cast to ObjectId failed');
      castError.name = 'CastError';
      generateReport.mockRejectedValue(castError);

      await getReport(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid evidence ID format',
        code: 'VALIDATION_ERROR'
      });
    });

    it('should return 500 for unexpected errors', async () => {
      generateReport.mockRejectedValue(new Error('Database connection lost'));

      await getReport(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Failed to generate report',
        code: 'INTERNAL_ERROR'
      });
    });

    it('should log failure to audit trail on internal error', async () => {
      generateReport.mockRejectedValue(new Error('Database connection lost'));

      await getReport(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: mockUserId,
        actionType: 'report_generated',
        resourceType: 'evidence',
        resourceId: mockEvidenceId,
        outcome: 'failure',
        details: { reason: 'Database connection lost' }
      });
    });
  });
});
