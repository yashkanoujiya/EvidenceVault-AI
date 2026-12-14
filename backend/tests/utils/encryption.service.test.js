'use strict';

const crypto = require('crypto');

// Set a valid 256-bit hex key for testing before requiring the service
const TEST_KEY = crypto.randomBytes(32).toString('hex');
process.env.ENCRYPTION_KEY = TEST_KEY;

const { encrypt, decrypt } = require('../../src/utils/encryption.service');

describe('EncryptionService', () => {
  describe('encrypt', () => {
    it('should encrypt a buffer and return encryptedData, iv, and authTag', () => {
      const plaintext = Buffer.from('Hello, EvidenceVault!');
      const result = encrypt(plaintext);

      expect(result).toHaveProperty('encryptedData');
      expect(result).toHaveProperty('iv');
      expect(result).toHaveProperty('authTag');
      expect(Buffer.isBuffer(result.encryptedData)).toBe(true);
      expect(typeof result.iv).toBe('string');
      expect(typeof result.authTag).toBe('string');
    });

    it('should return a 16-byte IV as a 32-character hex string', () => {
      const plaintext = Buffer.from('test data');
      const result = encrypt(plaintext);

      expect(result.iv).toHaveLength(32); // 16 bytes = 32 hex chars
    });

    it('should return a 16-byte authTag as a 32-character hex string', () => {
      const plaintext = Buffer.from('test data');
      const result = encrypt(plaintext);

      expect(result.authTag).toHaveLength(32); // 16 bytes = 32 hex chars
    });

    it('should produce different IVs for each encryption of the same data', () => {
      const plaintext = Buffer.from('same data');
      const result1 = encrypt(plaintext);
      const result2 = encrypt(plaintext);

      expect(result1.iv).not.toEqual(result2.iv);
    });

    it('should produce different ciphertext for each encryption of the same data', () => {
      const plaintext = Buffer.from('same data');
      const result1 = encrypt(plaintext);
      const result2 = encrypt(plaintext);

      expect(result1.encryptedData.equals(result2.encryptedData)).toBe(false);
    });

    it('should throw an error if input is not a Buffer', () => {
      expect(() => encrypt('not a buffer')).toThrow('Input must be a Buffer');
      expect(() => encrypt(123)).toThrow('Input must be a Buffer');
      expect(() => encrypt(null)).toThrow('Input must be a Buffer');
    });

    it('should handle empty buffer', () => {
      const plaintext = Buffer.alloc(0);
      const result = encrypt(plaintext);

      expect(result.encryptedData).toBeDefined();
      expect(result.iv).toHaveLength(32);
      expect(result.authTag).toHaveLength(32);
    });
  });

  describe('decrypt', () => {
    it('should decrypt data back to the original plaintext', () => {
      const plaintext = Buffer.from('Hello, EvidenceVault!');
      const { encryptedData, iv, authTag } = encrypt(plaintext);

      const decrypted = decrypt(encryptedData, iv, authTag);

      expect(decrypted.equals(plaintext)).toBe(true);
    });

    it('should handle binary data correctly', () => {
      const binaryData = crypto.randomBytes(1024);
      const { encryptedData, iv, authTag } = encrypt(binaryData);

      const decrypted = decrypt(encryptedData, iv, authTag);

      expect(decrypted.equals(binaryData)).toBe(true);
    });

    it('should handle large buffers', () => {
      const largeData = crypto.randomBytes(1024 * 1024); // 1 MB
      const { encryptedData, iv, authTag } = encrypt(largeData);

      const decrypted = decrypt(encryptedData, iv, authTag);

      expect(decrypted.equals(largeData)).toBe(true);
    });

    it('should handle empty buffer roundtrip', () => {
      const plaintext = Buffer.alloc(0);
      const { encryptedData, iv, authTag } = encrypt(plaintext);

      const decrypted = decrypt(encryptedData, iv, authTag);

      expect(decrypted.equals(plaintext)).toBe(true);
    });

    it('should throw an error if authTag is tampered with', () => {
      const plaintext = Buffer.from('sensitive evidence data');
      const { encryptedData, iv, authTag } = encrypt(plaintext);

      // Tamper with the auth tag
      const tamperedAuthTag = 'a'.repeat(32);

      expect(() => decrypt(encryptedData, iv, tamperedAuthTag)).toThrow();
    });

    it('should throw an error if ciphertext is tampered with', () => {
      const plaintext = Buffer.from('sensitive evidence data');
      const { encryptedData, iv, authTag } = encrypt(plaintext);

      // Tamper with the encrypted data
      const tamperedData = Buffer.from(encryptedData);
      tamperedData[0] = tamperedData[0] ^ 0xff;

      expect(() => decrypt(tamperedData, iv, authTag)).toThrow();
    });

    it('should throw an error if IV is wrong', () => {
      const plaintext = Buffer.from('sensitive evidence data');
      const { encryptedData, iv, authTag } = encrypt(plaintext);

      // Use a different IV
      const wrongIv = crypto.randomBytes(16).toString('hex');

      expect(() => decrypt(encryptedData, wrongIv, authTag)).toThrow();
    });

    it('should throw an error if encryptedData is not a Buffer', () => {
      expect(() => decrypt('not a buffer', 'aa'.repeat(16), 'bb'.repeat(16))).toThrow(
        'encryptedData must be a Buffer'
      );
    });

    it('should throw an error if iv is not a string', () => {
      expect(() => decrypt(Buffer.from('data'), null, 'bb'.repeat(16))).toThrow(
        'iv must be a hex string'
      );
    });

    it('should throw an error if authTag is not a string', () => {
      expect(() => decrypt(Buffer.from('data'), 'aa'.repeat(16), null)).toThrow(
        'authTag must be a hex string'
      );
    });
  });

  describe('encrypt/decrypt roundtrip', () => {
    it('should roundtrip various data sizes correctly', () => {
      const sizes = [1, 16, 100, 1000, 10000];

      for (const size of sizes) {
        const data = crypto.randomBytes(size);
        const { encryptedData, iv, authTag } = encrypt(data);
        const decrypted = decrypt(encryptedData, iv, authTag);

        expect(decrypted.equals(data)).toBe(true);
      }
    });

    it('should roundtrip UTF-8 text correctly', () => {
      const text = 'Evidence: 日本語テスト 🔒 encrypted data with special chars: <>&"\'';
      const plaintext = Buffer.from(text, 'utf8');
      const { encryptedData, iv, authTag } = encrypt(plaintext);
      const decrypted = decrypt(encryptedData, iv, authTag);

      expect(decrypted.toString('utf8')).toEqual(text);
    });
  });

  describe('key validation', () => {
    it('should throw if ENCRYPTION_KEY is not set', () => {
      const originalKey = process.env.ENCRYPTION_KEY;
      delete process.env.ENCRYPTION_KEY;

      expect(() => encrypt(Buffer.from('test'))).toThrow(
        'ENCRYPTION_KEY environment variable is not set'
      );

      process.env.ENCRYPTION_KEY = originalKey;
    });

    it('should throw if ENCRYPTION_KEY is not 32 bytes', () => {
      const originalKey = process.env.ENCRYPTION_KEY;
      process.env.ENCRYPTION_KEY = 'abcd'; // Too short

      expect(() => encrypt(Buffer.from('test'))).toThrow(
        'ENCRYPTION_KEY must be a 256-bit (32-byte) hex-encoded string'
      );

      process.env.ENCRYPTION_KEY = originalKey;
    });
  });
});
