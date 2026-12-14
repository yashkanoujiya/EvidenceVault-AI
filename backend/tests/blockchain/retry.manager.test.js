/**
 * Unit tests for RetryManager
 * Tests retry logic, exponential backoff, failure handling, and audit logging.
 */

// Mock the Evidence model
jest.mock('../../src/models/Evidence', () => ({
  findByIdAndUpdate: jest.fn().mockResolvedValue({})
}));

// Mock the AuditLog model
jest.mock('../../src/models/AuditLog', () => ({
  create: jest.fn().mockResolvedValue({})
}));

const {
  executeWithRetry,
  markRegistrationFailed,
  notifyUser,
  calculateBackoff,
  RetryExhaustedError,
  logRetryAttempt,
  MAX_RETRIES,
  BASE_DELAY_MS
} = require('../../src/blockchain/retry.manager');

const Evidence = require('../../src/models/Evidence');
const AuditLog = require('../../src/models/AuditLog');

// No-op sleep for tests to avoid actual delays
const noopSleep = jest.fn().mockResolvedValue(undefined);

describe('RetryManager', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Constants', () => {
    it('should define MAX_RETRIES as 3', () => {
      expect(MAX_RETRIES).toBe(3);
    });

    it('should define BASE_DELAY_MS as 2000', () => {
      expect(BASE_DELAY_MS).toBe(2000);
    });
  });

  describe('calculateBackoff', () => {
    it('should return 2000ms for attempt 1', () => {
      expect(calculateBackoff(1)).toBe(2000);
    });

    it('should return 4000ms for attempt 2', () => {
      expect(calculateBackoff(2)).toBe(4000);
    });

    it('should return 8000ms for attempt 3', () => {
      expect(calculateBackoff(3)).toBe(8000);
    });
  });

  describe('executeWithRetry', () => {
    const evidenceId = 'evidence123';
    const sha256Hash = 'abc123hash';
    const userId = 'user456';
    const opts = { sleepFn: noopSleep };

    it('should succeed on first attempt without retries', async () => {
      const registrationFn = jest.fn().mockResolvedValue({
        txHash: '0xabc',
        blockNumber: 42
      });

      const result = await executeWithRetry(registrationFn, evidenceId, sha256Hash, userId, opts);

      expect(result).toEqual({ txHash: '0xabc', blockNumber: 42 });
      expect(registrationFn).toHaveBeenCalledTimes(1);
      expect(registrationFn).toHaveBeenCalledWith(evidenceId, sha256Hash);
      // Should log the successful attempt
      expect(AuditLog.create).toHaveBeenCalledTimes(1);
      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId,
          actionType: 'register',
          resourceType: 'evidence',
          resourceId: evidenceId,
          outcome: 'success',
          details: expect.objectContaining({
            retryAttempt: 1,
            status: 'success',
            txHash: '0xabc',
            blockNumber: 42
          })
        })
      );
      // Sleep should not be called on first success
      expect(noopSleep).not.toHaveBeenCalled();
    });

    it('should succeed on second attempt after first failure', async () => {
      const registrationFn = jest.fn()
        .mockRejectedValueOnce(new Error('Network timeout'))
        .mockResolvedValueOnce({ txHash: '0xdef', blockNumber: 43 });

      const result = await executeWithRetry(registrationFn, evidenceId, sha256Hash, userId, opts);

      expect(result).toEqual({ txHash: '0xdef', blockNumber: 43 });
      expect(registrationFn).toHaveBeenCalledTimes(2);
      // Sleep should be called once with 2000ms (backoff for attempt 1)
      expect(noopSleep).toHaveBeenCalledTimes(1);
      expect(noopSleep).toHaveBeenCalledWith(2000);
      // Should log failure for attempt 1 and success for attempt 2
      expect(AuditLog.create).toHaveBeenCalledTimes(2);
      expect(AuditLog.create).toHaveBeenNthCalledWith(1,
        expect.objectContaining({
          outcome: 'failure',
          details: expect.objectContaining({
            retryAttempt: 1,
            status: 'failure',
            error: 'Network timeout'
          })
        })
      );
      expect(AuditLog.create).toHaveBeenNthCalledWith(2,
        expect.objectContaining({
          outcome: 'success',
          details: expect.objectContaining({
            retryAttempt: 2,
            status: 'success'
          })
        })
      );
    });

    it('should succeed on third attempt after two failures', async () => {
      const registrationFn = jest.fn()
        .mockRejectedValueOnce(new Error('Timeout 1'))
        .mockRejectedValueOnce(new Error('Timeout 2'))
        .mockResolvedValueOnce({ txHash: '0xghi', blockNumber: 44 });

      const result = await executeWithRetry(registrationFn, evidenceId, sha256Hash, userId, opts);

      expect(result).toEqual({ txHash: '0xghi', blockNumber: 44 });
      expect(registrationFn).toHaveBeenCalledTimes(3);
      // Sleep called twice: 2000ms after attempt 1, 4000ms after attempt 2
      expect(noopSleep).toHaveBeenCalledTimes(2);
      expect(noopSleep).toHaveBeenNthCalledWith(1, 2000);
      expect(noopSleep).toHaveBeenNthCalledWith(2, 4000);
      // 2 failures + 1 success = 3 audit log entries
      expect(AuditLog.create).toHaveBeenCalledTimes(3);
    });

    it('should throw RetryExhaustedError after all retries fail', async () => {
      const registrationFn = jest.fn()
        .mockRejectedValue(new Error('Blockchain unavailable'));

      let caughtError;
      try {
        await executeWithRetry(registrationFn, evidenceId, sha256Hash, userId, opts);
      } catch (e) {
        caughtError = e;
      }

      expect(caughtError).toBeInstanceOf(RetryExhaustedError);
      expect(caughtError.name).toBe('RetryExhaustedError');
      expect(caughtError.evidenceId).toBe(evidenceId);
      expect(caughtError.attempts).toBe(3);
      expect(caughtError.lastError.message).toBe('Blockchain unavailable');
      expect(registrationFn).toHaveBeenCalledTimes(3);
      // Sleep called twice (not after last attempt)
      expect(noopSleep).toHaveBeenCalledTimes(2);
    });

    it('should mark evidence as registration_failed when retries exhausted', async () => {
      const registrationFn = jest.fn()
        .mockRejectedValue(new Error('Blockchain unavailable'));

      try {
        await executeWithRetry(registrationFn, evidenceId, sha256Hash, userId, opts);
      } catch (e) {
        // Expected
      }

      expect(Evidence.findByIdAndUpdate).toHaveBeenCalledWith(evidenceId, {
        status: 'registration_failed'
      });
    });

    it('should record final failure in audit log when retries exhausted', async () => {
      const registrationFn = jest.fn()
        .mockRejectedValue(new Error('Blockchain unavailable'));

      try {
        await executeWithRetry(registrationFn, evidenceId, sha256Hash, userId, opts);
      } catch (e) {
        // Expected
      }

      // 3 retry failure logs + 1 final exhaustion log = 4 total
      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId,
          actionType: 'register',
          resourceType: 'evidence',
          resourceId: evidenceId,
          outcome: 'failure',
          details: expect.objectContaining({
            reason: 'retries_exhausted',
            maxRetries: 3,
            lastError: 'Blockchain unavailable',
            notification: 'user_notified'
          })
        })
      );
    });

    it('should call registrationFn with correct arguments each time', async () => {
      const registrationFn = jest.fn()
        .mockRejectedValueOnce(new Error('Fail 1'))
        .mockResolvedValueOnce({ txHash: '0x1', blockNumber: 1 });

      await executeWithRetry(registrationFn, evidenceId, sha256Hash, userId, opts);

      expect(registrationFn).toHaveBeenNthCalledWith(1, evidenceId, sha256Hash);
      expect(registrationFn).toHaveBeenNthCalledWith(2, evidenceId, sha256Hash);
    });

    it('should use default sleep when no options provided', async () => {
      // This test verifies the function works without options (uses real sleep)
      // We just verify it accepts the call without options
      const registrationFn = jest.fn().mockResolvedValue({
        txHash: '0xabc',
        blockNumber: 1
      });

      const result = await executeWithRetry(registrationFn, evidenceId, sha256Hash, userId);

      expect(result).toEqual({ txHash: '0xabc', blockNumber: 1 });
    });
  });

  describe('markRegistrationFailed', () => {
    it('should update evidence status to registration_failed', async () => {
      await markRegistrationFailed('ev1', 'user1', new Error('Network error'));

      expect(Evidence.findByIdAndUpdate).toHaveBeenCalledWith('ev1', {
        status: 'registration_failed'
      });
    });

    it('should create an audit log entry with failure details', async () => {
      await markRegistrationFailed('ev1', 'user1', new Error('Network error'));

      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user1',
          actionType: 'register',
          resourceType: 'evidence',
          resourceId: 'ev1',
          outcome: 'failure',
          details: expect.objectContaining({
            reason: 'retries_exhausted',
            lastError: 'Network error'
          })
        })
      );
    });

    it('should handle null error gracefully', async () => {
      await markRegistrationFailed('ev1', 'user1', null);

      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({
            lastError: 'Unknown error'
          })
        })
      );
    });
  });

  describe('notifyUser', () => {
    it('should return a notification object with correct fields', async () => {
      const result = await notifyUser('user1', 'ev1', new Error('Timeout'));

      expect(result).toMatchObject({
        userId: 'user1',
        evidenceId: 'ev1',
        type: 'blockchain_registration_failed',
        message: expect.stringContaining('ev1'),
        timestamp: expect.any(Date)
      });
    });

    it('should handle null error in notification message', async () => {
      const result = await notifyUser('user1', 'ev1', null);

      expect(result.message).toContain('Unknown error');
    });
  });

  describe('logRetryAttempt', () => {
    it('should create audit log entry for a failed attempt', async () => {
      await logRetryAttempt('ev1', 'user1', 2, 'failure', { error: 'Timeout' });

      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user1',
          actionType: 'register',
          resourceType: 'evidence',
          resourceId: 'ev1',
          outcome: 'failure',
          details: expect.objectContaining({
            retryAttempt: 2,
            maxRetries: 3,
            status: 'failure',
            error: 'Timeout'
          })
        })
      );
    });

    it('should create audit log entry for a successful attempt', async () => {
      await logRetryAttempt('ev1', 'user1', 1, 'success', { txHash: '0x123' });

      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          outcome: 'success',
          details: expect.objectContaining({
            retryAttempt: 1,
            status: 'success',
            txHash: '0x123'
          })
        })
      );
    });
  });

  describe('RetryExhaustedError', () => {
    it('should have correct name and properties', () => {
      const lastError = new Error('Network down');
      const error = new RetryExhaustedError('All retries failed', 'ev1', 3, lastError);

      expect(error.name).toBe('RetryExhaustedError');
      expect(error.message).toBe('All retries failed');
      expect(error.evidenceId).toBe('ev1');
      expect(error.attempts).toBe(3);
      expect(error.lastError).toBe(lastError);
      expect(error).toBeInstanceOf(Error);
    });
  });
});
