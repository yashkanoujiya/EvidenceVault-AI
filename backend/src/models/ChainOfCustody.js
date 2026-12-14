/**
 * ChainOfCustody Model
 * Mongoose schema for tracking every action performed on an evidence item.
 * Each entry links to the previous via a SHA-256 hash, forming a tamper-evident chain.
 */

const mongoose = require('mongoose');

const ChainOfCustodySchema = new mongoose.Schema({
  evidenceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Evidence',
    required: true
  },
  action: {
    type: String,
    required: true,
    enum: [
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
      'report_generated'
    ]
  },
  actorId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  timestamp: {
    type: Date,
    default: Date.now,
    required: true
  },
  details: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  previousEntryHash: {
    type: String,
    required: true
  }
});

// Index for efficient queries by evidenceId and chronological ordering
ChainOfCustodySchema.index({ evidenceId: 1, timestamp: 1 });

module.exports = mongoose.model('ChainOfCustody', ChainOfCustodySchema);
