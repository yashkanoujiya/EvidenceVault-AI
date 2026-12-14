/**
 * Unit tests for hash.service.js
 * Tests SHA-256 hash computation and verification.
 * 
 * Requirements: 3.1, 5.3
 */

const crypto = require('crypto');
const { computeHash, verifyHash } = require('../../src/utils/hash.service');

describe('HashService', () => {
  describe('computeHash', () => {
    it('should return a 64-character lowercase hex string', () => {
      const buffer = Buffer.from('test content');
      const hash = computeHash(buffer);

      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it('should compute correct SHA-256 hash for known input', () => {
      // Known SHA-256 hash of empty string
      const emptyBuffer = Buffer.from('');
      const expectedEmptyHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
      expect(computeHash(emptyBuffer)).toBe(expectedEmptyHash);
    });

    it('should compute correct SHA-256 hash for "hello world"', () => {
      const buffer = Buffer.from('hello world');
      const expectedHash = crypto.createHash('sha256').update('hello world').digest('hex');
      expect(computeHash(buffer)).toBe(expectedHash);
    });

    it('should produce the same hash for the same content', () => {
      const content = Buffer.from('identical content');
      const hash1 = computeHash(content);
      const hash2 = computeHash(content);

      expect(hash1).toBe(hash2);
    });

    it('should produce different hashes for different content', () => {
      const buffer1 = Buffer.from('content A');
      const buffer2 = Buffer.from('content B');

      expect(computeHash(buffer1)).not.toBe(computeHash(buffer2));
    });

    it('should handle binary data correctly', () => {
      const binaryBuffer = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0xfd]);
      const hash = computeHash(binaryBuffer);

      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it('should handle large buffers', () => {
      // 1MB buffer
      const largeBuffer = Buffer.alloc(1024 * 1024, 'a');
      const hash = computeHash(largeBuffer);

      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it('should throw an error if input is not a Buffer', () => {
      expect(() => computeHash('not a buffer')).toThrow('Input must be a Buffer');
      expect(() => computeHash(123)).toThrow('Input must be a Buffer');
      expect(() => computeHash(null)).toThrow('Input must be a Buffer');
      expect(() => computeHash(undefined)).toThrow('Input must be a Buffer');
      expect(() => computeHash({})).toThrow('Input must be a Buffer');
    });
  });

  describe('verifyHash', () => {
    it('should return true when hash matches', () => {
      const buffer = Buffer.from('test content');
      const hash = computeHash(buffer);

      expect(verifyHash(buffer, hash)).toBe(true);
    });

    it('should return false when hash does not match', () => {
      const buffer = Buffer.from('test content');
      const wrongHash = 'a'.repeat(64);

      expect(verifyHash(buffer, wrongHash)).toBe(false);
    });

    it('should be case-insensitive for expected hash', () => {
      const buffer = Buffer.from('test content');
      const hash = computeHash(buffer);
      const upperHash = hash.toUpperCase();

      expect(verifyHash(buffer, upperHash)).toBe(true);
    });

    it('should detect tampered content', () => {
      const originalBuffer = Buffer.from('original evidence file');
      const originalHash = computeHash(originalBuffer);

      const tamperedBuffer = Buffer.from('tampered evidence file');

      expect(verifyHash(tamperedBuffer, originalHash)).toBe(false);
    });

    it('should verify empty buffer with correct hash', () => {
      const emptyBuffer = Buffer.from('');
      const emptyHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

      expect(verifyHash(emptyBuffer, emptyHash)).toBe(true);
    });

    it('should throw an error if buffer is not a Buffer', () => {
      const validHash = 'a'.repeat(64);

      expect(() => verifyHash('not a buffer', validHash)).toThrow('Input must be a Buffer');
      expect(() => verifyHash(null, validHash)).toThrow('Input must be a Buffer');
    });

    it('should throw an error if expectedHash is not a valid hex string', () => {
      const buffer = Buffer.from('test');

      expect(() => verifyHash(buffer, 'not-a-hash')).toThrow('Expected hash must be a valid 64-character hex string');
      expect(() => verifyHash(buffer, 'abc')).toThrow('Expected hash must be a valid 64-character hex string');
      expect(() => verifyHash(buffer, 123)).toThrow('Expected hash must be a valid 64-character hex string');
      expect(() => verifyHash(buffer, null)).toThrow('Expected hash must be a valid 64-character hex string');
      // 63 characters - too short
      expect(() => verifyHash(buffer, 'a'.repeat(63))).toThrow('Expected hash must be a valid 64-character hex string');
      // 65 characters - too long
      expect(() => verifyHash(buffer, 'a'.repeat(65))).toThrow('Expected hash must be a valid 64-character hex string');
      // Invalid hex characters
      expect(() => verifyHash(buffer, 'g'.repeat(64))).toThrow('Expected hash must be a valid 64-character hex string');
    });
  });
});
