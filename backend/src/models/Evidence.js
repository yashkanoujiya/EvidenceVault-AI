/**
 * Evidence Model
 * Mongoose schema for digital evidence items with encryption metadata,
 * integrity tracking, and lifecycle status management.
 */

const mongoose = require('mongoose');

const EvidenceSchema = new mongoose.Schema({
  investigationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Investigation',
    required: true
  },
  originalFilename: {
    type: String,
    required: true
  },
  fileType: {
    type: String,
    required: true
  },
  category: {
    type: String,
    enum: ['document', 'screenshot', 'image', 'video', 'audio', 'email', 'chat_log'],
    required: true
  },
  fileSize: {
    type: Number,
    required: true
  },
  sha256Hash: {
    type: String,
    required: true
  },
  encryptionIV: {
    type: String,
    required: true
  },
  encryptionAuthTag: {
    type: String,
    required: true
  },
  storagePath: {
    type: String,
    required: true
  },
  analysisStatus: { type: String, enum: ['queued', 'analyzing', 'analyzed', 'manual_review'] },
  registrationStatus: { type: String, enum: ['pending_verification', 'registering', 'verified', 'registration_failed'] },
  workPending: { type: Boolean, index: true },
  status: {
    type: String,
    enum: [
      'uploaded',
      'encrypting',
      'encrypted',
      'hashed',
      'stored',
      'analyzing',
      'analyzed',
      'registering',
      'verified',
      'pending_verification',
      'pending_analysis',
      'manual_review',
      'rejected',
      'registration_failed'
    ],
    default: 'uploaded'
  },
  uploadedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  uploadedAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('Evidence', EvidenceSchema);
