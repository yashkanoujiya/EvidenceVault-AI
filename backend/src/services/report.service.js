/**
 * ReportService
 *
 * Generates court-ready reports for evidence items by compiling:
 * - Authenticity_Score from AI analysis
 * - Chain_of_Custody history
 * - Integrity_Proof verification status
 * - AI analysis results (OCR, metadata, anomalies, classifications, forensic summary)
 * - Tamper-proof verification metadata (blockchain tx hash, block number, timestamps)
 *
 * Records report generation in audit log and chain-of-custody.
 *
 * Requirements: 3.7
 */

const Evidence = require('../models/Evidence');
const AIAnalysis = require('../models/AIAnalysis');
const IntegrityProof = require('../models/IntegrityProof');
const chainOfCustodyService = require('./chainOfCustody.service');
const { verifyEvidence } = require('./verification.service');
const auditLogger = require('../middleware/audit.logger');

/**
 * Custom error class for report generation failures.
 */
class ReportGenerationError extends Error {
  /**
   * @param {string} code - Error code identifying the failure type
   * @param {string} message - Human-readable error message
   */
  constructor(code, message) {
    super(message);
    this.name = 'ReportGenerationError';
    this.code = code;
  }
}

/**
 * Generate a court-ready report for an evidence item.
 *
 * Compiles all verification data, AI analysis results, chain-of-custody history,
 * and blockchain integrity proof into a structured report suitable for legal proceedings.
 *
 * @param {string} evidenceId - The ID of the evidence item
 * @param {string} userId - The ID of the user requesting the report
 * @returns {Promise<object>} The structured court-ready report
 * @throws {ReportGenerationError} If evidence not found or required data is missing
 */
async function generateReport(evidenceId, userId) {
  // Step 1: Retrieve evidence metadata
  const evidence = await Evidence.findById(evidenceId)
    .populate('uploadedBy', 'email firstName lastName role')
    .populate('investigationId', 'title status');

  if (!evidence) {
    throw new ReportGenerationError('EVIDENCE_NOT_FOUND', `Evidence not found: ${evidenceId}`);
  }

  // Step 2: Retrieve AI analysis results
  const aiAnalysis = await AIAnalysis.findOne({ evidenceId });

  // Step 3: Retrieve integrity proof
  const integrityProof = await IntegrityProof.findOne({ evidenceId });

  // Step 4: Retrieve chain-of-custody history
  const chainOfCustody = await chainOfCustodyService.getChain(evidenceId);

  // Step 5: Perform verification if integrity proof exists
  let verificationResult = null;
  if (integrityProof && integrityProof.status === 'confirmed') {
    try {
      verificationResult = await verifyEvidence(evidenceId, userId);
    } catch (error) {
      // Verification may fail if file is missing or blockchain unavailable
      verificationResult = {
        status: 'unavailable',
        error: error.message
      };
    }
  }

  // Step 6: Compile the court-ready report
  const report = {
    reportMetadata: {
      generatedAt: new Date().toISOString(),
      generatedBy: userId,
      evidenceId: evidenceId.toString(),
      reportVersion: '1.0'
    },
    evidenceSummary: {
      id: evidence._id.toString(),
      originalFilename: evidence.originalFilename,
      fileType: evidence.fileType,
      category: evidence.category,
      fileSize: evidence.fileSize,
      sha256Hash: evidence.sha256Hash,
      status: evidence.status,
      uploadedBy: evidence.uploadedBy
        ? {
            email: evidence.uploadedBy.email,
            firstName: evidence.uploadedBy.firstName,
            lastName: evidence.uploadedBy.lastName,
            role: evidence.uploadedBy.role
          }
        : null,
      uploadedAt: evidence.uploadedAt,
      investigation: evidence.investigationId
        ? {
            id: evidence.investigationId._id.toString(),
            title: evidence.investigationId.title,
            status: evidence.investigationId.status
          }
        : null
    },
    authenticityAnalysis: aiAnalysis
      ? {
          authenticityScore: aiAnalysis.authenticityScore,
          extractedText: aiAnalysis.extractedText,
          metadata: aiAnalysis.metadata,
          anomalies: aiAnalysis.anomalies,
          classifications: aiAnalysis.classifications,
          forensicSummary: aiAnalysis.forensicSummary,
          analysisStatus: aiAnalysis.status,
          analyzedAt: aiAnalysis.analyzedAt,
          processingTimeMs: aiAnalysis.processingTimeMs
        }
      : {
          authenticityScore: null,
          status: 'not_available',
          reason: 'AI analysis has not been completed for this evidence item'
        },
    integrityVerification: integrityProof
      ? {
          status: integrityProof.status,
          sha256Hash: integrityProof.sha256Hash,
          blockchainMetadata: {
            txHash: integrityProof.txHash,
            blockNumber: integrityProof.blockNumber,
            registeredAt: integrityProof.registeredAt
          },
          verificationResult: verificationResult
        }
      : {
          status: 'not_registered',
          reason: 'Evidence has not been registered on the blockchain'
        },
    chainOfCustody: chainOfCustody.map(entry => ({
      action: entry.action,
      actorId: entry.actorId ? entry.actorId.toString() : null,
      timestamp: entry.timestamp,
      details: entry.details,
      previousEntryHash: entry.previousEntryHash
    })),
    chainIntegrity: null
  };

  // Step 7: Verify chain-of-custody integrity
  if (chainOfCustody.length > 0) {
    const chainVerification = await chainOfCustodyService.verifyChain(evidenceId);
    report.chainIntegrity = {
      valid: chainVerification.valid,
      entriesVerified: chainVerification.entriesVerified,
      brokenAt: chainVerification.brokenAt
    };
  } else {
    report.chainIntegrity = {
      valid: true,
      entriesVerified: 0,
      brokenAt: null
    };
  }

  // Step 8: Record report generation in audit log
  try {
    await auditLogger.log({
      userId,
      actionType: 'report_generated',
      resourceType: 'evidence',
      resourceId: evidenceId.toString(),
      outcome: 'success',
      details: {
        reportVersion: '1.0',
        hasAIAnalysis: !!aiAnalysis,
        hasIntegrityProof: !!integrityProof,
        chainOfCustodyEntries: chainOfCustody.length,
        verificationStatus: verificationResult ? verificationResult.status : 'not_performed'
      }
    });
  } catch (auditError) {
    console.error('Audit log failed (report generation):', auditError.message);
  }

  // Step 9: Record report generation in chain-of-custody
  try {
    await chainOfCustodyService.addEntry(evidenceId, 'report_generated', userId, {
      reportVersion: '1.0',
      generatedAt: report.reportMetadata.generatedAt
    });
  } catch (custodyError) {
    console.error('Chain-of-custody entry failed (report generation):', custodyError.message);
  }

  return report;
}

module.exports = {
  generateReport,
  ReportGenerationError
};
