/**
 * Notifications Controller
 *
 * Endpoints:
 *   GET    /api/notifications           — list (limit, unreadOnly)
 *   GET    /api/notifications/unread-count
 *   POST   /api/notifications/:id/read
 *   POST   /api/notifications/read-all
 *
 * Mutations route through withAudit for atomicity; the wrapper picks the
 * compensating fallback automatically when transactions are unavailable.
 */

const mongoose = require('mongoose');
const withAudit = require('../services/withAudit');
const notificationService = require('../services/notification.service');

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  err.code = 'INVALID_QUERY';
  return err;
}

function parseLimit(raw, defaultValue) {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 50) {
    throw badRequest('limit must be an integer between 1 and 50');
  }
  return n;
}

function parseUnreadOnly(raw) {
  if (raw === undefined || raw === null || raw === '') return false;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw badRequest('unreadOnly must be exactly "true" or "false"');
}

async function listHandler(req, res, next) {
  try {
    const limit = parseLimit(req.query.limit, 20);
    const unreadOnly = parseUnreadOnly(req.query.unreadOnly);
    const notifications = await notificationService.list({
      userId: req.user.userId,
      limit,
      unreadOnly
    });
    res.status(200).json({ notifications });
  } catch (err) {
    next(err);
  }
}

async function unreadCountHandler(req, res, next) {
  try {
    const count = await notificationService.unreadCount({
      userId: req.user.userId
    });
    res.status(200).json({ unreadCount: count });
  } catch (err) {
    next(err);
  }
}

async function markReadHandler(req, res, next) {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw badRequest('Invalid notification id');
    }

    const result = await withAudit(
      {
        userId: req.user.userId,
        actionType: 'notification_marked_read',
        resourceType: 'notification',
        resourceId: id
      },
      async ({ session }) => {
        return notificationService.markRead({
          userId: req.user.userId,
          id,
          session
        });
      },
      {
        compensate: async (result) => {
          if (result && result.transitioned) {
            await notificationService.unmarkRead({
              userId: req.user.userId,
              id
            });
          }
        }
      }
    );

    res.status(200).json(result.item);
  } catch (err) {
    next(err);
  }
}

async function markAllReadHandler(req, res, next) {
  try {
    const result = await withAudit(
      {
        userId: req.user.userId,
        actionType: 'notification_marked_all_read',
        resourceType: 'notification'
      },
      async ({ session }) => {
        return notificationService.markAllRead({
          userId: req.user.userId,
          session
        });
      },
      {
        compensate: async (result) => {
          if (result && result.now && result.updated > 0) {
            await notificationService.unmarkAllRead({
              userId: req.user.userId,
              now: result.now
            });
          }
        }
      }
    );

    res.status(200).json({ updated: result.updated });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  list: listHandler,
  unreadCount: unreadCountHandler,
  markRead: markReadHandler,
  markAllRead: markAllReadHandler
};
