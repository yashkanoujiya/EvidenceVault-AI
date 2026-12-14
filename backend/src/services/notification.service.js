/**
 * Notification Service
 *
 * Read/list/mark operations for the per-user Notification collection.
 * Mutation paths are wrapped by withAudit at the controller layer so the
 * read APIs here stay free of audit concerns.
 */

const mongoose = require('mongoose');
const Notification = require('../models/Notification');

function toListItem(doc) {
  return {
    id: String(doc._id),
    title: doc.title,
    body: doc.body || '',
    route: doc.route ?? null,
    category: doc.category || 'system',
    createdAt: (doc.createdAt instanceof Date
      ? doc.createdAt
      : new Date(doc.createdAt)
    ).toISOString(),
    readAt:
      doc.readAt == null
        ? null
        : (doc.readAt instanceof Date ? doc.readAt : new Date(doc.readAt)).toISOString()
  };
}

async function list({ userId, limit, unreadOnly }) {
  const filter = { userId };
  if (unreadOnly) filter.readAt = null;
  const docs = await Notification.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
  return docs.map(toListItem);
}

async function unreadCount({ userId }) {
  return Notification.countDocuments({ userId, readAt: null });
}

/**
 * Mark a single notification as read. Idempotent: if `readAt` is already set
 * the existing timestamp is preserved (Requirements 8.13, 9.4).
 *
 * @returns {Promise<{ item: object, transitioned: boolean }>}
 *          transitioned=true iff the call flipped readAt from null.
 */
async function markRead({ userId, id, session = null }) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const err = new Error('Invalid notification id');
    err.statusCode = 400;
    err.code = 'INVALID_QUERY';
    throw err;
  }
  const query = Notification.findOne({ _id: id, userId });
  if (session) query.session(session);
  const doc = await query;
  if (!doc) {
    const err = new Error('Notification not found');
    err.statusCode = 404;
    err.code = 'NOT_FOUND';
    throw err;
  }
  let transitioned = false;
  if (doc.readAt == null) {
    doc.readAt = new Date();
    transitioned = true;
    if (session) {
      await doc.save({ session });
    } else {
      await doc.save();
    }
  }
  return { item: toListItem(doc), transitioned };
}

/**
 * Mark every unread notification belonging to the user as read. Returns the
 * timestamp written so the controller's compensator can revert exactly the
 * affected documents.
 *
 * @returns {Promise<{ updated: number, now: Date }>}
 */
async function markAllRead({ userId, session = null }) {
  const now = new Date();
  const filter = { userId, readAt: null };
  const update = { $set: { readAt: now } };
  const opts = session ? { session } : {};
  const result = await Notification.updateMany(filter, update, opts);
  return { updated: result.modifiedCount || 0, now };
}

/**
 * Compensator helpers used by the controller's withAudit fallback path.
 */
async function unmarkRead({ userId, id }) {
  await Notification.updateOne(
    { _id: id, userId, readAt: { $ne: null } },
    { $set: { readAt: null } }
  );
}

async function unmarkAllRead({ userId, now }) {
  await Notification.updateMany(
    { userId, readAt: now },
    { $set: { readAt: null } }
  );
}

/**
 * Helper used by other backend services (evidence ingestion, security alerts,
 * etc.) to produce notifications. The endpoint surface is consumption-only
 * for this feature.
 */
async function create({ userId, title, body = '', route = null, category = 'system' }) {
  return Notification.create({ userId, title, body, route, category });
}

module.exports = {
  list,
  unreadCount,
  markRead,
  markAllRead,
  unmarkRead,
  unmarkAllRead,
  create,
  toListItem
};
