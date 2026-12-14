/**
 * Unit tests for IntegrityProof model
 * Tests schema validation, defaults, and constraints.
 */

const mongoose = require('mongoose');
const IntegrityProof = require('../../src/models/IntegrityProof');

describe('IntegrityProof Model', () => {
  describe('schema validation', () => {
    it('should create a valid IntegrityProof with all required fields', () => {
      const proof = new IntegrityProof({
        evidenceId: new mongoose.Types.ObjectId(),
        sha256Hash: 'a'.repeat(64),
        txHash: '0x' + 'b'.repeat(64),
        blockNumber: 12345,
        registeredAt: new Date('2024-01-15T10:30:00Z'),
        status: 'confirmed'
      });

      const error = proof.validateSync();
      expect(error).toBeUndefined();
    });

    it('should default status to pending', () => {
      const proof = new IntegrityProof({
        evidenceId: new mongoose.Types.ObjectId(),
        sha256Hash: 'a'.repeat(64),
        txHash: '0x' + 'b'.repeat(64),
        blockNumber: 1,
        registeredAt: new Date()
      });

      expect(proof.status).toBe('pending');
    });

    it('should require evidenceId', () => {
      const proof = new IntegrityProof({
        sha256Hash: 'a'.repeat(64),
        txHash: '0x' + 'b'.repeat(64),
        blockNumber: 1,
        registeredAt: new Date()
      });

      const error = proof.validateSync();
      expect(error).toBeDefined();
      expect(error.errors.evidenceId).toBeDefined();
    });

    it('should require sha256Hash', () => {
      const proof = new IntegrityProof({
        evidenceId: new mongoose.Types.ObjectId(),
        txHash: '0x' + 'b'.repeat(64),
        blockNumber: 1,
        registeredAt: new Date()
      });

      const error = proof.validateSync();
      expect(error).toBeDefined();
      expect(error.errors.sha256Hash).toBeDefined();
    });

    it('should require txHash', () => {
      const proof = new IntegrityProof({
        evidenceId: new mongoose.Types.ObjectId(),
        sha256Hash: 'a'.repeat(64),
        blockNumber: 1,
        registeredAt: new Date()
      });

      const error = proof.validateSync();
      expect(error).toBeDefined();
      expect(error.errors.txHash).toBeDefined();
    });

    it('should require blockNumber', () => {
      const proof = new IntegrityProof({
        evidenceId: new mongoose.Types.ObjectId(),
        sha256Hash: 'a'.repeat(64),
        txHash: '0x' + 'b'.repeat(64),
        registeredAt: new Date()
      });

      const error = proof.validateSync();
      expect(error).toBeDefined();
      expect(error.errors.blockNumber).toBeDefined();
    });

    it('should require registeredAt', () => {
      const proof = new IntegrityProof({
        evidenceId: new mongoose.Types.ObjectId(),
        sha256Hash: 'a'.repeat(64),
        txHash: '0x' + 'b'.repeat(64),
        blockNumber: 1
      });

      const error = proof.validateSync();
      expect(error).toBeDefined();
      expect(error.errors.registeredAt).toBeDefined();
    });

    it('should only allow valid status values', () => {
      const proof = new IntegrityProof({
        evidenceId: new mongoose.Types.ObjectId(),
        sha256Hash: 'a'.repeat(64),
        txHash: '0x' + 'b'.repeat(64),
        blockNumber: 1,
        registeredAt: new Date(),
        status: 'invalid_status'
      });

      const error = proof.validateSync();
      expect(error).toBeDefined();
      expect(error.errors.status).toBeDefined();
    });

    it('should accept confirmed status', () => {
      const proof = new IntegrityProof({
        evidenceId: new mongoose.Types.ObjectId(),
        sha256Hash: 'a'.repeat(64),
        txHash: '0x' + 'b'.repeat(64),
        blockNumber: 1,
        registeredAt: new Date(),
        status: 'confirmed'
      });

      const error = proof.validateSync();
      expect(error).toBeUndefined();
    });

    it('should accept pending status', () => {
      const proof = new IntegrityProof({
        evidenceId: new mongoose.Types.ObjectId(),
        sha256Hash: 'a'.repeat(64),
        txHash: '0x' + 'b'.repeat(64),
        blockNumber: 1,
        registeredAt: new Date(),
        status: 'pending'
      });

      const error = proof.validateSync();
      expect(error).toBeUndefined();
    });

    it('should accept failed status', () => {
      const proof = new IntegrityProof({
        evidenceId: new mongoose.Types.ObjectId(),
        sha256Hash: 'a'.repeat(64),
        txHash: '0x' + 'b'.repeat(64),
        blockNumber: 1,
        registeredAt: new Date(),
        status: 'failed'
      });

      const error = proof.validateSync();
      expect(error).toBeUndefined();
    });

    it('should reference Evidence model for evidenceId', () => {
      const schema = IntegrityProof.schema.path('evidenceId');
      expect(schema.options.ref).toBe('Evidence');
    });

    it('should have unique constraint on evidenceId', () => {
      const schema = IntegrityProof.schema.path('evidenceId');
      expect(schema.options.unique).toBe(true);
    });
  });
});
