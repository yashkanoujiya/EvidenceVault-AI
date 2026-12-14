/**
 * Notification Model
 * Mongoose schema for user notifications.
 * Notifications are created by backend services and consumed via the
 * notification bell/panel in the frontend header.
 * readAt: null indicates an unread notification; once set, the timestamp
 * is preserved on subsequent re-reads (idempotent mark-as-read).
 */

const mongoose = require('mongoose');

const NotificationSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: 200
  },
  body: {
    type: String,
    required: true,
    default: '',
    maxlength: 2000
  },
  route: {
    type: String,
    default: null,
    validate: {
      validator: v => v === null || v === '' || /^\//.test(v),
      message: 'route must be a relative path beginning with "/" or null'
    }
  },
  category: {
    type: String,
    enum: ['system', 'evidence', 'investigation', 'report', 'audit', 'security'],
    default: 'system'
  },
  createdAt: {
    type: Date,
    default: Date.now,
    required: true
  },
  readAt: {
    type: Date,
    default: null
  }
});

// Hot path: list a user's notifications newest-first.
NotificationSchema.index({ userId: 1, createdAt: -1 });

// Unread count + unread-only list.
NotificationSchema.index({ userId: 1, readAt: 1, createdAt: -1 });

module.exports = mongoose.model('Notification', NotificationSchema);
