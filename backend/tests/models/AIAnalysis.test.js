/**
 * Unit tests for AIAnalysis model
 * Tests schema validation, defaults, constraints, and field definitions.
 */

const mongoose = require('mongoose');
const AIAnalysis = require('../../src/models/AIAnalysis');

describe('AIAnalysis Model', () => {
  describe('Schema definition', () => {
    it('should have all required fields defined in the schema', () => {
      const schemaPaths = AIAnalysis.schema.paths;
      expect(schemaPaths.evidenceId).toBeDefined();
      expect(schemaPaths.extractedText).toBeDefined();
      expect(schemaPaths.authenticityScore).toBeDefined();
      expect(schemaPaths.forensicSummary).toBeDefined();
      expect(schemaPaths.status).toBeDefined();
      expect(schemaPaths.analyzedAt).toBeDefined();
      expect(schemaPaths.processingTimeMs).toBeDefined();
    });

    it('should have metadata nested fields defined', () => {
      const schemaPaths = AIAnalysis.schema.paths;
      expect(schemaPaths['metadata.creationDate.value']).toBeDefined();
      expect(schemaPaths['metadata.creationDate.confidence']).toBeDefined();
      expect(schemaPaths['metadata.deviceInfo.value']).toBeDefined();
      expect(schemaPaths['metadata.deviceInfo.confidence']).toBeDefined();
      expect(schemaPaths['metadata.geolocation.value']).toBeDefined();
      expect(schemaPaths['metadata.geolocation.confidence']).toBeDefined();
    });
  });

  describe('Validation', () => {
    it('should require evidenceId', () => {
      const analysis = new AIAnalysis({ authenticityScore: 75 });
      const err = analysis.validateSync();
      expect(err.errors.evidenceId).toBeDefined();
    });

    it('should require authenticityScore', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId()
      });
      const err = analysis.validateSync();
      expect(err.errors.authenticityScore).toBeDefined();
    });

    it('should reject authenticityScore below 0', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: -1
      });
      const err = analysis.validateSync();
      expect(err.errors.authenticityScore).toBeDefined();
    });

    it('should reject authenticityScore above 100', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 101
      });
      const err = analysis.validateSync();
      expect(err.errors.authenticityScore).toBeDefined();
    });

    it('should accept authenticityScore of 0', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 0
      });
      const err = analysis.validateSync();
      expect(err).toBeUndefined();
    });

    it('should accept authenticityScore of 100', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 100
      });
      const err = analysis.validateSync();
      expect(err).toBeUndefined();
    });

    it('should reject invalid status enum value', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 50,
        status: 'invalid_status'
      });
      const err = analysis.validateSync();
      expect(err.errors.status).toBeDefined();
    });

    it('should accept valid status values', () => {
      const validStatuses = ['complete', 'timeout', 'error', 'pending'];
      validStatuses.forEach(status => {
        const analysis = new AIAnalysis({
          evidenceId: new mongoose.Types.ObjectId(),
          authenticityScore: 50,
          status
        });
        const err = analysis.validateSync();
        expect(err).toBeUndefined();
      });
    });

    it('should reject invalid anomaly type enum value', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 50,
        anomalies: [{ type: 'invalid_type', description: 'test' }]
      });
      const err = analysis.validateSync();
      expect(err.errors['anomalies.0.type']).toBeDefined();
    });

    it('should accept valid anomaly types', () => {
      const validTypes = ['pixel_inconsistency', 'compression_artifact', 'editing_tool_signature'];
      validTypes.forEach(type => {
        const analysis = new AIAnalysis({
          evidenceId: new mongoose.Types.ObjectId(),
          authenticityScore: 50,
          anomalies: [{ type, description: 'test anomaly', region: { x: 0, y: 0, w: 100, h: 100 } }]
        });
        const err = analysis.validateSync();
        expect(err).toBeUndefined();
      });
    });

    it('should reject invalid classification enum value', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 50,
        classifications: ['invalid_classification']
      });
      const err = analysis.validateSync();
      expect(err.errors['classifications.0']).toBeDefined();
    });

    it('should accept valid classification values', () => {
      const validClassifications = ['document', 'screenshot', 'image', 'video', 'audio', 'email', 'chat_log'];
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 85,
        classifications: validClassifications
      });
      const err = analysis.validateSync();
      expect(err).toBeUndefined();
    });

    it('should reject invalid metadata confidence enum value', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 50,
        metadata: {
          creationDate: { value: new Date(), confidence: 'invalid' }
        }
      });
      const err = analysis.validateSync();
      expect(err.errors['metadata.creationDate.confidence']).toBeDefined();
    });

    it('should accept valid metadata confidence values', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 50,
        metadata: {
          creationDate: { value: new Date(), confidence: 'present' },
          deviceInfo: { value: 'iPhone 14', confidence: 'inferred' },
          geolocation: { value: { lat: 40.7, lng: -74.0 }, confidence: 'absent' }
        }
      });
      const err = analysis.validateSync();
      expect(err).toBeUndefined();
    });
  });

  describe('Defaults', () => {
    it('should default extractedText to null', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 50
      });
      expect(analysis.extractedText).toBeNull();
    });

    it('should default forensicSummary to empty string', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 50
      });
      expect(analysis.forensicSummary).toBe('');
    });

    it('should default status to pending', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 50
      });
      expect(analysis.status).toBe('pending');
    });

    it('should default analyzedAt to null', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 50
      });
      expect(analysis.analyzedAt).toBeNull();
    });

    it('should default processingTimeMs to null', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        authenticityScore: 50
      });
      expect(analysis.processingTimeMs).toBeNull();
    });
  });

  describe('Complete document creation', () => {
    it('should create a valid complete AIAnalysis document', () => {
      const analysis = new AIAnalysis({
        evidenceId: new mongoose.Types.ObjectId(),
        extractedText: 'Sample extracted text from OCR',
        metadata: {
          creationDate: { value: new Date('2024-01-15'), confidence: 'present' },
          modificationHistory: { value: [{ date: '2024-01-16', tool: 'Photoshop' }], confidence: 'inferred' },
          deviceInfo: { value: 'Canon EOS R5', confidence: 'present' },
          geolocation: { value: { lat: 40.7128, lng: -74.0060 }, confidence: 'present' }
        },
        anomalies: [
          {
            type: 'pixel_inconsistency',
            description: 'Inconsistent noise pattern detected in region',
            region: { x: 100, y: 200, w: 50, h: 50 }
          },
          {
            type: 'compression_artifact',
            description: 'Double JPEG compression detected',
            region: { x: 0, y: 0, w: 800, h: 600 }
          }
        ],
        authenticityScore: 72,
        classifications: ['image', 'screenshot'],
        forensicSummary: 'Evidence shows signs of modification. Two anomalies detected.',
        status: 'complete',
        analyzedAt: new Date(),
        processingTimeMs: 4500
      });

      const err = analysis.validateSync();
      expect(err).toBeUndefined();
      expect(analysis.authenticityScore).toBe(72);
      expect(analysis.anomalies).toHaveLength(2);
      expect(analysis.classifications).toHaveLength(2);
      expect(analysis.status).toBe('complete');
    });
  });

  describe('Unique constraint', () => {
    it('should have unique index on evidenceId', () => {
      const evidenceIdIndex = AIAnalysis.schema.path('evidenceId');
      expect(evidenceIdIndex.options.unique).toBe(true);
    });
  });

  describe('Reference', () => {
    it('should reference Evidence model for evidenceId', () => {
      const evidenceIdPath = AIAnalysis.schema.path('evidenceId');
      expect(evidenceIdPath.options.ref).toBe('Evidence');
    });
  });
});
