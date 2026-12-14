/**
 * EvidenceService - Upload Pipeline Orchestrator
 *
 * Orchestrates the full evidence upload pipeline:
 * validate → hash → encrypt → store → save metadata → trigger AI → trigger blockchain
 *
 * Handles each pipeline step with proper error handling and status transitions.
 * - On AI failure: mark as manual_review, continue to blockchain
 * - On blockchain failure: mark as pending_verification, initiate retry
 *
 * Requirements: 3.1, 3.8, 3.9
 */

const Evidence = require('../models/Evidence');
const IntegrityProof = require('../models/IntegrityProof');
const { validateUpload } = require('../utils/uploadValidator');
const { computeHash } = require('../utils/hash.service');
const { encrypt } = require('../utils/encryption.service');
const FileStorageService = require('../utils/fileStorage.service');
const chainOfCustodyService = require('./chainOfCustody.service');
const blockchainService = require('../blockchain/blockchain.service');
const aiConfig = require('../config/ai.config');
const blockchainConfig = require('../config/blockchain.config');

const fileStorageService = new FileStorageService();

/**
 * Process an evidence file upload through the full pipeline.
 *
 * Pipeline steps:
 * 1. Validate file (size, MIME type)
 * 2. Compute SHA-256 hash of original file
 * 3. Encrypt file with AES-256-GCM
 * 4. Store encrypted file to disk
 * 5. Save evidence metadata to database
 * 6. The server worker picks up both stages from the persisted workPending flag.
 *
 * @param {object} file - The uploaded file object
 * @param {Buffer} file.buffer - File content as a Buffer
 * @param {string} file.originalname - Original filename
 * @param {string} file.mimetype - MIME type of the file
 * @param {number} file.size - File size in bytes
 * @param {object} metadata - Additional metadata for the evidence
 * @param {string} metadata.investigationId - Associated investigation ID
 * @param {string} metadata.category - Evidence category
 * @param {string} userId - ID of the uploading user
 * @returns {Promise<object>} The created evidence document queued for background processing
 */
async function processUpload(file, metadata, userId) {
  // Step 1: Validate file
  const validation = validateUpload(file);
  if (!validation.valid) {
    throw new EvidenceUploadError('validation_failed', validation.error);
  }

  let evidence = null;

  try {
    // Step 2: Compute SHA-256 hash of original file
    const sha256Hash = computeHash(file.buffer);

    // Step 3: Encrypt file with AES-256-GCM
    const { encryptedData, iv, authTag } = encrypt(file.buffer);

    // Step 4: Store encrypted file to disk
    const tempId = generateTempId();
    const storagePath = await fileStorageService.store(encryptedData, tempId);

    // Step 5: Save evidence metadata to database
    evidence = await Evidence.create({
      investigationId: metadata.investigationId,
      originalFilename: file.originalname,
      fileType: file.mimetype,
      category: metadata.category,
      fileSize: file.size,
      sha256Hash,
      encryptionIV: iv,
      encryptionAuthTag: authTag,
      storagePath,
      status: 'stored', analysisStatus: 'queued', registrationStatus: 'pending_verification', workPending: true,
      uploadedBy: userId
    });

    // Record chain-of-custody entries for completed steps
    const evidenceId = evidence._id.toString();
    try {
      await chainOfCustodyService.addEntry(evidenceId, 'upload', userId, {
        filename: file.originalname,
        fileSize: file.size,
        mimeType: file.mimetype
      });
      await chainOfCustodyService.addEntry(evidenceId, 'hash', userId, {
        algorithm: 'SHA-256',
        sha256Hash
      });
      await chainOfCustodyService.addEntry(evidenceId, 'encrypt', userId, {
        algorithm: 'AES-256-GCM'
      });
      await chainOfCustodyService.addEntry(evidenceId, 'store', userId, {
        storagePath
      });
    } catch (custodyErr) {
      console.error('Chain-of-custody entry failed during upload:', custodyErr.message);
    }

    // The server worker resumes pending documents after a restart.
  } catch (error) {
    if (error instanceof EvidenceUploadError) {
      throw error;
    }
    if (evidence) {
      throw error;
    }
    throw new EvidenceUploadError('pipeline_failed', `Upload pipeline failed: ${error.message}`);
  }

  return evidence;
}

/**
 * Trigger AI analysis for the evidence.
 * On failure, marks evidence as manual_review and continues.
 *
 * @param {object} evidence - The evidence document
 */
async function triggerAIAnalysis(evidence, userId) {
  try {
    evidence.analysisStatus = evidence.status = 'analyzing';
    await evidence.save();

    const result = await callAIService(evidence);
    if (result.status && result.status !== 'complete') throw new Error('Incomplete analysis');

    evidence.analysisStatus = evidence.status = 'analyzed';
    await evidence.save();

    // Record AI analysis in chain of custody
    try {
      await chainOfCustodyService.addEntry(evidence._id.toString(), 'analyze', userId, {
        status: 'complete'
      });
    } catch (custodyErr) {
      console.error('Chain-of-custody entry failed (analyze):', custodyErr.message);
    }
  } catch (error) {
    // AI failure is non-fatal: mark for manual review and continue
    evidence.analysisStatus = evidence.status = 'manual_review';
    await evidence.save();
  }
}

/**
 * Trigger blockchain registration for the evidence.
 * Missing configuration stays pending. Exhausted retries are recorded separately.
 *
 * @param {object} evidence - The evidence document
 */
