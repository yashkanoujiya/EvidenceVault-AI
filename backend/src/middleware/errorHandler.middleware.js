/**
 * Global Error Handler Middleware
 * 
 * Returns consistent JSON error responses in the format:
 * { error, code, details, timestamp, requestId }
 * 
 * Handles:
 * - Mongoose ValidationError → 400
 * - JWT errors (JsonWebTokenError, TokenExpiredError) → 401
 * - Custom errors with statusCode property
 * - Multer errors (file too large, etc.) → 400
 * - Default/unknown errors → 500
 * 
 * All errors produce audit log entries for security and compliance.
 * 
 * Requirements: 4.3, 7.3
 */

const auditLogger = require('./audit.logger');

/**
 * Map of known error types to their HTTP status codes and error codes.
 */
const ERROR_MAP = {
  ValidationError: { statusCode: 400, code: 'VALIDATION_ERROR' },
  JsonWebTokenError: { statusCode: 401, code: 'AUTH_INVALID_TOKEN' },
  TokenExpiredError: { statusCode: 401, code: 'AUTH_TOKEN_EXPIRED' },
  MulterError: { statusCode: 400, code: 'FILE_UPLOAD_ERROR' },
  CastError: { statusCode: 400, code: 'INVALID_RESOURCE_ID' }
};

/**
 * Extract validation error details from a Mongoose ValidationError.
 * @param {Error} err - The Mongoose ValidationError
 * @returns {Object} Formatted validation details
 */
function extractValidationDetails(err) {
  const details = {};
  if (err.errors) {
    for (const [field, fieldError] of Object.entries(err.errors)) {
      details[field] = fieldError.message;
    }
  }
  return details;
}

/**
 * Extract Multer error details.
 * @param {Error} err - The Multer error
 * @returns {Object} Formatted error details
 */
function extractMulterDetails(err) {
  const details = { field: err.field || null };
  switch (err.code) {
    case 'LIMIT_FILE_SIZE':
      details.message = 'File size exceeds the maximum allowed limit';
      break;
    case 'LIMIT_FILE_COUNT':
      details.message = 'Too many files uploaded';
      break;
    case 'LIMIT_UNEXPECTED_FILE':
      details.message = `Unexpected file field: ${err.field}`;
      break;
    default:
      details.message = err.message;
  }
  return details;
}

/**
 * Determine the error response properties based on the error type.
 * @param {Error} err - The error to classify
 * @returns {Object} { statusCode, code, message, details }
 */
function classifyError(err) {
  const errorName = err.name || err.constructor.name;

  // Custom errors with explicit statusCode
  if (err.statusCode) {
    return {
      statusCode: err.statusCode,
      code: err.code || 'APPLICATION_ERROR',
      message: err.message || 'An application error occurred',
      details: err.details || null
    };
  }

  // Mongoose ValidationError
  if (errorName === 'ValidationError' && err.errors) {
    return {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Validation failed',
      details: extractValidationDetails(err)
    };
  }

  // JWT errors
  if (errorName === 'JsonWebTokenError') {
    return {
      statusCode: 401,
      code: 'AUTH_INVALID_TOKEN',
      message: 'Invalid token',
      details: null
    };
  }

  if (errorName === 'TokenExpiredError') {
    return {
      statusCode: 401,
      code: 'AUTH_TOKEN_EXPIRED',
      message: 'Token expired',
      details: { expiredAt: err.expiredAt || null }
    };
  }

  // Multer errors
  if (errorName === 'MulterError') {
    return {
      statusCode: 400,
      code: 'FILE_UPLOAD_ERROR',
      message: err.message || 'File upload error',
      details: extractMulterDetails(err)
    };
  }

  // Mongoose CastError (invalid ObjectId, etc.)
  if (errorName === 'CastError') {
    return {
      statusCode: 400,
      code: 'INVALID_RESOURCE_ID',
      message: `Invalid value for ${err.path}: ${err.value}`,
      details: { path: err.path, value: err.value }
    };
  }

  // Known mapped errors (fallback lookup)
  const mapped = ERROR_MAP[errorName];
  if (mapped) {
    return {
      statusCode: mapped.statusCode,
      code: mapped.code,
      message: err.message || 'An error occurred',
      details: null
    };
  }

  // Default: Internal Server Error
  return {
    statusCode: 500,
    code: 'INTERNAL_ERROR',
    message: 'An internal server error occurred',
    details: null
  };
}

/**
 * Determine the action type for audit logging based on error classification.
 * @param {number} statusCode - The HTTP status code
 * @returns {string} The audit action type
 */
function getAuditActionType(statusCode) {
  switch (statusCode) {
    case 400:
      return 'validation_error';
    case 401:
      return 'authentication_error';
    case 403:
      return 'authorization_error';
    case 404:
      return 'not_found_error';
    default:
      return 'system_error';
  }
}

/**
 * Global error handling middleware.
 * Must be registered as the LAST middleware in the Express app (after all routes).
 * 
 * @param {Error} err - The error object
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next function (required for Express to recognize as error handler)
 */
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const { statusCode, code, message, details } = classifyError(err);
  const timestamp = new Date().toISOString();
  const requestId = req.requestId || null;

  // Build the consistent error response
  const errorResponse = {
    error: message,
    code,
    details,
    timestamp,
    requestId
  };

  // Attempt to log the error to the audit trail
  const userId = (req.user && req.user.userId) || 'anonymous';
  const resourceType = 'system';
  const actionType = getAuditActionType(statusCode);

  // Fire-and-forget audit logging — don't let audit failures affect the error response
  auditLogger.log({
    userId,
    actionType,
    resourceType,
    resourceId: requestId,
    outcome: 'failure',
    details: {
      errorCode: code,
      errorMessage: message,
      statusCode,
      path: req.originalUrl || req.url,
      method: req.method
    }
  }).catch(() => {
    // Silently ignore audit logging failures to avoid masking the original error
  });

  // Send the error response
  res.status(statusCode).json(errorResponse);
}

module.exports = errorHandler;
