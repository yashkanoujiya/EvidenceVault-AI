/**
 * FileStorageService
 * Manages encrypted file persistence to disk with organized path structure.
 * Files are stored as: {STORAGE_PATH}/{YYYY}/{MM}/{DD}/{evidenceId}.enc
 */

const fs = require('fs').promises;
const path = require('path');
const appConfig = require('../config/app.config');

class FileStorageService {
  constructor(basePath) {
    this.basePath = basePath || appConfig.storagePath;
  }

  /**
   * Build an organized storage path based on current date and evidence ID.
   * Format: {basePath}/{YYYY}/{MM}/{DD}/{evidenceId}.enc
   * @param {string} evidenceId - Unique evidence identifier
   * @returns {string} Full file path for storage
   */
  _buildStoragePath(evidenceId) {
    const now = new Date();
    const year = now.getFullYear().toString();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');

    return path.join(this.basePath, year, month, day, `${evidenceId}.enc`);
  }

  /**
   * Store an encrypted buffer to disk under an organized path.
   * @param {Buffer} encryptedBuffer - The encrypted file data
   * @param {string} evidenceId - Unique evidence identifier
   * @returns {Promise<string>} The storage path where the file was written
   */
  async store(encryptedBuffer, evidenceId) {
    if (!Buffer.isBuffer(encryptedBuffer)) {
      throw new Error('encryptedBuffer must be a Buffer');
    }
    if (!evidenceId || typeof evidenceId !== 'string') {
      throw new Error('evidenceId must be a non-empty string');
    }

    const storagePath = this._buildStoragePath(evidenceId);
    const dir = path.dirname(storagePath);

    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(storagePath, encryptedBuffer);

    return storagePath;
  }

  /**
   * Retrieve an encrypted file from disk.
   * @param {string} storagePath - The path where the file is stored
   * @returns {Promise<Buffer>} The encrypted file buffer
   */
  async retrieve(storagePath) {
    if (!storagePath || typeof storagePath !== 'string') {
      throw new Error('storagePath must be a non-empty string');
    }

    try {
      const buffer = await fs.readFile(storagePath);
      return buffer;
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new Error(`File not found at path: ${storagePath}`);
      }
      throw error;
    }
  }

  /**
   * Delete an encrypted file from disk.
   * @param {string} storagePath - The path of the file to remove
   * @returns {Promise<void>}
   */
  async delete(storagePath) {
    if (!storagePath || typeof storagePath !== 'string') {
      throw new Error('storagePath must be a non-empty string');
    }

    try {
      await fs.unlink(storagePath);
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new Error(`File not found at path: ${storagePath}`);
      }
      throw error;
    }
  }
}

module.exports = FileStorageService;
