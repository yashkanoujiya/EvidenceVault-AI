/**
 * HashService - SHA-256 hash computation and verification
 * 
 * Provides cryptographic hashing for evidence integrity verification.
 * Uses Node.js built-in crypto module with SHA-256 algorithm.
 * 
 * Requirements: 3.1, 5.3
 */

const crypto = require('crypto');

/**
 * Compute SHA-256 hash of file content.
 * @param {Buffer} buffer - The file content to hash
 * @returns {string} The SHA-256 hash as a lowercase hex string
 * @throws {Error} If buffer is not a valid Buffer instance
 */
function computeHash(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('Input must be a Buffer');
  }

  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Verify that a buffer matches an expected SHA-256 hash.
 * Recomputes the hash and performs a timing-safe comparison.
 * @param {Buffer} buffer - The file content to verify
 * @param {string} expectedHash - The expected SHA-256 hex string
 * @returns {boolean} True if the computed hash matches the expected hash
 * @throws {Error} If buffer is not a valid Buffer or expectedHash is not a valid hex string
 */
function verifyHash(buffer, expectedHash) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('Input must be a Buffer');
  }

  if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedHash)) {
    throw new Error('Expected hash must be a valid 64-character hex string');
  }

  const computedHash = computeHash(buffer);

  // Use timing-safe comparison to prevent timing attacks
  const computedBuffer = Buffer.from(computedHash, 'hex');
  const expectedBuffer = Buffer.from(expectedHash.toLowerCase(), 'hex');

  return crypto.timingSafeEqual(computedBuffer, expectedBuffer);
}

module.exports = {
  computeHash,
  verifyHash
};
