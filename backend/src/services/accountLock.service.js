/**
 * AccountLockService
 * Tracks failed login attempts per user within a 15-minute window.
 * Locks account after 5 consecutive failures for 30 minutes.
 * Auto-unlocks accounts when the lock period has expired.
 * Records lockout events in the audit log.
 *
 * Requirements: 7.6
 */

const AuditLog = require('../models/AuditLog');

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MS = 30 * 60 * 1000; // 30 minutes
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Check if an account is currently locked.
 * If the lock period has expired, auto-unlock the account.
 *
 * @param {Object} user - Mongoose User document
 * @returns {Object} { isLocked: boolean, remainingMs: number }
 */
async function checkLockStatus(user) {
  if (!user.isLocked) {
    return { isLocked: false, remainingMs: 0 };
  }

  const now = new Date();

  // Auto-unlock if lock period has expired
  if (user.lockedUntil && now >= user.lockedUntil) {
    user.isLocked = false;
    user.failedAttempts = 0;
    user.lockedUntil = null;
    await user.save();
    return { isLocked: false, remainingMs: 0 };
  }

  const remainingMs = user.lockedUntil
    ? user.lockedUntil.getTime() - now.getTime()
    : 0;

  return { isLocked: true, remainingMs };
}

/**
 * Record a failed login attempt for a user.
 * If the user reaches MAX_FAILED_ATTEMPTS within the attempt window,
 * the account is locked for LOCK_DURATION_MS.
 *
 * @param {Object} user - Mongoose User document
 * @returns {Object} { locked: boolean, attemptsRemaining: number }
 */
async function recordFailedAttempt(user) {
  const now = new Date();

  // If the user had previous failed attempts but the window has expired, reset
  if (user.failedAttempts > 0 && user.updatedAt) {
    const timeSinceLastAttempt = now.getTime() - user.updatedAt.getTime();
    if (timeSinceLastAttempt > ATTEMPT_WINDOW_MS) {
      user.failedAttempts = 0;
    }
  }

  user.failedAttempts += 1;

  if (user.failedAttempts >= MAX_FAILED_ATTEMPTS) {
    user.isLocked = true;
    user.lockedUntil = new Date(now.getTime() + LOCK_DURATION_MS);
    await user.save();

    // Record lockout event in audit log
    await AuditLog.create({
      userId: user._id,
      actionType: 'account_locked',
      resourceType: 'user',
      resourceId: user._id,
      outcome: 'success',
      details: {
        reason: 'max_failed_attempts',
        failedAttempts: user.failedAttempts,
        lockedUntil: user.lockedUntil
      },
      timestamp: now
    });

    return { locked: true, attemptsRemaining: 0 };
  }

  await user.save();

  return {
    locked: false,
    attemptsRemaining: MAX_FAILED_ATTEMPTS - user.failedAttempts
  };
}

/**
 * Reset failed login attempts on successful login.
 *
 * @param {Object} user - Mongoose User document
 */
async function resetFailedAttempts(user) {
  if (user.failedAttempts > 0 || user.isLocked) {
    user.failedAttempts = 0;
    user.isLocked = false;
    user.lockedUntil = null;
    await user.save();
  }
}

module.exports = {
  checkLockStatus,
  recordFailedAttempt,
  resetFailedAttempts,
  MAX_FAILED_ATTEMPTS,
  LOCK_DURATION_MS,
  ATTEMPT_WINDOW_MS
};
