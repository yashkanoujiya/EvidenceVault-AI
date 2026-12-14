/**
 * AuditLog Model
 * Mongoose schema for immutable audit trail entries.
 * Audit log entries are append-only — no update or delete operations permitted.
 * Each entry records an action with actor identity, UTC timestamp,
 * action type, resource identifier, and outcome status.
 */

const mongoose = require('mongoose');

const AuditLogSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  actionType: {
    type: String,
    required: true,
    enum: [
      // Pre-existing action types
      'create',
      'update',
      'upload',
      'encrypt',
      'hash',
      'store',
      'analyze',
      'register',
      'verify',
      'access',
      'download',
      'delete',
      'login',
      'logout',
      'login_failed',
      'account_locked',
      'report_generated',
      'user_created',
      'role_changed',
      'unauthorized_access',
      // Auth-onboarding-completion: password recovery
      'password_reset_requested',
      'password_reset_completed',
      'password_reset_failed',
      // Auth-onboarding-completion: MFA lifecycle
      'mfa_enrolled',
      'mfa_activated',
      'mfa_verified',
      'mfa_disabled',
      'mfa_reset',
      // Auth-onboarding-completion: session lifecycle
      'logout_all',
      'admin_force_logout',
      // Auth-onboarding-completion: user management
      'user_updated',
      'user_disabled',
      'user_enabled',
      'force_password_reset',
      // Interactive-header-controls: notifications
      'notification_marked_read',
      'notification_marked_all_read'
    ]
  },
  resourceType: {
    type: String,
    required: true,
    enum: ['evidence', 'investigation', 'user', 'report', 'system', 'notification']
  },
  resourceId: {
    type: mongoose.Schema.Types.ObjectId,
    default: null
  },
  outcome: {
    type: String,
    required: true,
    enum: ['success', 'failure']
  },
  details: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  timestamp: {
    type: Date,
    default: Date.now,
    required: true
  }
});

// Index for efficient querying by userId and timestamp
AuditLogSchema.index({ userId: 1, timestamp: -1 });
// Index for querying by resource
AuditLogSchema.index({ resourceType: 1, resourceId: 1 });
// Index for querying by action type
AuditLogSchema.index({ actionType: 1, timestamp: -1 });

module.exports = mongoose.model('AuditLog', AuditLogSchema);
