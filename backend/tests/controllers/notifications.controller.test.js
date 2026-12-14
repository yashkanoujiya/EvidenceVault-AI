/**
 * Unit tests for Notifications Controller
 *
 * Validates the four notification endpoints:
 *   GET  /api/notifications          — list with limit/unreadOnly validation
 *   GET  /api/notifications/unread-count
 *   POST /api/notifications/:id/read — idempotent mark-as-read (Property 12)
 *   POST /api/notifications/read-all — returns { updated: 0 } when no unread (Property 13)
 *
 * Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10, 8.11, 8.13, 8.14
 */

const mongoose = require('mongoose');

jest.mock('../../src/services/notification.service', () => ({
  list: jest.fn(),
  unreadCount: jest.fn(),
  markRead: jest.fn(),
  markAllRead: jest.fn(),
  unmarkRead: jest.fn(),
  unmarkAllRead: jest.fn()
}));

jest.mock('../../src/services/withAudit', () => {
  const mock = jest.fn(async (_action, fn, _options) => {
    // Simulate withAudit by calling fn with a null session
    return fn({ session: null });
  });
  mock._resetTransactionSupport = jest.fn();
  return mock;
});

const { list, unreadCount, markRead, markAllRead } = require('../../src/controllers/notifications.controller');
const notificationService = require('../../src/services/notification.service');
const withAudit = require('../../src/services/withAudit');

