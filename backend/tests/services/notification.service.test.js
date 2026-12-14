/**
 * Unit tests for notification.service.js (task 2.3).
 *
 * Covers Requirements 8.1, 8.6, 8.7, 8.8, 8.13, 8.14, 9.1, 9.4:
 *   - list() returns notifications sorted by createdAt desc
 *   - unreadCount() returns correct count via countDocuments
 *   - markRead() is idempotent: readAt once set is never modified
 *   - markAllRead() bulk-updates unread notifications, returns { updated }
 *   - markAllRead() returns { updated: 0 } when no unread exist
 *   - create() produces a notification with correct fields
 *   - compensating helpers (unmarkRead, unmarkAllRead) revert state
 */

'use strict';

// --- Mock the Notification model ---
const mockFind = jest.fn();
const mockCountDocuments = jest.fn();
const mockFindOne = jest.fn();
const mockUpdateOne = jest.fn();
const mockUpdateMany = jest.fn();
const mockCreate = jest.fn();

jest.mock('../../src/models/Notification', () => {
  const mock = {
    find: (...args) => mockFind(...args),
    countDocuments: (...args) => mockCountDocuments(...args),
    findOne: (...args) => mockFindOne(...args),
    updateOne: (...args) => mockUpdateOne(...args),
    updateMany: (...args) => mockUpdateMany(...args),
    create: (...args) => mockCreate(...args)
  };
  return mock;
});

const notificationService = require('../../src/services/notification.service');

const VALID_USER_ID = '507f1f77bcf86cd799439011';
const VALID_NOTIFICATION_ID = '507f1f77bcf86cd799439022';

