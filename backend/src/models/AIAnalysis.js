/**
 * AIAnalysis Model
 * Mongoose schema for storing AI-powered analysis results of evidence items.
 * Includes OCR text extraction, metadata with confidence indicators,
 * anomaly detection results, authenticity scoring, and forensic summaries.
 */

const mongoose = require('mongoose');

const AIAnalysisSchema = new mongoose.Schema({
  evidenceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Evidence',
    required: true,
    unique: true
  },
  extractedText: {
    type: String,
    default: null
  },
  metadata: {
    creationDate: {
      value: { type: Date },
      confidence: {
        type: String,
        enum: ['present', 'inferred', 'absent']
      }
    },
    modificationHistory: {
      value: [mongoose.Schema.Types.Mixed],
      confidence: {
        type: String,
        enum: ['present', 'inferred', 'absent']
      }
    },
    deviceInfo: {
      value: { type: String },
      confidence: {
        type: String,
        enum: ['present', 'inferred', 'absent']
      }
    },
    geolocation: {
      value: { type: mongoose.Schema.Types.Mixed },
      confidence: {
        type: String,
        enum: ['present', 'inferred', 'absent']
      }
    }
  },
  anomalies: [{
    type: {
      type: String,
      enum: ['pixel_inconsistency', 'compression_artifact', 'editing_tool_signature']
    },
    description: {
      type: String
    },
    region: {
      x: { type: Number },
      y: { type: Number },
      w: { type: Number },
      h: { type: Number }
    }
  }],
  authenticityScore: {
    type: Number,
    min: 0,
    max: 100,
    required: true
  },
  classifications: [{
    type: String,
    enum: ['document', 'screenshot', 'image', 'video', 'audio', 'email', 'chat_log']
  }],
  forensicSummary: {
    type: String,
    default: ''
  },
  summaryMetadata: {
    provider: {
      type: String,
      enum: ['groq', 'template']
    },
    generatedAt: {
      type: Date
    },
    model: {
      type: String,
      default: null
    }
  },
  status: {
    type: String,
    enum: ['complete', 'timeout', 'error', 'pending'],
    default: 'pending'
  },
  analyzedAt: {
    type: Date,
    default: null
  },
  processingTimeMs: {
    type: Number,
    default: null
  }
});

module.exports = mongoose.model('AIAnalysis', AIAnalysisSchema);
