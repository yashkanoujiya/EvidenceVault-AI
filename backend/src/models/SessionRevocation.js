/**
 * SessionRevocation Model
 * Mongoose schema for revoked refresh-token identifiers (jti) backing the
 * SessionRevocationList. Each document records the unique refresh-token jti,
 * the user it belonged to, the reason for revocation, the time of revocation,
 * and the original token's expiry time.
 *
 * The collection is consulted on every refresh-token redemption so that
 * revoked tokens are rejected with SESSION_REVOKED regardless of signature
 * validity. A TTL index on expiresAt ensures records are removed strictly
 * after the original token's expiry has passed (MongoDB's TTL monitor only
 * deletes documents whose expiresAt is in the past), guaranteeing a revoked
 * token cannot become accepted again before it would have expired naturally.
 */

const mongoose = require('mongoose');

const SessionRevocationSchema = new mongoose.Schema({
  jti: {
    type: String,
    required: true,
    unique: true
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  reason: {
    type: String,
    required: true,
    enum: [
      'user_logout',
      'logout_all',
      'password_reset',
      'mfa_reset',
      'admin_disable',
      'admin_force_logout',
      'account_locked'
    ]
  },
  revokedAt: {
    type: Date,
    default: Date.now,
    required: true
  },
  expiresAt: {
    type: Date,
    required: true
  }
});

// TTL index on expiresAt: MongoDB's TTL monitor removes documents only after
// expiresAt is in the past, so revocations are never pruned before the
// original refresh token would have expired on its own.
SessionRevocationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('SessionRevocation', SessionRevocationSchema);