async function triggerBlockchainRegistration(evidence, userId) {
  const update = async state => {
    evidence.registrationStatus = state;
    evidence.status = evidence.analysisStatus === 'manual_review' ? 'manual_review' : state;
    await evidence.save();
  };
  if (!blockchainConfig.contractAddress || !blockchainConfig.privateKey) {
    return update('pending_verification');
  }
  await update('registering');
  const { executeWithRetry } = require('../blockchain/retry.manager');
  try {
    const result = await executeWithRetry(
      blockchainService.register.bind(blockchainService), evidence._id.toString(),
      evidence.sha256Hash, userId, { manageStatus: false }
    );

    // Persist the IntegrityProof document
    await IntegrityProof.findOneAndUpdate(
      { evidenceId: evidence._id },
      {
        evidenceId: evidence._id,
        sha256Hash: evidence.sha256Hash,
        txHash: result.txHash,
        blockNumber: result.blockNumber,
        registeredAt: result.timestamp,
        status: 'confirmed'
      },
      { upsert: true, new: true }
    );

    await update('verified');

    // Record blockchain registration in chain of custody
    try {
      await chainOfCustodyService.addEntry(evidence._id.toString(), 'register', userId, {
        txHash: result.txHash,
        blockNumber: result.blockNumber,
        registeredAt: result.timestamp
      });
    } catch (custodyErr) {
      console.error('Chain-of-custody entry failed (register):', custodyErr.message);
    }
  } catch (error) {
    console.error('Blockchain registration failed:', error.message);
    await update('registration_failed');
  }
}

/**
 * Call the AI analysis service via HTTP.
 * Sends the evidence file for OCR, metadata extraction, anomaly detection, and scoring.
 *
 * @param {object} evidence - The evidence document
 * @returns {Promise<object>} The analysis result
 * @throws {Error} If the AI service is unavailable or returns an error
 */
async function callAIService(evidence) {
  const url = `${aiConfig.serviceUrl}${aiConfig.analyzeEndpoint}`;
  const timeoutMs = aiConfig.timeoutMs;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // Read and decrypt the evidence file from storage
    const fs = require('fs');
    const path = require('path');
    const crypto = require('crypto');

    let fileBuffer;
    try {
      const encryptedData = await fs.promises.readFile(evidence.storagePath);
      // Decrypt if encryption data is available
      if (evidence.encryptionIV && evidence.encryptionAuthTag) {
        const appConfig = require('../config/app.config');
        const key = Buffer.from(appConfig.encryptionKey, 'hex');
        const iv = Buffer.from(evidence.encryptionIV, 'hex');
        const authTag = Buffer.from(evidence.encryptionAuthTag, 'hex');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(authTag);
        fileBuffer = Buffer.concat([decipher.update(encryptedData), decipher.final()]);
      } else {
        fileBuffer = encryptedData;
      }
    } catch (readErr) {
      throw new Error(`Failed to read evidence file: ${readErr.message}`);
    }

    // Build multipart form data
    const boundary = `----EvidenceVaultBoundary${Date.now()}`;
    const filename = evidence.originalFilename || 'evidence';
    const mimeType = evidence.fileType || 'application/octet-stream';

    const parts = [];
    // evidenceId field
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="evidenceId"\r\n\r\n${evidence._id.toString()}`);
    // fileType field
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="fileType"\r\n\r\n${mimeType}`);
    // file field (binary)
    const fileHeader = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`;
    const fileFooter = `\r\n--${boundary}--\r\n`;

    const bodyBuffer = Buffer.concat([
      Buffer.from(parts.join('\r\n') + '\r\n'),
      Buffer.from(fileHeader),
      fileBuffer,
      Buffer.from(fileFooter)
    ]);

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': bodyBuffer.length.toString()
      },
      body: bodyBuffer,
      signal: controller.signal
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`AI service returned status ${response.status}: ${errBody}`);
    }

    const result = await response.json();

    // Store AI analysis results in the database
    const AIAnalysis = require('../models/AIAnalysis');
    await AIAnalysis.findOneAndUpdate(
      { evidenceId: evidence._id },
      {
        evidenceId: evidence._id,
        extractedText: result.extractedText || null,
        metadata: result.metadata || {},
        anomalies: result.anomalies || [],
        authenticityScore: result.authenticityScore,
        classifications: result.classifications || [],
        forensicSummary: result.forensicSummary || '',
        summaryMetadata: result.summaryMetadata || null,
        status: result.status || 'complete',
        analyzedAt: new Date(),
        processingTimeMs: result.processingTimeMs || null
      },
      { upsert: true, new: true }
    );

    return result;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Generate a temporary ID for file storage before the MongoDB document is created.
 * Uses a combination of timestamp and random bytes for uniqueness.
 *
 * @returns {string} A unique temporary identifier
 */
function generateTempId() {
  const timestamp = Date.now().toString(36);
  const randomPart = Math.random().toString(36).substring(2, 10);
  return `${timestamp}-${randomPart}`;
}

/**
 * Custom error class for evidence upload pipeline failures.
 */
class EvidenceUploadError extends Error {
  /**
   * @param {string} code - Error code identifying the failure type
   * @param {string} message - Human-readable error message
   */
  constructor(code, message) {
    super(message);
    this.name = 'EvidenceUploadError';
    this.code = code;
  }
}

module.exports = {
  processUpload,
  triggerAIAnalysis,
  triggerBlockchainRegistration,
  callAIService,
  EvidenceUploadError,
  // Exported for testing
  generateTempId
};
