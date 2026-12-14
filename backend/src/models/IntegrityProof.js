/**
 * IntegrityProof Model
 * Mongoose schema for blockchain integrity proofs linking evidence items
 * to their on-chain hash registrations for tamper-proof verification.
 */

const mongoose = require('mongoose');

const IntegrityProofSchema = new mongoose.Schema({
  evidenceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Evidence',
    required: true,
    unique: true
  },
  sha256Hash: {
    type: String,
    required: true
  },
  txHash: {
    type: String,
    required: true
  },
  blockNumber: {
    type: Number,
    required: true
  },
  registeredAt: {
    type: Date,
    required: true
  },
  status: {
    type: String,
    enum: ['confirmed', 'pending', 'failed'],
    default: 'pending'
  }
});

module.exports = mongoose.model('IntegrityProof', IntegrityProofSchema);
