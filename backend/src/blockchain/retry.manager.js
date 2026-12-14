/**
 * RetryManager - Blockchain Registration Retry Handler
 *
 * Handles retry logic for blockchain registration operations with
 * exponential backoff. On all retries exhausted, marks evidence as
 * registration_failed and notifies the user.
 *
 * Retry schedule: 2s, 4s, 8s (exponential backoff with base 2s)
 *
 * Requirements: 3.8, 5.6
 */

const Evidence = require('../models/Evidence');
const AuditLog = require('../models/AuditLog');
const blockchainConfig = require('../config/blockchain.config');

const MAX_RETRIES = blockchainConfig.retryAttempts || 3;
const BASE_DELAY_MS = blockchainConfig.retryDelayMs || 2000;

/**
 * Sleep for a specified number of milliseconds.
 * @param {number} ms - Milliseconds to sleep
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Calculate exponential backoff delay for a given attempt.
 * Attempt 1: 2s, Attempt 2: 4s, Attempt 3: 8s
 *
 * @param {number} attempt - The retry attempt number (1-based)
 * @returns {number} Delay in milliseconds
 */
function calculateBackoff(attempt) {
  return BASE_DELAY_MS * Math.pow(2, attempt - 1);
}

/**
 * Execute a blockchain registration with retry logic.
 *
 * Attempts the registration operation up to MAX_RETRIES times with
 * exponential backoff. Each attempt and the final outcome are recorded
 * in the audit log.
 *
 * @param {Function} registrationFn - Async function that performs the blockchain registration.
 *   Should accept (evidenceId, sha256Hash) and return { txHash, blockNumber }.
 * @param {string} evidenceId - The MongoDB ObjectId of the evidence item
 * @param {string} sha256Hash - The SHA-256 hash to register on-chain
 * @param {string} userId - The ID of the user who initiated the registration
 * @param {object} [options={}] - Optional configuration
 * @param {Function} [options.sleepFn=sleep] - Sleep function (injectable for testing)
 * @returns {Promise<object>} Registration result with txHash and blockNumber on success
 * @throws {RetryExhaustedError} When all retry attempts are exhausted
 */
async function executeWithRetry(registrationFn, evidenceId, sha256Hash, userId, options = {}) {
  const sleepFn = options.sleepFn || sleep;
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const result = await registrationFn(evidenceId, sha256Hash);

      // Log successful registration attempt
      await logRetryAttempt(evidenceId, userId, attempt, 'success', {
        txHash: result.txHash,
        blockNumber: result.blockNumber
      }).catch(err => console.error('Retry audit failed:', err.message));

      return result;
    } catch (error) {
      lastError = error;

      // Log the failed attempt
      await logRetryAttempt(evidenceId, userId, attempt, 'failure', {
        error: error.message
      }).catch(err => console.error('Retry audit failed:', err.message));

      // If we have more retries, wait with exponential backoff
      if (attempt < MAX_RETRIES) {
        const delayMs = calculateBackoff(attempt);
        await sleepFn(delayMs);
      }
    }
  }

  // All retries exhausted — mark evidence as registration_failed
  if (options.manageStatus !== false) await markRegistrationFailed(evidenceId, userId, lastError);

  throw new RetryExhaustedError(
    `Blockchain registration failed after ${MAX_RETRIES} attempts`,
    evidenceId,
    MAX_RETRIES,
    lastError
  );
}

/**
 * Mark evidence as registration_failed after all retries are exhausted.
 * Records the final failure in the audit log and notifies the user.
 *
 * @param {string} evidenceId - The evidence ID
 * @param {string} userId - The user who initiated the registration
 * @param {Error} lastError - The last error encountered
 */
async function markRegistrationFailed(evidenceId, userId, lastError) {
  // Update evidence status to registration_failed
  await Evidence.findByIdAndUpdate(evidenceId, {
    status: 'registration_failed'
  });

  // Record final failure in audit log
  await AuditLog.create({
    userId,
    actionType: 'register',
    resourceType: 'evidence',
    resourceId: evidenceId,
    outcome: 'failure',
    details: {
      reason: 'retries_exhausted',
      maxRetries: MAX_RETRIES,
      lastError: lastError ? lastError.message : 'Unknown error',
      notification: 'user_notified'
    },
    timestamp: new Date()
  });

  // Notify user of registration failure
  await notifyUser(userId, evidenceId, lastError);
}

/**
 * Log a retry attempt in the audit log.
 *
 * @param {string} evidenceId - The evidence ID
 * @param {string} userId - The user who initiated the registration
 * @param {number} attempt - The attempt number (1-based)
 * @param {string} status - The attempt status: 'success' or 'failure'
 * @param {object} [extraDetails={}] - Additional details to include
 */
async function logRetryAttempt(evidenceId, userId, attempt, status, extraDetails = {}) {
  const outcome = status === 'success' ? 'success' : 'failure';

  await AuditLog.create({
    userId,
    actionType: 'register',
    resourceType: 'evidence',
    resourceId: evidenceId,
    outcome,
    details: {
      retryAttempt: attempt,
      maxRetries: MAX_RETRIES,
      status,
      ...extraDetails
    },
    timestamp: new Date()
  });
}

/**
 * Notify the user that blockchain registration has failed after all retries.
 * This is a placeholder that can be extended with email, WebSocket, or
 * push notification integration.
 *
 * @param {string} userId - The user to notify
 * @param {string} evidenceId - The evidence that failed registration
 * @param {Error} error - The last error encountered
 * @returns {Promise<object>} Notification result
 */
async function notifyUser(userId, evidenceId, error) {
  // Notification implementation placeholder
  // In production, this would send an email, WebSocket event, or push notification
  const notification = {
    userId,
    evidenceId,
    type: 'blockchain_registration_failed',
    message: `Blockchain registration failed for evidence ${evidenceId} after ${MAX_RETRIES} attempts. Last error: ${error ? error.message : 'Unknown error'}`,
    timestamp: new Date()
  };

  return notification;
}

/**
 * Custom error class for when all retry attempts are exhausted.
 */
class RetryExhaustedError extends Error {
  /**
   * @param {string} message - Error message
   * @param {string} evidenceId - The evidence ID that failed
   * @param {number} attempts - Number of attempts made
   * @param {Error} lastError - The last underlying error
   */
  constructor(message, evidenceId, attempts, lastError) {
    super(message);
    this.name = 'RetryExhaustedError';
    this.evidenceId = evidenceId;
    this.attempts = attempts;
    this.lastError = lastError;
  }
}

module.exports = {
  executeWithRetry,
  markRegistrationFailed,
  notifyUser,
  calculateBackoff,
  RetryExhaustedError,
  // Exported for testing
  sleep,
  logRetryAttempt,
  MAX_RETRIES,
  BASE_DELAY_MS
};
