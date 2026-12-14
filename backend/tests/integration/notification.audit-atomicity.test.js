/**
 * Integration tests for notification audit atomicity (Property 14).
 *
 * Validates Requirement 5.9: no client-observable state change exists without
 * a matching audit entry. When the audit append fails, the compensator must
 * revert the notification state (readAt back to null) and no AuditLog entry
 * should persist.
 *
 * Strategy:
 *   - Force the compensating fallback path in withAudit (useTransaction: false
 *     is simulated by having mongoose.startSession reject with a "transactions
 *     not supported" error).
 *   - Mock auditLogger.log to throw on the primary append, triggering the
 *     compensator callback defined in the notifications controller.
 *   - After the call, verify:
 *     (a) the response is an error (AUDIT_WRITE_FAILED),
 *     (b) the Notification document's readAt is null (compensated),
 *     (c) no AuditLog entry was persisted for the call.
 *
 * Tests both:
 *   - POST /api/notifications/:id/read (single mark-as-read)
 *   - POST /api/notifications/read-all (bulk mark-all-as-read)
 *
 * **Validates: Requirements 5.9**
 */

const mongoose = require('mongoose');

// ─── Mocks ────────────────────────────────────────────────────────────────────

// Mock mongoose to force the compensating fallback path (no transactions).
jest.mock('mongoose', () => {
  const actual = jest.requireActual('mongoose');
  return {
    ...actual,
    startSession: jest.fn().mockRejectedValue(
      new Error('Transaction numbers are only allowed on a replica set member or mongos')
    )
  };
});

// Mock auditt logger: the primary log call will throw (simulating audit failure).
jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn()
}));

// Mock Notification model to track readAt state changes
jest.mock('../../src/models/Notification', () => {
  const docs = new Map();
  const model = {
    _docs: docs,
    _reset() {
      docs.clear();
    },
    _seed(doc) {
      docs.set(String(doc._id), { ...doc });
    },
    findOne: jest.fn(),
    updateMany: jest.fn(),
    updateOne: jest.fn(),
    countDocuments: jest.fn()
  };
  return model;
});

// Mock AuditLog model (should never be called when audit append fails via logger)
jest.mock('../../src/models/AuditLog', () => ({
  create: jest.fn(),
  find: jest.fn(),
  findOne: jest.fn(),
  countDocuments: jest.fn().mockResolvedValue(0)
}));

const auditLogger = require('../../src/middleware/audit.logger');
const Notification = require('../../src/models/Notification');
const withAudit = require('../../src/services/withAudit');
const { markRead, markAllRead } = require('../../src/controllers/notifications.controller');

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeReq(userId, params = {}, query = {}) {
  return {
    user: { userId },
    params,
    query
  };
}

function makeRes() {
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(data) {
      res.body = data;
      return res;
    }
  };
  return res;
}

// ─── Test Suite ───────────────────────────────────────────────────────────────

