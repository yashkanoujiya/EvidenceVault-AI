/**
 * Evidence Model Unit Tests
 */

const mongoose = require('mongoose');
const Evidence = require('../../src/models/Evidence');

describe('Evidence Model', () => {
  const validEvidenceData = {
    investigationId: new mongoose.Types.ObjectId(),
    originalFilename: 'document.pdf',
    fileType: 'application/pdf',
    category: 'document',
    fileSize: 1024000,
    sha256Hash: 'a'.repeat(64),
    encryptionIV: 'b'.repeat(32),
    encryptionAuthTag: 'c'.repeat(32),
    storagePath: '/storage/2024/01/15/evidence-123.enc',
    uploadedBy: new mongoose.Types.ObjectId()
  };

  describe('Schema validation', () => {
    it('should create a valid evidence document with all required fields', () => {
      const evidence = new Evidence(validEvidenceData);
      const error = evidence.validateSync();
      expect(error).toBeUndefined();
    });

    it('should default status to "uploaded"', () => {
      const evidence = new Evidence(validEvidenceData);
      expect(evidence.status).toBe('uploaded');
    });

    it('should default uploadedAt to current date', () => {
      const evidence = new Evidence(validEvidenceData);
      expect(evidence.uploadedAt).toBeInstanceOf(Date);
    });

    it('should reject missing investigationId', () => {
      const data = { ...validEvidenceData };
      delete data.investigationId;
      const evidence = new Evidence(data);
      const error = evidence.validateSync();
      expect(error.errors.investigationId).toBeDefined();
    });

    it('should reject missing originalFilename', () => {
      const data = { ...validEvidenceData };
      delete data.originalFilename;
      const evidence = new Evidence(data);
      const error = evidence.validateSync();
      expect(error.errors.originalFilename).toBeDefined();
    });

    it('should reject missing fileType', () => {
      const data = { ...validEvidenceData };
      delete data.fileType;
      const evidence = new Evidence(data);
      const error = evidence.validateSync();
      expect(error.errors.fileType).toBeDefined();
    });

    it('should reject missing category', () => {
      const data = { ...validEvidenceData };
      delete data.category;
      const evidence = new Evidence(data);
      const error = evidence.validateSync();
      expect(error.errors.category).toBeDefined();
    });

    it('should reject missing fileSize', () => {
      const data = { ...validEvidenceData };
      delete data.fileSize;
      const evidence = new Evidence(data);
      const error = evidence.validateSync();
      expect(error.errors.fileSize).toBeDefined();
    });

    it('should reject missing sha256Hash', () => {
      const data = { ...validEvidenceData };
      delete data.sha256Hash;
      const evidence = new Evidence(data);
      const error = evidence.validateSync();
      expect(error.errors.sha256Hash).toBeDefined();
    });

    it('should reject missing encryptionIV', () => {
      const data = { ...validEvidenceData };
      delete data.encryptionIV;
      const evidence = new Evidence(data);
      const error = evidence.validateSync();
      expect(error.errors.encryptionIV).toBeDefined();
    });

    it('should reject missing encryptionAuthTag', () => {
      const data = { ...validEvidenceData };
      delete data.encryptionAuthTag;
      const evidence = new Evidence(data);
      const error = evidence.validateSync();
      expect(error.errors.encryptionAuthTag).toBeDefined();
    });

    it('should reject missing storagePath', () => {
      const data = { ...validEvidenceData };
      delete data.storagePath;
      const evidence = new Evidence(data);
      const error = evidence.validateSync();
      expect(error.errors.storagePath).toBeDefined();
    });

    it('should reject missing uploadedBy', () => {
      const data = { ...validEvidenceData };
      delete data.uploadedBy;
      const evidence = new Evidence(data);
      const error = evidence.validateSync();
      expect(error.errors.uploadedBy).toBeDefined();
    });
  });

  describe('Category enum validation', () => {
    const validCategories = ['document', 'screenshot', 'image', 'video', 'audio', 'email', 'chat_log'];

    validCategories.forEach(category => {
      it(`should accept category "${category}"`, () => {
        const evidence = new Evidence({ ...validEvidenceData, category });
        const error = evidence.validateSync();
        expect(error).toBeUndefined();
      });
    });

    it('should reject invalid category', () => {
      const evidence = new Evidence({ ...validEvidenceData, category: 'invalid_type' });
      const error = evidence.validateSync();
      expect(error.errors.category).toBeDefined();
    });
  });

  describe('Status enum validation', () => {
    const validStatuses = [
      'uploaded', 'encrypting', 'encrypted', 'hashed', 'stored',
      'analyzing', 'analyzed', 'registering', 'verified',
      'pending_verification', 'pending_analysis', 'manual_review',
      'rejected', 'registration_failed'
    ];

    validStatuses.forEach(status => {
      it(`should accept status "${status}"`, () => {
        const evidence = new Evidence({ ...validEvidenceData, status });
        const error = evidence.validateSync();
        expect(error).toBeUndefined();
      });
    });

    it('should reject invalid status', () => {
      const evidence = new Evidence({ ...validEvidenceData, status: 'invalid_status' });
      const error = evidence.validateSync();
      expect(error.errors.status).toBeDefined();
    });
  });

  describe('Reference fields', () => {
    it('should store investigationId as ObjectId', () => {
      const evidence = new Evidence(validEvidenceData);
      expect(evidence.investigationId).toBeInstanceOf(mongoose.Types.ObjectId);
    });

    it('should store uploadedBy as ObjectId', () => {
      const evidence = new Evidence(validEvidenceData);
      expect(evidence.uploadedBy).toBeInstanceOf(mongoose.Types.ObjectId);
    });
  });
});