function makeNotificationDoc(overrides = {}) {
  return {
    _id: VALID_NOTIFICATION_ID,
    userId: VALID_USER_ID,
    title: 'Test Notification',
    body: 'Test body content',
    route: '/evidence/123',
    category: 'system',
    createdAt: new Date('2024-01-15T10:00:00Z'),
    readAt: null,
    ...overrides
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('notification.service', () => {
  describe('list()', () => {
    it('should return notifications sorted by createdAt desc', async () => {
      const docs = [
        makeNotificationDoc({ createdAt: new Date('2024-01-16T10:00:00Z') }),
        makeNotificationDoc({ _id: '507f1f77bcf86cd799439033', createdAt: new Date('2024-01-15T10:00:00Z') })
      ];
      const chainMock = { sort: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), lean: jest.fn().mockResolvedValue(docs) };
      mockFind.mockReturnValue(chainMock);

      const result = await notificationService.list({ userId: VALID_USER_ID, limit: 20, unreadOnly: false });

      expect(mockFind).toHaveBeenCalledWith({ userId: VALID_USER_ID });
      expect(chainMock.sort).toHaveBeenCalledWith({ createdAt: -1 });
      expect(chainMock.limit).toHaveBeenCalledWith(20);
      expect(result).toHaveLength(2);
      expect(result[0].id).toBe(VALID_NOTIFICATION_ID);
      expect(result[0].title).toBe('Test Notification');
      expect(result[0].body).toBe('Test body content');
      expect(result[0].route).toBe('/evidence/123');
      expect(result[0].createdAt).toBe('2024-01-16T10:00:00.000Z');
      expect(result[0].readAt).toBeNull();
    });

    it('should filter unread-only when unreadOnly is true', async () => {
      const chainMock = { sort: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), lean: jest.fn().mockResolvedValue([]) };
      mockFind.mockReturnValue(chainMock);

      await notificationService.list({ userId: VALID_USER_ID, limit: 10, unreadOnly: true });

      expect(mockFind).toHaveBeenCalledWith({ userId: VALID_USER_ID, readAt: null });
    });

    it('should map readAt to ISO string when present', async () => {
      const docs = [makeNotificationDoc({ readAt: new Date('2024-01-16T12:00:00Z') })];
      const chainMock = { sort: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), lean: jest.fn().mockResolvedValue(docs) };
      mockFind.mockReturnValue(chainMock);

      const result = await notificationService.list({ userId: VALID_USER_ID, limit: 20, unreadOnly: false });

      expect(result[0].readAt).toBe('2024-01-16T12:00:00.000Z');
    });
  });

  describe('unreadCount()', () => {
    it('should return count of unread notifications using countDocuments', async () => {
      mockCountDocuments.mockResolvedValue(5);

      const count = await notificationService.unreadCount({ userId: VALID_USER_ID });

      expect(mockCountDocuments).toHaveBeenCalledWith({ userId: VALID_USER_ID, readAt: null });
      expect(count).toBe(5);
    });

    it('should return 0 when no unread notifications exist', async () => {
      mockCountDocuments.mockResolvedValue(0);

      const count = await notificationService.unreadCount({ userId: VALID_USER_ID });

      expect(count).toBe(0);
    });
  });

  describe('markRead()', () => {
    it('should throw INVALID_QUERY for invalid ObjectId', async () => {
      await expect(
        notificationService.markRead({ userId: VALID_USER_ID, id: 'not-a-valid-id' })
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INVALID_QUERY'
      });
    });

    it('should throw NOT_FOUND when notification does not exist', async () => {
      // findOne returns a query-like object: awaitable, with a .session() method
      const queryObj = {
        session: jest.fn().mockReturnThis(),
        then: (resolve, reject) => Promise.resolve(null).then(resolve, reject)
      };
      mockFindOne.mockReturnValue(queryObj);

      await expect(
        notificationService.markRead({ userId: VALID_USER_ID, id: VALID_NOTIFICATION_ID })
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'NOT_FOUND'
      });
    });

    it('should set readAt and return transitioned=true for unread notification', async () => {
      const doc = makeNotificationDoc({ readAt: null, save: jest.fn().mockResolvedValue(undefined) });
      const queryObj = {
        session: jest.fn().mockReturnThis(),
        then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject)
      };
      mockFindOne.mockReturnValue(queryObj);

      const result = await notificationService.markRead({ userId: VALID_USER_ID, id: VALID_NOTIFICATION_ID });

      expect(result.transitioned).toBe(true);
      expect(doc.readAt).toBeInstanceOf(Date);
      expect(doc.save).toHaveBeenCalled();
      expect(result.item.readAt).not.toBeNull();
    });

    it('should be idempotent: return existing readAt without modification (Req 8.13, 9.4)', async () => {
      const existingReadAt = new Date('2024-01-15T08:00:00Z');
      const doc = makeNotificationDoc({ readAt: existingReadAt, save: jest.fn() });
      const queryObj = {
        session: jest.fn().mockReturnThis(),
        then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject)
      };
      mockFindOne.mockReturnValue(queryObj);

      const result = await notificationService.markRead({ userId: VALID_USER_ID, id: VALID_NOTIFICATION_ID });

      expect(result.transitioned).toBe(false);
      expect(doc.readAt).toBe(existingReadAt);
      expect(doc.save).not.toHaveBeenCalled();
      expect(result.item.readAt).toBe('2024-01-15T08:00:00.000Z');
    });

    it('should pass session to findOne query and save when provided', async () => {
      const fakeSession = { id: 'test-session' };
      const doc = makeNotificationDoc({ readAt: null, save: jest.fn().mockResolvedValue(undefined) });
      const sessionFn = jest.fn().mockReturnThis();
      const queryObj = {
        session: sessionFn,
        then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject)
      };
      mockFindOne.mockReturnValue(queryObj);

      await notificationService.markRead({ userId: VALID_USER_ID, id: VALID_NOTIFICATION_ID, session: fakeSession });

      expect(sessionFn).toHaveBeenCalledWith(fakeSession);
      expect(doc.save).toHaveBeenCalledWith({ session: fakeSession });
    });
  });

  describe('markAllRead()', () => {
    it('should update all unread notifications for user and return count', async () => {
      mockUpdateMany.mockResolvedValue({ modifiedCount: 3 });

      const result = await notificationService.markAllRead({ userId: VALID_USER_ID });

      expect(mockUpdateMany).toHaveBeenCalledWith(
        { userId: VALID_USER_ID, readAt: null },
        { $set: { readAt: expect.any(Date) } },
        {}
      );
      expect(result.updated).toBe(3);
      expect(result.now).toBeInstanceOf(Date);
    });

    it('should return { updated: 0 } when no unread notifications exist (Req 8.14)', async () => {
      mockUpdateMany.mockResolvedValue({ modifiedCount: 0 });

      const result = await notificationService.markAllRead({ userId: VALID_USER_ID });

      expect(result.updated).toBe(0);
    });

    it('should pass session to updateMany when provided', async () => {
      const fakeSession = { id: 'test-session' };
      mockUpdateMany.mockResolvedValue({ modifiedCount: 1 });

      await notificationService.markAllRead({ userId: VALID_USER_ID, session: fakeSession });

      expect(mockUpdateMany).toHaveBeenCalledWith(
        { userId: VALID_USER_ID, readAt: null },
        { $set: { readAt: expect.any(Date) } },
        { session: fakeSession }
      );
    });
  });

  describe('create()', () => {
    it('should create a notification with all provided fields', async () => {
      const expectedDoc = makeNotificationDoc();
      mockCreate.mockResolvedValue(expectedDoc);

      const result = await notificationService.create({
        userId: VALID_USER_ID,
        title: 'Test Notification',
        body: 'Test body content',
        route: '/evidence/123',
        category: 'security'
      });

      expect(mockCreate).toHaveBeenCalledWith({
        userId: VALID_USER_ID,
        title: 'Test Notification',
        body: 'Test body content',
        route: '/evidence/123',
        category: 'security'
      });
      expect(result).toEqual(expectedDoc);
    });

    it('should use defaults for body, route, and category when omitted', async () => {
      mockCreate.mockResolvedValue(makeNotificationDoc());

      await notificationService.create({
        userId: VALID_USER_ID,
        title: 'Minimal notification'
      });

      expect(mockCreate).toHaveBeenCalledWith({
        userId: VALID_USER_ID,
        title: 'Minimal notification',
        body: '',
        route: null,
        category: 'system'
      });
    });
  });

  describe('unmarkRead() - compensating helper', () => {
    it('should reset readAt to null for the specified notification', async () => {
      mockUpdateOne.mockResolvedValue({ modifiedCount: 1 });

      await notificationService.unmarkRead({ userId: VALID_USER_ID, id: VALID_NOTIFICATION_ID });

      expect(mockUpdateOne).toHaveBeenCalledWith(
        { _id: VALID_NOTIFICATION_ID, userId: VALID_USER_ID, readAt: { $ne: null } },
        { $set: { readAt: null } }
      );
    });
  });

  describe('unmarkAllRead() - compensating helper', () => {
    it('should reset readAt to null for all notifications marked at a specific time', async () => {
      const now = new Date('2024-01-15T10:00:00Z');
      mockUpdateMany.mockResolvedValue({ modifiedCount: 5 });

      await notificationService.unmarkAllRead({ userId: VALID_USER_ID, now });

      expect(mockUpdateMany).toHaveBeenCalledWith(
        { userId: VALID_USER_ID, readAt: now },
        { $set: { readAt: null } }
      );
    });
  });

  describe('toListItem()', () => {
    it('should transform a Mongoose doc to the public list-item shape', () => {
      const doc = makeNotificationDoc();
      const item = notificationService.toListItem(doc);

      expect(item).toEqual({
        id: VALID_NOTIFICATION_ID,
        title: 'Test Notification',
        body: 'Test body content',
        route: '/evidence/123',
        category: 'system',
        createdAt: '2024-01-15T10:00:00.000Z',
        readAt: null
      });
    });

    it('should handle string dates for createdAt and readAt', () => {
      const doc = makeNotificationDoc({
        createdAt: '2024-01-15T10:00:00.000Z',
        readAt: '2024-01-16T12:00:00.000Z'
      });
      const item = notificationService.toListItem(doc);

      expect(item.createdAt).toBe('2024-01-15T10:00:00.000Z');
      expect(item.readAt).toBe('2024-01-16T12:00:00.000Z');
    });
  });
});
