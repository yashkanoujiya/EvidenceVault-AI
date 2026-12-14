/**
 * Unit tests for RecoveryToken model
 * Tests schema validation, defaults, indexes, and constraints.
 */

const mongoose = require('mongoose');
const RecoveryToken = require('../../src/models/RecoveryToken');

describe('RecoveryToken Model', () => {
  describe('schema validation', () => {
    it('should create a valid RecoveryToken with all required fields', () => {
      const token = new RecoveryToken({
        userId: new mongoose.Types.ObjectId(),
        tokenHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000)
      });

      const error = token.validateSync();
      expect(error).toBeUndefined();
    });

    it('should default consumedAt to null', () => {
      const token = new RecoveryToken({
        userId: new mongoose.Types.ObjectId(),
        tokenHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000)
      });

      expect(token.consumedAt).toBeNull();
    });

    it('should default createdAt to current time', () => {
      const before = Date.now();
      const token = new RecoveryToken({
        userId: new mongoose.Types.ObjectId(),
        tokenHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000)
      });
      const after = Date.now();

      expect(token.createdAt).toBeInstanceOf(Date);
      expect(token.createdAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(token.createdAt.getTime()).toBeLessThanOrEqual(after);
    });

    it('should require userId', () => {
      const token = new RecoveryToken({
        tokenHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000)
      });

      const error = token.validateSync();
      expect(error).toBeDefined();
      expect(error.errors.userId).toBeDefined();
    });

    it('should require tokenHash', () => {
      const token = new RecoveryToken({
        userId: new mongoose.Types.ObjectId(),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000)
      });

      const error = token.validateSync();
      expect(error).toBeDefined();
      expect(error.errors.tokenHash).toBeDefined();
    });

    it('should require expiresAt', () => {
      const token = new RecoveryToken({
        userId: new mongoose.Types.ObjectId(),
        tokenHash: 'a'.repeat(64)
      });

      const error = token.validateSync();
      expect(error).toBeDefined();
      expect(error.errors.expiresAt).toBeDefined();
    });

    it('should accept a Date value for consumedAt', () => {
      const consumedAt = new Date();
      const token = new RecoveryToken({
        userId: new mongoose.Types.ObjectId(),
        tokenHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        consumedAt
      });

      const error = token.validateSync();
      expect(error).toBeUndefined();
      expect(token.consumedAt).toEqual(consumedAt);
    });

    it('should reference User model for userId', () => {
      const schema = RecoveryToken.schema.path('userId');
      expect(schema.options.ref).toBe('User');
    });

    it('should have unique constraint on tokenHash', () => {
      const schema = RecoveryToken.schema.path('tokenHash');
      expect(schema.options.unique).toBe(true);
    });
  });

  describe('indexes', () => {
    const indexes = RecoveryToken.schema.indexes();

    it('should declare a partial unique index on userId where consumedAt is null', () => {
      const partialUnique = indexes.find(([fields, options]) => {
        return (
          fields.userId === 1 &&
          options &&
          options.unique === true &&
          options.partialFilterExpression &&
          options.partialFilterExpression.consumedAt === null
        );
      });

      expect(partialUnique).toBeDefined();
    });

    it('should declare a TTL index on expiresAt', () => {
      const ttl = indexes.find(([fields, options]) => {
        return (
          fields.expiresAt === 1 &&
          options &&
          typeof options.expireAfterSeconds === 'number'
        );
      });

      expect(ttl).toBeDefined();
      expect(ttl[1].expireAfterSeconds).toBe(0);
    });
  });
});
