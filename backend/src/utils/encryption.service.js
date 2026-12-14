'use strict';

const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16; // 16 bytes for AES-GCM
const AUTH_TAG_LENGTH = 16; // 16 bytes (128 bits) auth tag

/**
 * Get the encryption key from environment variables.
 * The key must be a 256-bit (32-byte) hex-encoded string.
 * @returns {Buffer} The encryption key as a Buffer
 * @throws {Error} If the key is missing or invalid
 */
function getEncryptionKey() {
  const keyHex = process.env.ENCRYPTION_KEY;
  if (!keyHex) {
    throw new Error('ENCRYPTION_KEY environment variable is not set');
  }
  const keyBuffer = Buffer.from(keyHex, 'hex');
  if (keyBuffer.length !== 32) {
    throw new Error('ENCRYPTION_KEY must be a 256-bit (32-byte) hex-encoded string');
  }
  return keyBuffer;
}

/**
 * Encrypt a buffer using AES-256-GCM.
 * Generates a random 16-byte IV for each encryption operation.
 *
 * @param {Buffer} buffer - The plaintext data to encrypt
 * @returns {{ encryptedData: Buffer, iv: string, authTag: string }}
 *   encryptedData - The encrypted ciphertext as a Buffer
 *   iv - The initialization vector as a hex string
 *   authTag - The authentication tag as a hex string
 */
function encrypt(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('Input must be a Buffer');
  }

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);

  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH
  });

  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    encryptedData: encrypted,
    iv: iv.toString('hex'),
    authTag: authTag.toString('hex')
  };
}

/**
 * Decrypt data encrypted with AES-256-GCM.
 * Verifies the authentication tag to ensure data integrity.
 *
 * @param {Buffer} encryptedData - The ciphertext to decrypt
 * @param {string} iv - The initialization vector as a hex string
 * @param {string} authTag - The authentication tag as a hex string
 * @returns {Buffer} The decrypted plaintext data
 * @throws {Error} If decryption fails or auth tag verification fails
 */
function decrypt(encryptedData, iv, authTag) {
  if (!Buffer.isBuffer(encryptedData)) {
    throw new Error('encryptedData must be a Buffer');
  }
  if (!iv || typeof iv !== 'string') {
    throw new Error('iv must be a hex string');
  }
  if (!authTag || typeof authTag !== 'string') {
    throw new Error('authTag must be a hex string');
  }

  const key = getEncryptionKey();
  const ivBuffer = Buffer.from(iv, 'hex');
  const authTagBuffer = Buffer.from(authTag, 'hex');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, ivBuffer, {
    authTagLength: AUTH_TAG_LENGTH
  });
  decipher.setAuthTag(authTagBuffer);

  const decrypted = Buffer.concat([decipher.update(encryptedData), decipher.final()]);

  return decrypted;
}

module.exports = {
  encrypt,
  decrypt
};
