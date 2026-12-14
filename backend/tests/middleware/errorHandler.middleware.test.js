/**
 * Unit tests for Global Error Handler Middleware
 * 
 * Tests consistent JSON error response format and handling of:
 * - Mongoose ValidationError → 400
 * - JWT errors (JsonWebTokenError, TokenExpiredError) → 401
 * - Custom errors with statusCode property
 * - Multer errors → 400
 * - Mongoose CastError → 400
 * - Default/unknown errors → 500
 * - Audit log entry creation for all errors
 */

const errorHandler = require('../../src/middleware/errorHandler.middleware');

// Mock the audit logger
jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));

const auditLogger = require('../../src/middleware/audit.logger');

describe('Error Handler Middleware', () => {
  let req;
  let res;
  let next;

  beforeEach(() => {
    req = {
      requestId: 'test-request-id-123',
      originalUrl: '/api/test/endpoint',
      method: 'POST',
      user: { userId: '507f1f77bcf86cd799439011', role: 'investigator' }
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    next = jest.fn();
    jest.clearAllMocks();
  });

  describe('Response format', () => {
    it('should return consistent JSON format with error, code, details, timestamp, requestId', () => {
      const err = new Error('Something went wrong');

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(500);
      const response = res.json.mock.calls[0][0];
      expect(response).toHaveProperty('error');
      expect(response).toHaveProperty('code');
      expect(response).toHaveProperty('details');
      expect(response).toHaveProperty('timestamp');
      expect(response).toHaveProperty('requestId', 'test-request-id-123');
    });

    it('should include a valid ISO timestamp', () => {
      const err = new Error('Test error');

      errorHandler(err, req, res, next);

      const response = res.json.mock.calls[0][0];
      const parsedDate = new Date(response.timestamp);
      expect(parsedDate.toISOString()).toBe(response.timestamp);
    });

    it('should include requestId from req.requestId', () => {
      const err = new Error('Test error');
      req.requestId = 'custom-req-id-456';

      errorHandler(err, req, res, next);

      const response = res.json.mock.calls[0][0];
      expect(response.requestId).toBe('custom-req-id-456');
    });

    it('should handle missing requestId gracefully', () => {
      const err = new Error('Test error');
      delete req.requestId;

      errorHandler(err, req, res, next);

      const response = res.json.mock.calls[0][0];
      expect(response.requestId).toBeNull();
    });
  });

  describe('Mongoose ValidationError', () => {
    it('should return 400 with VALIDATION_ERROR code', () => {
      const err = new Error('Validation failed');
      err.name = 'ValidationError';
      err.errors = {
        email: { message: 'Email is required' },
        password: { message: 'Password must be at least 8 characters' }
      };

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(400);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('VALIDATION_ERROR');
      expect(response.error).toBe('Validation failed');
      expect(response.details).toEqual({
        email: 'Email is required',
        password: 'Password must be at least 8 characters'
      });
    });
  });

  describe('JWT Errors', () => {
    it('should return 401 with AUTH_INVALID_TOKEN for JsonWebTokenError', () => {
      const err = new Error('jwt malformed');
      err.name = 'JsonWebTokenError';

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('AUTH_INVALID_TOKEN');
      expect(response.error).toBe('Invalid token');
    });

    it('should return 401 with AUTH_TOKEN_EXPIRED for TokenExpiredError', () => {
      const err = new Error('jwt expired');
      err.name = 'TokenExpiredError';
      err.expiredAt = '2024-01-01T00:00:00.000Z';

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('AUTH_TOKEN_EXPIRED');
      expect(response.error).toBe('Token expired');
      expect(response.details).toEqual({ expiredAt: '2024-01-01T00:00:00.000Z' });
    });
  });

  describe('Custom errors with statusCode', () => {
    it('should use the custom statusCode from the error', () => {
      const err = new Error('Resource not found');
      err.statusCode = 404;
      err.code = 'NOT_FOUND';

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(404);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('NOT_FOUND');
      expect(response.error).toBe('Resource not found');
    });

    it('should handle custom 403 authorization errors', () => {
      const err = new Error('Insufficient permissions');
      err.statusCode = 403;
      err.code = 'FORBIDDEN';
      err.details = { requiredRole: 'admin' };

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(403);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('FORBIDDEN');
      expect(response.error).toBe('Insufficient permissions');
      expect(response.details).toEqual({ requiredRole: 'admin' });
    });

    it('should default code to APPLICATION_ERROR when not provided', () => {
      const err = new Error('Something custom');
      err.statusCode = 422;

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(422);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('APPLICATION_ERROR');
    });
  });

  describe('Multer Errors', () => {
    it('should return 400 for LIMIT_FILE_SIZE error', () => {
      const err = new Error('File too large');
      err.name = 'MulterError';
      err.code = 'LIMIT_FILE_SIZE';
      err.field = 'file';

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(400);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('FILE_UPLOAD_ERROR');
      expect(response.details.message).toBe('File size exceeds the maximum allowed limit');
      expect(response.details.field).toBe('file');
    });

    it('should return 400 for LIMIT_UNEXPECTED_FILE error', () => {
      const err = new Error('Unexpected field');
      err.name = 'MulterError';
      err.code = 'LIMIT_UNEXPECTED_FILE';
      err.field = 'avatar';

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(400);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('FILE_UPLOAD_ERROR');
      expect(response.details.message).toBe('Unexpected file field: avatar');
    });

    it('should return 400 for LIMIT_FILE_COUNT error', () => {
      const err = new Error('Too many files');
      err.name = 'MulterError';
      err.code = 'LIMIT_FILE_COUNT';

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(400);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('FILE_UPLOAD_ERROR');
      expect(response.details.message).toBe('Too many files uploaded');
    });
  });

  describe('Mongoose CastError', () => {
    it('should return 400 for invalid ObjectId', () => {
      const err = new Error('Cast to ObjectId failed');
      err.name = 'CastError';
      err.path = '_id';
      err.value = 'invalid-id';

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(400);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('INVALID_RESOURCE_ID');
      expect(response.details).toEqual({ path: '_id', value: 'invalid-id' });
    });
  });

  describe('Default/Unknown errors', () => {
    it('should return 500 for unknown errors', () => {
      const err = new Error('Something unexpected');

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(500);
      const response = res.json.mock.calls[0][0];
      expect(response.code).toBe('INTERNAL_ERROR');
      expect(response.error).toBe('An internal server error occurred');
      expect(response.details).toBeNull();
    });

    it('should not expose internal error messages for 500 errors', () => {
      const err = new Error('Database connection pool exhausted at line 42');

      errorHandler(err, req, res, next);

      const response = res.json.mock.calls[0][0];
      // Should NOT expose the internal error message
      expect(response.error).toBe('An internal server error occurred');
      expect(response.error).not.toContain('Database');
    });
  });

  describe('Audit logging', () => {
    it('should log validation errors to audit trail', () => {
      const err = new Error('Validation failed');
      err.name = 'ValidationError';
      err.errors = { email: { message: 'Required' } };

      errorHandler(err, req, res, next);

      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: '507f1f77bcf86cd799439011',
        actionType: 'validation_error',
        resourceType: 'system',
        resourceId: 'test-request-id-123',
        outcome: 'failure',
        details: expect.objectContaining({
          errorCode: 'VALIDATION_ERROR',
          statusCode: 400,
          path: '/api/test/endpoint',
          method: 'POST'
        })
      });
    });

    it('should log authentication errors to audit trail', () => {
      const err = new Error('jwt malformed');
      err.name = 'JsonWebTokenError';

      errorHandler(err, req, res, next);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'authentication_error',
          outcome: 'failure'
        })
      );
    });

    it('should use "anonymous" userId when no user is on the request', () => {
      delete req.user;
      const err = new Error('Something went wrong');

      errorHandler(err, req, res, next);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'anonymous'
        })
      );
    });

    it('should not fail if audit logging throws', async () => {
      auditLogger.log.mockRejectedValueOnce(new Error('DB unavailable'));
      const err = new Error('Test error');

      // Should not throw
      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalled();
    });

    it('should log system_error action type for 500 errors', () => {
      const err = new Error('Unknown failure');

      errorHandler(err, req, res, next);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'system_error'
        })
      );
    });
  });
});
