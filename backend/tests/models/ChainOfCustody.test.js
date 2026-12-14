/**
 * Unit tests for ChainOfCustody model
 * Tests schema validation, defaults, enum constraints, and index configuration.
 */

const mongoose = require('mongoose');
const ChainOfCustody = require('../../src/models/ChainOfCustody');

describe('ChainOfCustody Model', () => {
  describe('Schema validation', () => {
    it('should require evidenceId', () => {
      const entry = new ChainOfCustody({
        action: 'upload',
        actorId: new mongoose.Types.ObjectId(),
        previousEntryHash: 'abc123'
      });
      const errors = entry.validateSync();
      expect(errors.errors.evidenceId).toBeDefined();
      expect(errors.errors.evidenceId.kind).toBe('required');
    });

    it('should require action', () => {
      const entry = new ChainOfCustody({
        evidenceId: new mongoose.Types.ObjectId(),
        actorId: new mongoose.Types.ObjectId(),
        previousEntryHash: 'abc123'
      });
      const errors = entry.validateSync();
      expect(errors.errors.action).toBeDefined();
      expect(errors.errors.action.kind).toBe('required');
    });

    it('should require actorId', () => {
      const entry = new ChainOfCustody({
        evidenceId: new mongoose.Types.ObjectId(),
        action: 'upload',
        previousEntryHash: 'abc123'
      });
      const errors = entry.validateSync();
      expect(errors.errors.actorId).toBeDefined();
      expect(errors.errors.actorId.kind).toBe('required');
    });

    it('should require previousEntryHash', () => {
      const entry = new ChainOfCustody({
        evidenceId: new mongoose.Types.ObjectId(),
        action: 'upload',
        actorId: new mongoose.Types.ObjectId()
      });
      const errors = entry.validateSync();
      expect(errors.errors.previousEntryHash).toBeDefined();
      expect(errors.errors.previousEntryHash.kind).toBe('required');
    });

    it('should pass validation with all required fields', () => {
      const entry = new ChainOfCustody({
        evidenceId: new mongoose.Types.ObjectId(),
        action: 'upload',
        actorId: new mongoose.Types.ObjectId(),
        previousEntryHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
      });
      const errors = entry.validateSync();
      expect(errors).toBeUndefined();
    });
  });

  describe('Action enum validation', () => {
    const validActions = [
      'upload', 'encrypt', 'hash', 'store', 'analyze',
      'register', 'verify', 'access', 'download', 'delete', 'report_generated'
    ];

    it('should accept all valid action values', () => {
      validActions.forEach(action => {
        const entry = new ChainOfCustody({
          evidenceId: new mongoose.Types.ObjectId(),
          action,
          actorId: new mongoose.Types.ObjectId(),
          previousEntryHash: 'somehash'
        });
        const errors = entry.validateSync();
        expect(errors).toBeUndefined();
      });
    });

    it('should reject invalid action values', () => {
      const entry = new ChainOfCustody({
        evidenceId: new mongoose.Types.ObjectId(),
        action: 'invalid_action',
        actorId: new mongoose.Types.ObjectId(),
        previousEntryHash: 'somehash'
      });
      const errors = entry.validateSync();
      expect(errors.errors.action).toBeDefined();
      expect(errors.errors.action.kind).toBe('enum');
    });
  });

  describe('Default values', () => {
    it('should default timestamp to current date', () => {
      const before = new Date();
      const entry = new ChainOfCustody({
        evidenceId: new mongoose.Types.ObjectId(),
        action: 'upload',
        actorId: new mongoose.Types.ObjectId(),
        previousEntryHash: 'somehash'
      });
      const after = new Date();
      expect(entry.timestamp.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(entry.timestamp.getTime()).toBeLessThanOrEqual(after.getTime());
    });

    it('should default details to empty object', () => {
      const entry = new ChainOfCustody({
        evidenceId: new mongoose.Types.ObjectId(),
        action: 'upload',
        actorId: new mongoose.Types.ObjectId(),
        previousEntryHash: 'somehash'
      });
      expect(entry.details).toEqual({});
    });
  });

  describe('Details field', () => {
    it('should accept arbitrary mixed data', () => {
      const details = {
        outcome: 'success',
        fileSize: 1024,
        metadata: { format: 'png', width: 800 }
      };
      const entry = new ChainOfCustody({
        evidenceId: new mongoose.Types.ObjectId(),
        action: 'upload',
        actorId: new mongoose.Types.ObjectId(),
        previousEntryHash: 'somehash',
        details
      });
      expect(entry.details).toEqual(details);
    });
  });

  describe('Reference fields', () => {
    it('should store evidenceId as ObjectId', () => {
      const evidenceId = new mongoose.Types.ObjectId();
      const entry = new ChainOfCustody({
        evidenceId,
        action: 'verify',
        actorId: new mongoose.Types.ObjectId(),
        previousEntryHash: 'somehash'
      });
      expect(entry.evidenceId.toString()).toBe(evidenceId.toString());
    });

    it('should store actorId as ObjectId', () => {
      const actorId = new mongoose.Types.ObjectId();
      const entry = new ChainOfCustody({
        evidenceId: new mongoose.Types.ObjectId(),
        action: 'access',
        actorId,
        previousEntryHash: 'somehash'
      });
      expect(entry.actorId.toString()).toBe(actorId.toString());
    });
  });

  describe('Timestamp field', () => {
    it('should accept a custom timestamp', () => {
      const customDate = new Date('2024-06-15T10:30:00.000Z');
      const entry = new ChainOfCustody({
        evidenceId: new mongoose.Types.ObjectId(),
        action: 'register',
        actorId: new mongoose.Types.ObjectId(),
        previousEntryHash: 'somehash',
        timestamp: customDate
      });
      expect(entry.timestamp).toEqual(customDate);
    });
  });

  describe('Index configuration', () => {
    it('should have a compound index on evidenceId and timestamp', () => {
      const indexes = ChainOfCustody.schema.indexes();
      const compoundIndex = indexes.find(
        ([fields]) => fields.evidenceId === 1 && fields.timestamp === 1
      );
      expect(compoundIndex).toBeDefined();
    });
  });
});
