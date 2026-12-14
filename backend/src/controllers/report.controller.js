/**
 * Report Controller
 * Handles court-ready report generation for evidence items.
 *
 * Requirements: 3.7
 */

const { generateReport, ReportGenerationError } = require('../services/report.service');
const auditLogger = require('../middleware/audit.logger');

/**
 * GET /api/reports/:evidenceId
 * Generate and return a court-ready report for the specified evidence item.
 *
 * The report includes:
 * - Evidence summary and metadata
 * - Authenticity score and AI analysis results
 * - Integrity proof verification status with blockchain metadata
 * - Complete chain-of-custody history
 * - Chain integrity verification result
 */
const getReport = async (req, res) => {
  try {
    const { evidenceId } = req.params;

    if (!evidenceId) {
      return res.status(400).json({
        error: 'evidenceId is required',
        code: 'VALIDATION_ERROR'
      });
    }

    const report = await generateReport(evidenceId, req.user.userId.toString());

    return res.status(200).json({ report });
  } catch (error) {
    if (error instanceof ReportGenerationError) {
      if (error.code === 'EVIDENCE_NOT_FOUND') {
        return res.status(404).json({
          error: error.message,
          code: error.code
        });
      }

      return res.status(400).json({
        error: error.message,
        code: error.code
      });
    }

    if (error.name === 'CastError') {
      return res.status(400).json({
        error: 'Invalid evidence ID format',
        code: 'VALIDATION_ERROR'
      });
    }

    // Log internal error
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'report_generated',
        resourceType: 'evidence',
        resourceId: req.params.evidenceId || null,
        outcome: 'failure',
        details: { reason: error.message }
      });
    } catch (auditError) {
      console.error('Audit log failed (report generation error):', auditError.message);
    }

    return res.status(500).json({
      error: 'Failed to generate report',
      code: 'INTERNAL_ERROR'
    });
  }
};

module.exports = {
  getReport
};
