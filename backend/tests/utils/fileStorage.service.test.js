/**
 * Unit tests for FileStorageService
 */

const fs = require('fs').promises;
const path = require('path');
const os = require('os');
const FileStorageService = require('../../src/utils/fileStorage.service');

describe('FileStorageService', () => {
  let service;
  let testBasePath;

  beforeEach(async () => {
    // Create a unique temp directory for each test
    testBasePath = await fs.mkdtemp(path.join(os.tmpdir(), 'ev-storage-'));
    service = new FileStorageService(testBasePath);
  });

  afterEach(async () => {
    // Clean up temp directory
    await fs.rm(testBasePath, { recursive: true, force: true });
  });

  describe('store', () => {
    it('should write encrypted buffer to disk and return storage path', async () => {
      const buffer = Buffer.from('encrypted-data-content');
      const evidenceId = 'evidence-123';

      const storagePath = await service.store(buffer, evidenceId);

      expect(storagePath).toContain(evidenceId);
      expect(storagePath).toEndWith('.enc');

      const fileContent = await fs.readFile(storagePath);
      expect(fileContent).toEqual(buffer);
    });

    it('should organize files by date (YYYY/MM/DD)', async () => {
      const buffer = Buffer.from('test-data');
      const evidenceId = 'evidence-456';

      const storagePath = await service.store(buffer, evidenceId);

      const now = new Date();
      const year = now.getFullYear().toString();
      const month = String(now.getMonth() + 1).padStart(2, '0');
      const day = String(now.getDate()).padStart(2, '0');

      expect(storagePath).toContain(path.join(year, month, day));
    });

    it('should create directories recursively if they do not exist', async () => {
      const buffer = Buffer.from('test-data');
      const evidenceId = 'evidence-789';

      const storagePath = await service.store(buffer, evidenceId);
      const dir = path.dirname(storagePath);

      const stat = await fs.stat(dir);
      expect(stat.isDirectory()).toBe(true);
    });

    it('should throw error if encryptedBuffer is not a Buffer', async () => {
      await expect(service.store('not-a-buffer', 'id-1'))
        .rejects.toThrow('encryptedBuffer must be a Buffer');
    });

    it('should throw error if evidenceId is empty', async () => {
      const buffer = Buffer.from('data');
      await expect(service.store(buffer, ''))
        .rejects.toThrow('evidenceId must be a non-empty string');
    });

    it('should throw error if evidenceId is not a string', async () => {
      const buffer = Buffer.from('data');
      await expect(service.store(buffer, 123))
        .rejects.toThrow('evidenceId must be a non-empty string');
    });

    it('should handle large buffers', async () => {
      const largeBuffer = Buffer.alloc(1024 * 1024, 0xAB); // 1MB
      const evidenceId = 'large-evidence';

      const storagePath = await service.store(largeBuffer, evidenceId);
      const retrieved = await fs.readFile(storagePath);

      expect(retrieved).toEqual(largeBuffer);
    });
  });

  describe('retrieve', () => {
    it('should read encrypted file from disk and return buffer', async () => {
      const buffer = Buffer.from('encrypted-content-to-retrieve');
      const evidenceId = 'evidence-retrieve';

      const storagePath = await service.store(buffer, evidenceId);
      const retrieved = await service.retrieve(storagePath);

      expect(retrieved).toEqual(buffer);
    });

    it('should throw error if file does not exist', async () => {
      const fakePath = path.join(testBasePath, 'nonexistent', 'file.enc');

      await expect(service.retrieve(fakePath))
        .rejects.toThrow('File not found at path:');
    });

    it('should throw error if storagePath is empty', async () => {
      await expect(service.retrieve(''))
        .rejects.toThrow('storagePath must be a non-empty string');
    });

    it('should throw error if storagePath is not a string', async () => {
      await expect(service.retrieve(null))
        .rejects.toThrow('storagePath must be a non-empty string');
    });
  });

  describe('delete', () => {
    it('should remove file from disk', async () => {
      const buffer = Buffer.from('data-to-delete');
      const evidenceId = 'evidence-delete';

      const storagePath = await service.store(buffer, evidenceId);

      // Verify file exists
      await expect(fs.access(storagePath)).resolves.toBeUndefined();

      await service.delete(storagePath);

      // Verify file is gone
      await expect(fs.access(storagePath)).rejects.toThrow();
    });

    it('should throw error if file does not exist', async () => {
      const fakePath = path.join(testBasePath, 'nonexistent', 'file.enc');

      await expect(service.delete(fakePath))
        .rejects.toThrow('File not found at path:');
    });

    it('should throw error if storagePath is empty', async () => {
      await expect(service.delete(''))
        .rejects.toThrow('storagePath must be a non-empty string');
    });

    it('should throw error if storagePath is not a string', async () => {
      await expect(service.delete(undefined))
        .rejects.toThrow('storagePath must be a non-empty string');
    });
  });

  describe('_buildStoragePath', () => {
    it('should return path with .enc extension', () => {
      const storagePath = service._buildStoragePath('test-id');
      expect(storagePath).toEndWith('.enc');
    });

    it('should include the evidence ID in the filename', () => {
      const storagePath = service._buildStoragePath('my-evidence-id');
      expect(path.basename(storagePath)).toBe('my-evidence-id.enc');
    });

    it('should use the configured base path', () => {
      const storagePath = service._buildStoragePath('test-id');
      expect(storagePath.startsWith(testBasePath)).toBe(true);
    });
  });

  describe('constructor', () => {
    it('should use provided basePath', () => {
      const customPath = '/custom/storage/path';
      const customService = new FileStorageService(customPath);
      expect(customService.basePath).toBe(customPath);
    });

    it('should fall back to appConfig.storagePath when no basePath provided', () => {
      const defaultService = new FileStorageService();
      expect(defaultService.basePath).toBeDefined();
    });
  });
});

// Custom matcher for string ending
expect.extend({
  toEndWith(received, suffix) {
    const pass = received.endsWith(suffix);
    return {
      message: () => `expected "${received}" to end with "${suffix}"`,
      pass
    };
  }
});
