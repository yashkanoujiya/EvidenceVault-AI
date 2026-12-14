/**
 * Upload Validator
 *
 * Validates evidence file uploads against size and MIME type constraints.
 * - Maximum file size: 500 MB (524,288,000 bytes)
 * - Allowed MIME types: image/*, video/*, audio/*, application/pdf, text/plain, message/rfc822
 */

const MAX_FILE_SIZE = 524288000; // 500 MB in bytes

const ALLOWED_MIME_PREFIXES = ['image/', 'video/', 'audio/'];
const ALLOWED_MIME_EXACT = ['application/pdf', 'text/plain', 'message/rfc822'];

/**
 * Validates an uploaded file against size and MIME type constraints.
 *
 * @param {object} file - The file object to validate
 * @param {number} file.size - File size in bytes
 * @param {string} file.mimetype - MIME type of the file
 * @returns {{ valid: boolean, error?: string }} Validation result
 */
function validateUpload(file) {
  if (!file) {
    return { valid: false, error: 'No file provided' };
  }

  if (file.size == null || typeof file.size !== 'number') {
    return { valid: false, error: 'File size is missing or invalid' };
  }

  if (file.size <= 0) {
    return { valid: false, error: 'File is empty (0 bytes)' };
  }

  if (file.size > MAX_FILE_SIZE) {
    return {
      valid: false,
      error: `File size (${formatBytes(file.size)}) exceeds the maximum allowed size of 500 MB`
    };
  }

  if (!file.mimetype || typeof file.mimetype !== 'string') {
    return { valid: false, error: 'File MIME type is missing or invalid' };
  }

  const mimetype = file.mimetype.toLowerCase().trim();

  if (!isAllowedMimeType(mimetype)) {
    return {
      valid: false,
      error: `File type "${file.mimetype}" is not allowed. Accepted types: images, videos, audio, PDF, plain text, and email (RFC 822)`
    };
  }

  return { valid: true };
}

/**
 * Checks if a MIME type is in the allowed whitelist.
 *
 * @param {string} mimetype - The MIME type to check (lowercase)
 * @returns {boolean} Whether the MIME type is allowed
 */
function isAllowedMimeType(mimetype) {
  // Check exact matches
  if (ALLOWED_MIME_EXACT.includes(mimetype)) {
    return true;
  }

  // Check prefix matches (image/*, video/*, audio/*)
  for (const prefix of ALLOWED_MIME_PREFIXES) {
    if (mimetype.startsWith(prefix)) {
      return true;
    }
  }

  return false;
}

/**
 * Formats bytes into a human-readable string.
 *
 * @param {number} bytes - Number of bytes
 * @returns {string} Formatted string (e.g., "512.00 MB")
 */
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

module.exports = {
  validateUpload,
  isAllowedMimeType,
  MAX_FILE_SIZE,
  ALLOWED_MIME_PREFIXES,
  ALLOWED_MIME_EXACT
};