describe('Property 14: Audit atomicity across mutation endpoints', () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const notificationId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    jest.clearAllMocks();
    withAudit._resetTransactionSupport();
    Notification._reset();
  });

  // ─── Single mark-as-read path ─────────────────────────────────────────

  describe('POST /api/notifications/:id/read — audit failure triggers compensator', () => {
    it('reverts readAt to null when audit append fails (compensator runs)', async () => {
      // Seed a notification document that is currently unread
      const notifDoc = {
        _id: notificationId,
        userId,
        title: 'Test Notification',
        body: 'Some body',
        route: '/evidence/1',
        category: 'system',
        createdAt: new Date('2024-01-01'),
        readAt: null,
        save: jest.fn()
      };

      // Track state changes via the mock
      let currentReadAt = null;

      // findOne returns the notification doc (simulates it being found)
      Notification.findOne.mockImplementation(() => {
        const query = {
          session: jest.fn().mockReturnThis(),
          then: undefined
        };
        // Make it thenable to support await
        return Object.assign(Promise.resolve({
          ...notifDoc,
          readAt: currentReadAt,
          save: jest.fn().mockImplementation(async () => {
            // Mutation: setting readAt
            currentReadAt = new Date();
          }),
          toObject: () => ({ ...notifDoc, readAt: currentReadAt })
        }), { session: jest.fn().mockReturnThis() });
      });

      // updateOne is used by unmarkRead compensator to revert readAt
      Notification.updateOne.mockImplementation(async () => {
        currentReadAt = null;
        return { modifiedCount: 1 };
      });

      // Make audit logger throw on the first call (primary append fails),
      // succeed on the second call (best-effort failure marker).
      auditLogger.log
        .mockRejectedValueOnce(new Error('Simulated audit append failure'))
        .mockResolvedValueOnce({});

      const req = makeReq(userId, { id: notificationId });
      const res = makeRes();
      const next = jest.fn();

      await markRead(req, res, next);

      // (a) The request should fail with AUDIT_WRITE_FAILED error
      expect(next).toHaveBeenCalledTimes(1);
      const error = next.mock.calls[0][0];
      expect(error).toBeDefined();
      expect(error.code).toBe('AUDIT_WRITE_FAILED');
      expect(error.statusCode).toBe(500);

      // (b) The compensator should have reverted readAt to null
      expect(Notification.updateOne).toHaveBeenCalledWith(
        { _id: notificationId, userId, readAt: { $ne: null } },
        { $set: { readAt: null } }
      );
      expect(currentReadAt).toBeNull();

      // (c) No successful audit entry should persist (the first call threw,
      //     only the best-effort failure marker was attempted)
      expect(auditLogger.log).toHaveBeenCalledTimes(2);
      // First call was the primary append that failed
      expect(auditLogger.log.mock.calls[0][0]).toMatchObject({
        userId,
        actionType: 'notification_marked_read',
        resourceType: 'notification',
        resourceId: notificationId,
        outcome: 'success'
      });
      // Second call is the best-effort failure marker
      expect(auditLogger.log.mock.calls[1][0]).toMatchObject({
        outcome: 'failure',
        details: expect.objectContaining({
          failureReason: 'audit_write_failed'
        })
      });
    });

    it('does not invoke compensator when readAt was already set (no transition)', async () => {
      // Notification is already read - no state change happens
      const existingReadAt = new Date('2024-06-01');

      Notification.findOne.mockImplementation(() => {
        return Object.assign(Promise.resolve({
          _id: notificationId,
          userId,
          title: 'Already Read',
          body: '',
          route: null,
          category: 'system',
          createdAt: new Date('2024-01-01'),
          readAt: existingReadAt,
          save: jest.fn()
        }), { session: jest.fn().mockReturnThis() });
      });

      // Audit failure
      auditLogger.log
        .mockRejectedValueOnce(new Error('Simulated audit append failure'))
        .mockResolvedValueOnce({});

      const req = makeReq(userId, { id: notificationId });
      const res = makeRes();
      const next = jest.fn();

      await markRead(req, res, next);

      // The error still propagates
      expect(next).toHaveBeenCalledTimes(1);
      const error = next.mock.calls[0][0];
      expect(error.code).toBe('AUDIT_WRITE_FAILED');

      // But unmarkRead should NOT have been called because transitioned=false
      expect(Notification.updateOne).not.toHaveBeenCalled();
    });
  });

  // ─── Mark-all-as-read path ────────────────────────────────────────────

  describe('POST /api/notifications/read-all — audit failure triggers compensator', () => {
    it('reverts all touched notifications when audit append fails', async () => {
      // updateMany is called by markAllRead to set readAt
      const capturedNow = { value: null };
      let bulkReverted = false;

      Notification.updateMany.mockImplementation(async (filter, update) => {
        if (update.$set && update.$set.readAt && filter.readAt === null) {
          // This is the initial markAllRead call - capture the timestamp
          capturedNow.value = update.$set.readAt;
          return { modifiedCount: 3 };
        }
        if (update.$set && update.$set.readAt === null) {
          // This is the compensator reverting readAt
          bulkReverted = true;
          return { modifiedCount: 3 };
        }
        return { modifiedCount: 0 };
      });

      // Make audit logger throw on primary append, succeed on failure marker
      auditLogger.log
        .mockRejectedValueOnce(new Error('Simulated audit append failure'))
        .mockResolvedValueOnce({});

      const req = makeReq(userId);
      const res = makeRes();
      const next = jest.fn();

      await markAllRead(req, res, next);

      // (a) The request should fail with AUDIT_WRITE_FAILED error
      expect(next).toHaveBeenCalledTimes(1);
      const error = next.mock.calls[0][0];
      expect(error).toBeDefined();
      expect(error.code).toBe('AUDIT_WRITE_FAILED');
      expect(error.statusCode).toBe(500);

      // (b) The compensator should have reverted all notifications
      //     by matching the exact timestamp used in the original update
      expect(bulkReverted).toBe(true);
      expect(Notification.updateMany).toHaveBeenCalledTimes(2);

      // First call: the mutation (set readAt to now)
      const firstCall = Notification.updateMany.mock.calls[0];
      expect(firstCall[0]).toEqual({ userId, readAt: null });
      expect(firstCall[1]).toEqual({ $set: { readAt: capturedNow.value } });

      // Second call: the compensator (revert readAt to null for matching docs)
      const secondCall = Notification.updateMany.mock.calls[1];
      expect(secondCall[0]).toEqual({ userId, readAt: capturedNow.value });
      expect(secondCall[1]).toEqual({ $set: { readAt: null } });

      // (c) No successful audit log entry persists
      expect(auditLogger.log).toHaveBeenCalledTimes(2);
      expect(auditLogger.log.mock.calls[0][0]).toMatchObject({
        userId,
        actionType: 'notification_marked_all_read',
        resourceType: 'notification',
        outcome: 'success'
      });
      expect(auditLogger.log.mock.calls[1][0]).toMatchObject({
        outcome: 'failure',
        details: expect.objectContaining({
          failureReason: 'audit_write_failed'
        })
      });
    });

    it('does not invoke compensator when no notifications were updated', async () => {
      // updateMany returns 0 modified (no unread notifications existed)
      Notification.updateMany.mockImplementation(async (filter, update) => {
        if (update.$set && update.$set.readAt === null) {
          // This would be a compensator call - should not happen
          throw new Error('Compensator should not run when updated=0');
        }
        return { modifiedCount: 0 };
      });

      // Audit failure
      auditLogger.log
        .mockRejectedValueOnce(new Error('Simulated audit append failure'))
        .mockResolvedValueOnce({});

      const req = makeReq(userId);
      const res = makeRes();
      const next = jest.fn();

      await markAllRead(req, res, next);

      // The error still propagates
      expect(next).toHaveBeenCalledTimes(1);
      const error = next.mock.calls[0][0];
      expect(error.code).toBe('AUDIT_WRITE_FAILED');

      // updateMany was called only once (the initial markAllRead),
      // not a second time for compensation because updated=0
      expect(Notification.updateMany).toHaveBeenCalledTimes(1);
    });
  });
});