describe('Notifications Controller', () => {
  let req;
  let res;
  let next;

  beforeEach(() => {
    req = {
      user: { userId: new mongoose.Types.ObjectId().toString() },
      query: {},
      params: {}
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    next = jest.fn();
    jest.clearAllMocks();
  });

  // ─── GET /api/notifications ─────────────────────────────────────────

  describe('GET /api/notifications (list)', () => {
    it('returns 200 with notifications array (Requirement 8.1)', async () => {
      const mockNotifications = [
        { id: '1', title: 'Test', body: '', route: null, createdAt: '2024-01-01T00:00:00.000Z', readAt: null }
      ];
      notificationService.list.mockResolvedValue(mockNotifications);

      await list(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ notifications: mockNotifications });
    });

    it('defaults limit to 20 when not provided (Requirement 8.2)', async () => {
      notificationService.list.mockResolvedValue([]);

      await list(req, res, next);

      expect(notificationService.list).toHaveBeenCalledWith({
        userId: req.user.userId,
        limit: 20,
        unreadOnly: false
      });
    });

    it('accepts valid limit between 1 and 50 (Requirement 8.2)', async () => {
      req.query.limit = '10';
      notificationService.list.mockResolvedValue([]);

      await list(req, res, next);

      expect(notificationService.list).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 10 })
      );
      expect(next).not.toHaveBeenCalled();
    });

    it('accepts limit=1 (lower bound)', async () => {
      req.query.limit = '1';
      notificationService.list.mockResolvedValue([]);

      await list(req, res, next);

      expect(notificationService.list).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 1 })
      );
    });

    it('accepts limit=50 (upper bound)', async () => {
      req.query.limit = '50';
      notificationService.list.mockResolvedValue([]);

      await list(req, res, next);

      expect(notificationService.list).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 50 })
      );
    });

    it('rejects limit=0 with INVALID_QUERY (Requirement 8.3)', async () => {
      req.query.limit = '0';

      await list(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(notificationService.list).not.toHaveBeenCalled();
    });

    it('rejects limit=51 with INVALID_QUERY (Requirement 8.3)', async () => {
      req.query.limit = '51';

      await list(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
    });

    it('rejects non-integer limit with INVALID_QUERY (Requirement 8.3)', async () => {
      req.query.limit = '3.5';

      await list(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
    });

    it('rejects non-numeric limit with INVALID_QUERY (Requirement 8.3)', async () => {
      req.query.limit = 'abc';

      await list(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
    });

    it('defaults unreadOnly to false when not provided (Requirement 8.4)', async () => {
      notificationService.list.mockResolvedValue([]);

      await list(req, res, next);

      expect(notificationService.list).toHaveBeenCalledWith(
        expect.objectContaining({ unreadOnly: false })
      );
    });

    it('accepts unreadOnly=true (Requirement 8.4)', async () => {
      req.query.unreadOnly = 'true';
      notificationService.list.mockResolvedValue([]);

      await list(req, res, next);

      expect(notificationService.list).toHaveBeenCalledWith(
        expect.objectContaining({ unreadOnly: true })
      );
    });

    it('accepts unreadOnly=false (Requirement 8.4)', async () => {
      req.query.unreadOnly = 'false';
      notificationService.list.mockResolvedValue([]);

      await list(req, res, next);

      expect(notificationService.list).toHaveBeenCalledWith(
        expect.objectContaining({ unreadOnly: false })
      );
    });

    it('rejects invalid unreadOnly value with INVALID_QUERY (Requirement 8.5)', async () => {
      req.query.unreadOnly = 'yes';

      await list(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
    });

    it('rejects unreadOnly=1 with INVALID_QUERY (Requirement 8.5)', async () => {
      req.query.unreadOnly = '1';

      await list(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
    });

    it('passes service errors through to next (Requirement 8.9)', async () => {
      const err = new Error('DB failure');
      notificationService.list.mockRejectedValue(err);

      await list(req, res, next);

      expect(next).toHaveBeenCalledWith(err);
    });
  });

  // ─── GET /api/notifications/unread-count ────────────────────────────

  describe('GET /api/notifications/unread-count', () => {
    it('returns 200 with unreadCount as non-negative integer (Requirement 8.6)', async () => {
      notificationService.unreadCount.mockResolvedValue(5);

      await unreadCount(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ unreadCount: 5 });
    });

    it('returns 0 when there are no unread notifications (Requirement 8.6)', async () => {
      notificationService.unreadCount.mockResolvedValue(0);

      await unreadCount(req, res, next);

      expect(res.json).toHaveBeenCalledWith({ unreadCount: 0 });
    });

    it('uses the authenticated user ID for the query', async () => {
      notificationService.unreadCount.mockResolvedValue(3);

      await unreadCount(req, res, next);

      expect(notificationService.unreadCount).toHaveBeenCalledWith({
        userId: req.user.userId
      });
    });

    it('passes service errors through to next', async () => {
      const err = new Error('count failed');
      notificationService.unreadCount.mockRejectedValue(err);

      await unreadCount(req, res, next);

      expect(next).toHaveBeenCalledWith(err);
    });
  });

  // ─── POST /api/notifications/:id/read ───────────────────────────────

  describe('POST /api/notifications/:id/read', () => {
    const validId = new mongoose.Types.ObjectId().toString();

    it('returns 200 with updated notification on success (Requirement 8.7)', async () => {
      req.params.id = validId;
      const readAt = new Date().toISOString();
      const mockItem = {
        id: validId,
        title: 'Alert',
        body: 'Something happened',
        route: '/evidence/123',
        createdAt: '2024-01-01T00:00:00.000Z',
        readAt
      };
      notificationService.markRead.mockResolvedValue({ item: mockItem, transitioned: true });

      await markRead(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockItem);
      expect(res.json.mock.calls[0][0]).toHaveProperty('readAt');
      expect(res.json.mock.calls[0][0].readAt).not.toBeNull();
    });

    it('routes through withAudit with correct action metadata', async () => {
      req.params.id = validId;
      notificationService.markRead.mockResolvedValue({
        item: { id: validId, readAt: new Date().toISOString() },
        transitioned: true
      });

      await markRead(req, res, next);

      expect(withAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: req.user.userId,
          actionType: 'notification_marked_read',
          resourceType: 'notification',
          resourceId: validId
        }),
        expect.any(Function),
        expect.objectContaining({
          compensate: expect.any(Function)
        })
      );
    });

    it('returns 200 with unchanged readAt when already read — idempotent (Property 12, Requirement 8.13)', async () => {
      req.params.id = validId;
      const existingReadAt = '2024-01-01T12:00:00.000Z';
      const mockItem = {
        id: validId,
        title: 'Already read',
        body: '',
        route: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        readAt: existingReadAt
      };
      notificationService.markRead.mockResolvedValue({ item: mockItem, transitioned: false });

      await markRead(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockItem);
      // readAt is the same existing timestamp — not overwritten
      expect(res.json.mock.calls[0][0].readAt).toBe(existingReadAt);
    });

    it('returns 400 INVALID_QUERY for invalid ObjectId format (Requirement 8.11)', async () => {
      req.params.id = 'not-a-valid-id';

      await markRead(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(notificationService.markRead).not.toHaveBeenCalled();
    });

    it('returns 400 for empty string id (Requirement 8.11)', async () => {
      req.params.id = '';

      await markRead(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
    });

    it('returns 404 NOT_FOUND for foreign userId (Requirement 8.10)', async () => {
      req.params.id = validId;
      const notFoundErr = new Error('Notification not found');
      notFoundErr.statusCode = 404;
      notFoundErr.code = 'NOT_FOUND';
      notificationService.markRead.mockRejectedValue(notFoundErr);

      await markRead(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 404,
          code: 'NOT_FOUND'
        })
      );
    });

    it('returns 404 NOT_FOUND for non-existent notification id (Requirement 8.10)', async () => {
      req.params.id = new mongoose.Types.ObjectId().toString();
      const notFoundErr = new Error('Notification not found');
      notFoundErr.statusCode = 404;
      notFoundErr.code = 'NOT_FOUND';
      notificationService.markRead.mockRejectedValue(notFoundErr);

      await markRead(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 404,
          code: 'NOT_FOUND'
        })
      );
    });

    it('passes the authenticated userId and session to the service', async () => {
      req.params.id = validId;
      notificationService.markRead.mockResolvedValue({
        item: { id: validId, readAt: new Date().toISOString() },
        transitioned: true
      });

      await markRead(req, res, next);

      expect(notificationService.markRead).toHaveBeenCalledWith({
        userId: req.user.userId,
        id: validId,
        session: null
      });
    });
  });

  // ─── POST /api/notifications/read-all ───────────────────────────────

  describe('POST /api/notifications/read-all', () => {
    it('returns 200 with updated count on success (Requirement 8.8)', async () => {
      notificationService.markAllRead.mockResolvedValue({ updated: 5, now: new Date() });

      await markAllRead(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ updated: 5 });
    });

    it('returns { updated: 0 } when no unread notifications exist (Property 13, Requirement 8.14)', async () => {
      notificationService.markAllRead.mockResolvedValue({ updated: 0, now: new Date() });

      await markAllRead(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ updated: 0 });
    });

    it('routes through withAudit with correct action metadata', async () => {
      notificationService.markAllRead.mockResolvedValue({ updated: 2, now: new Date() });

      await markAllRead(req, res, next);

      expect(withAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: req.user.userId,
          actionType: 'notification_marked_all_read',
          resourceType: 'notification'
        }),
        expect.any(Function),
        expect.objectContaining({
          compensate: expect.any(Function)
        })
      );
    });

    it('passes the authenticated userId and session to the service', async () => {
      notificationService.markAllRead.mockResolvedValue({ updated: 0, now: new Date() });

      await markAllRead(req, res, next);

      expect(notificationService.markAllRead).toHaveBeenCalledWith({
        userId: req.user.userId,
        session: null
      });
    });

    it('passes service errors through to next', async () => {
      const err = new Error('bulk update failed');
      notificationService.markAllRead.mockRejectedValue(err);

      await markAllRead(req, res, next);

      expect(next).toHaveBeenCalledWith(err);
    });
  });
});
