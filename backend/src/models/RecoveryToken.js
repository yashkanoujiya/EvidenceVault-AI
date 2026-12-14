/**
 * RecoveryToken Model
 * Mongoose schema for single-use, 15-minute-expiry password reset tokens.
 *
 * Tokens are persisted as SHA-256 hashes — the raw token is recoverable only
 * by the email recipient. A partial unique index on `userId` where
 * `consumedAt: null` enforces the "at most one active token per user"
 * invariant from Requirement 1.4. The TTL index on `expiresAt` ensures
 * expired records are removed automatically; combined with the partial
 * unique index, this guarantees that no two unconsumed, unexpired tokens
 * for the same user can coexist (Requirements 1.2, 1.4).
 */

const mongoose = require('mongoose');

const RecoveryTokenSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  tokenHash: {
    type: String,
    required: true,
    unique: true
  },
  expiresAt: {
    type: Date,
    required: true
  },
  consumedAt: {
    type: Date,
    default: null
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// Partial unique index on userId for unconsumed tokens.
// Combined with the TTL index on expiresAt (which removes expired records),
// this enforces the "at most one active token per user" invariant — an
// active token is one that is unconsumed AND unexpired.
RecoveryTokenSchema.index(
  { userId: 1 },
  {
    unique: true,
    partialFilterExpression: { consumedAt: null }
  }
);

// TTL index: MongoDB removes documents only after expiresAt has passed,
// so audit replay during the validity window remains possible.
RecoveryTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('RecoveryToken', RecoveryTokenSchema);
