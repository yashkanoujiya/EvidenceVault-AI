/**
 * Unit tests for AccountLockService
 * Tests failed attempt tracking, account locking, auto-unlock, and audit logging.
 */

const {
  checkLockStatus,
  recordFailedAttempt,
  resetFailedAttempts,
  MAX_FAILED_ATTEMPTS,
  LOCK_DURATION_MS,
  ATTEMPT_WINDOW_MS
} = require('../../src/services/accountLock.service');

// Mock the AuditLog model
jest.mock('../../src/models/AuditLog', () => ({
  create: jest.fn().mockResolvedValue({})
}));

const AuditLog = require('../../src/models/AuditLog');

/**
 * Helper to create a mock user object that behaves like a Mongoose document.
 */
function createMockUser(overrides = {}) {
  const user = {
    _id: 'user123',
    isLocked: false,
    failedAttempts: 0,
    lockedUntil: null,
    updatedAt: new Date(),
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides
  };
  return user;
}

describe('AccountLockService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('Constants', () => {
    it('should define MAX_FAILED_ATTEMPTS as 5', () => {
      expect(MAX_FAILED_ATTEMPTS).toBe(5);
    });

    it('should define LOCK_DURATION_MS as 30 minutes', () => {
      expect(LOCK_DURATION_MS).toBe(30 * 60 * 1000);
    });

    it('should define ATTEMPT_WINDOW_MS as 15 minutes', () => {
      expect(ATTEMPT_WINDOW_MS).toBe(15 * 60 * 1000);
    });
  });

  describe('checkLockStatus', () => {
    it('should return not locked for an unlocked user', async () => {
      const user = createMockUser();
      const result = await checkLockStatus(user);

      expect(result.isLocked).toBe(false);
      expect(result.remainingMs).toBe(0);
      expect(user.save).not.toHaveBeenCalled();
    });

    it('should return locked with remaining time for a currently locked user', async () => {
      const lockedUntil = new Date(Date.now() + 15 * 60 * 1000); // 15 min from now
      const user = createMockUser({ isLocked: true, lockedUntil });

      const result = await checkLockStatus(user);

      expect(result.isLocked).toBe(true);
      expect(result.remainingMs).toBeGreaterThan(0);
      expect(result.remainingMs).toBeLessThanOrEqual(15 * 60 * 1000);
      expect(user.save).not.toHaveBeenCalled();
    });

    it('should auto-unlock when lock period has expired', async () => {
      const lockedUntil = new Date(Date.now() - 1000); // 1 second ago
      const user = createMockUser({
        isLocked: true,
        lockedUntil,
        failedAttempts: 5
      });

      const result = await checkLockStatus(user);

      expect(result.isLocked).toBe(false);
      expect(result.remainingMs).toBe(0);
      expect(user.isLocked).toBe(false);
      expect(user.failedAttempts).toBe(0);
      expect(user.lockedUntil).toBe(null);
      expect(user.save).toHaveBeenCalledTimes(1);
    });

    it('should auto-unlock when lockedUntil equals current time', async () => {
      const now = new Date();
      const user = createMockUser({
        isLocked: true,
        lockedUntil: now,
        failedAttempts: 5
      });

      const result = await checkLockStatus(user);

      expect(result.isLocked).toBe(false);
      expect(user.isLocked).toBe(false);
      expect(user.save).toHaveBeenCalled();
    });
  });

  describe('recordFailedAttempt', () => {
    it('should increment failedAttempts on first failure', async () => {
      const user = createMockUser();

      const result = await recordFailedAttempt(user);

      expect(user.failedAttempts).toBe(1);
      expect(result.locked).toBe(false);
      expect(result.attemptsRemaining).toBe(4);
      expect(user.save).toHaveBeenCalledTimes(1);
    });

    it('should increment failedAttempts on subsequent failures within window', async () => {
      const user = createMockUser({
        failedAttempts: 3,
        updatedAt: new Date() // recent
      });

      const result = await recordFailedAttempt(user);

      expect(user.failedAttempts).toBe(4);
      expect(result.locked).toBe(false);
      expect(result.attemptsRemaining).toBe(1);
    });

    it('should lock account after 5 consecutive failures', async () => {
      const user = createMockUser({
        failedAttempts: 4,
        updatedAt: new Date()
      });

      const result = await recordFailedAttempt(user);

      expect(user.failedAttempts).toBe(5);
      expect(result.locked).toBe(true);
      expect(result.attemptsRemaining).toBe(0);
      expect(user.isLocked).toBe(true);
      expect(user.lockedUntil).toBeInstanceOf(Date);
      expect(user.lockedUntil.getTime()).toBeGreaterThan(Date.now());
      expect(user.save).toHaveBeenCalled();
    });

    it('should set lockedUntil to 30 minutes from now on lockout', async () => {
      const user = createMockUser({
        failedAttempts: 4,
        updatedAt: new Date()
      });

      const before = Date.now();
      await recordFailedAttempt(user);
      const after = Date.now();

      const expectedMin = before + LOCK_DURATION_MS;
      const expectedMax = after + LOCK_DURATION_MS;

      expect(user.lockedUntil.getTime()).toBeGreaterThanOrEqual(expectedMin);
      expect(user.lockedUntil.getTime()).toBeLessThanOrEqual(expectedMax);
    });

    it('should record lockout event in audit log when account is locked', async () => {
      const user = createMockUser({
        failedAttempts: 4,
        updatedAt: new Date()
      });

      await recordFailedAttempt(user);

      expect(AuditLog.create).toHaveBeenCalledTimes(1);
      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user123',
          actionType: 'account_locked',
          resourceType: 'user',
          resourceId: 'user123',
          outcome: 'success',
          details: expect.objectContaining({
            reason: 'max_failed_attempts',
            failedAttempts: 5
          })
        })
      );
    });

    it('should NOT record audit log for non-locking failures', async () => {
      const user = createMockUser({
        failedAttempts: 2,
        updatedAt: new Date()
      });

      await recordFailedAttempt(user);

      expect(AuditLog.create).not.toHaveBeenCalled();
    });

    it('should reset failedAttempts if attempt window has expired', async () => {
      const user = createMockUser({
        failedAttempts: 4,
        updatedAt: new Date(Date.now() - ATTEMPT_WINDOW_MS - 1000) // window expired
      });

      const result = await recordFailedAttempt(user);

      // Should have reset to 0 then incremented to 1
      expect(user.failedAttempts).toBe(1);
      expect(result.locked).toBe(false);
      expect(result.attemptsRemaining).toBe(4);
    });

    it('should NOT reset failedAttempts if still within window', async () => {
      const user = createMockUser({
        failedAttempts: 3,
        updatedAt: new Date(Date.now() - (ATTEMPT_WINDOW_MS - 1000)) // still within window
      });

      const result = await recordFailedAttempt(user);

      expect(user.failedAttempts).toBe(4);
      expect(result.locked).toBe(false);
      expect(result.attemptsRemaining).toBe(1);
    });
  });

  describe('resetFailedAttempts', () => {
    it('should reset all lock-related fields when user has failed attempts', async () => {
      const user = createMockUser({
        failedAttempts: 3,
        isLocked: false,
        lockedUntil: null
      });

      await resetFailedAttempts(user);

      expect(user.failedAttempts).toBe(0);
      expect(user.isLocked).toBe(false);
      expect(user.lockedUntil).toBe(null);
      expect(user.save).toHaveBeenCalledTimes(1);
    });

    it('should reset all lock-related fields when user is locked', async () => {
      const user = createMockUser({
        failedAttempts: 5,
        isLocked: true,
        lockedUntil: new Date(Date.now() + 10 * 60 * 1000)
      });

      await resetFailedAttempts(user);

      expect(user.failedAttempts).toBe(0);
      expect(user.isLocked).toBe(false);
      expect(user.lockedUntil).toBe(null);
      expect(user.save).toHaveBeenCalledTimes(1);
    });

    it('should not save if user has no failed attempts and is not locked', async () => {
      const user = createMockUser({
        failedAttempts: 0,
        isLocked: false,
        lockedUntil: null
      });

      await resetFailedAttempts(user);

      expect(user.save).not.toHaveBeenCalled();
    });
  });
});
