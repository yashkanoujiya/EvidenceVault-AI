/**
 * Unit tests for EvidenceController
 * Tests upload, getById, download, verify, softDelete, and getChainOfCustody endpoints.
 */

const { upload, getById, download, verify, softDelete, getChainOfCustody } = require('../../src/controllers/evidence.controller');
const Evidence = require('../../src/models/Evidence');
const ChainOfCustody = require('../../src/models/ChainOfCustody');
const auditLogger = require('../../src/middleware/audit.logger');
const { processUpload, EvidenceUploadError } = require('../../src/services/evidence.service');
const { decrypt } = require('../../src/utils/encryption.service');

// Mock dependencies
jest.mock('../../src/models/Evidence');
jest.mock('../../src/models/ChainOfCustody');
jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));
jest.mock('../../src/services/evidence.service', () => {
  class EvidenceUploadError extends Error {
    constructor(code, message) {
      super(message);
      this.name = 'EvidenceUploadError';
      this.code = code;
    }
  }
  return {
    processUpload: jest.fn(),
    EvidenceUploadError
  };
});
jest.mock('../../src/utils/encryption.service');
jest.mock('../../src/utils/fileStorage.service', () => {
  const mockRetrieve = jest.fn();
  return jest.fn().mockImplementation(() => ({
    retrieve: mockRetrieve
  }));
});
jest.mock('../../src/utils/hash.service', () => ({
  computeHash: jest.fn()
}));

describe('EvidenceController', () => {
  let req, res;

  beforeEach(() => {
    req = {
      body: {},
      params: {},
      user: { userId: 'user123', role: 'investigator', email: 'test@example.com' },
      file: null
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      setHeader: jest.fn()
    };
    jest.clearAllMocks();
  });

  describe('upload', () => {
    it('should return 400 if no file is provided', async () => {
      req.file = null;

      await upload(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR', error: 'No file provided' })
      );
    });

    it('should return 400 if investigationId is missing', async () => {
      req.file = { buffer: Buffer.from('test'), originalname: 'test.pdf', mimetype: 'application/pdf', size: 100 };
      req.body = { category: 'document' };

      await upload(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'investigationId is required' })
      );
    });

    it('should auto-detect category from MIME type when not provided', async () => {
      req.file = { buffer: Buffer.from('test'), originalname: 'test.pdf', mimetype: 'application/pdf', size: 100 };
      req.body = { investigationId: 'inv123' };

      const mockEvidence = {
        _id: 'ev123',
        status: 'verified',
        originalFilename: 'test.pdf',
        fileSize: 100,
        sha256Hash: 'abc123hash',
        uploadedAt: new Date('2024-01-01')
      };
      processUpload.mockResolvedValue(mockEvidence);

      await upload(req, res);

      expect(processUpload).toHaveBeenCalledWith(
        req.file,
        { investigationId: 'inv123', category: 'document' },
        'user123'
      );
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('should return 201 with evidence data on successful upload', async () => {
      req.file = { buffer: Buffer.from('test'), originalname: 'test.pdf', mimetype: 'application/pdf', size: 100 };
      req.body = { investigationId: 'inv123', category: 'document' };

      const mockEvidence = {
        _id: 'ev123',
        status: 'verified',
        originalFilename: 'test.pdf',
        fileSize: 100,
        sha256Hash: 'abc123hash',
        uploadedAt: new Date('2024-01-01')
      };
      processUpload.mockResolvedValue(mockEvidence);

      await upload(req, res);

      expect(processUpload).toHaveBeenCalledWith(
        req.file,
        { investigationId: 'inv123', category: 'document' },
        'user123'
      );
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          evidenceId: 'ev123',
          status: 'verified',
          originalFilename: 'test.pdf'
        })
      );
    });

    it('should return 400 on EvidenceUploadError', async () => {
      req.file = { buffer: Buffer.from('test'), originalname: 'test.exe', mimetype: 'application/x-msdownload', size: 100 };
      req.body = { investigationId: 'inv123', category: 'document' };

      processUpload.mockRejectedValue(new EvidenceUploadError('validation_failed', 'File type not allowed'));

      await upload(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'File type not allowed', code: 'validation_failed' })
      );
    });

    it('should return 500 on unexpected error', async () => {
      req.file = { buffer: Buffer.from('test'), originalname: 'test.pdf', mimetype: 'application/pdf', size: 100 };
      req.body = { investigationId: 'inv123', category: 'document' };

      processUpload.mockRejectedValue(new Error('Database connection failed'));

      await upload(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'INTERNAL_ERROR' })
      );
    });

    it('should log successful upload to audit trail', async () => {
      req.file = { buffer: Buffer.from('test'), originalname: 'test.pdf', mimetype: 'application/pdf', size: 100 };
      req.body = { investigationId: 'inv123', category: 'document' };

      processUpload.mockResolvedValue({
        _id: 'ev123',
        status: 'verified',
        originalFilename: 'test.pdf',
        fileSize: 100,
        sha256Hash: 'abc123',
        uploadedAt: new Date()
      });

      await upload(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user123',
          actionType: 'upload',
          resourceType: 'evidence',
          outcome: 'success'
        })
      );
    });
  });

  describe('getById', () => {
    it('should return 404 if evidence not found', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      Evidence.findById.mockReturnValue({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockResolvedValue(null)
        })
      });

      await getById(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'NOT_FOUND' })
      );
    });

    it('should return 200 with evidence metadata', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      const mockEvidence = {
        _id: '507f1f77bcf86cd799439011',
        investigationId: { _id: 'inv123', title: 'Test Case', status: 'open' },
        originalFilename: 'test.pdf',
        fileType: 'application/pdf',
        category: 'document',
        fileSize: 1024,
        sha256Hash: 'abc123',
        status: 'verified',
        uploadedBy: { _id: 'user123', email: 'test@example.com', firstName: 'John', lastName: 'Doe' },
        uploadedAt: new Date('2024-01-01')
      };
      Evidence.findById.mockReturnValue({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockResolvedValue(mockEvidence)
        })
      });

      await getById(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          evidence: expect.objectContaining({
            originalFilename: 'test.pdf',
            category: 'document',
            status: 'verified'
          })
        })
      );
    });

    it('should return 400 for invalid ID format', async () => {
      req.params = { id: 'invalid-id' };
      const castError = new Error('Cast error');
      castError.name = 'CastError';
      Evidence.findById.mockReturnValue({
        populate: jest.fn().mockReturnValue({
          populate: jest.fn().mockRejectedValue(castError)
        })
      });

      await getById(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });
  });

  describe('download', () => {
    it('should return 404 if evidence not found', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      Evidence.findById.mockResolvedValue(null);

      await download(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'NOT_FOUND' })
      );
    });

    it('should return 200 with decrypted file on success', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      const mockEvidence = {
        _id: '507f1f77bcf86cd799439011',
        originalFilename: 'test.pdf',
        fileType: 'application/pdf',
        fileSize: 1024,
        storagePath: '/storage/2024/01/01/ev123.enc',
        encryptionIV: 'aabbccdd',
        encryptionAuthTag: 'eeff0011'
      };
      Evidence.findById.mockResolvedValue(mockEvidence);

      const encryptedBuffer = Buffer.from('encrypted-data');
      const decryptedBuffer = Buffer.from('decrypted-file-content');

      // Access the mock retrieve function from the mocked FileStorageService instance
      const MockFileStorageService = require('../../src/utils/fileStorage.service');
      const mockInstance = new MockFileStorageService();
      mockInstance.retrieve.mockResolvedValue(encryptedBuffer);
      decrypt.mockReturnValue(decryptedBuffer);

      await download(req, res);

      expect(decrypt).toHaveBeenCalledWith(encryptedBuffer, 'aabbccdd', 'eeff0011');
      expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/pdf');
      expect(res.setHeader).toHaveBeenCalledWith('Content-Disposition', 'attachment; filename="test.pdf"');
      expect(res.setHeader).toHaveBeenCalledWith('Content-Length', decryptedBuffer.length);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(decryptedBuffer);
    });

    it('should log download to audit trail', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      const mockEvidence = {
        _id: '507f1f77bcf86cd799439011',
        originalFilename: 'test.pdf',
        fileType: 'application/pdf',
        fileSize: 1024,
        storagePath: '/storage/test.enc',
        encryptionIV: 'aabb',
        encryptionAuthTag: 'ccdd'
      };
      Evidence.findById.mockResolvedValue(mockEvidence);

      const MockFileStorageService = require('../../src/utils/fileStorage.service');
      const mockInstance = new MockFileStorageService();
      mockInstance.retrieve.mockResolvedValue(Buffer.from('enc'));
      decrypt.mockReturnValue(Buffer.from('dec'));

      await download(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user123',
          actionType: 'download',
          resourceType: 'evidence',
          outcome: 'success'
        })
      );
    });
  });

  describe('verify', () => {
    it('should return 404 if evidence not found', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      Evidence.findById.mockResolvedValue(null);

      await verify(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'NOT_FOUND' })
      );
    });

    it('should return verified status when hashes match', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      const mockEvidence = {
        _id: '507f1f77bcf86cd799439011',
        sha256Hash: 'abc123hash',
        storagePath: '/storage/test.enc',
        encryptionIV: 'aabb',
        encryptionAuthTag: 'ccdd'
      };
      Evidence.findById.mockResolvedValue(mockEvidence);

      const MockFileStorageService = require('../../src/utils/fileStorage.service');
      const mockInstance = new MockFileStorageService();
      mockInstance.retrieve.mockResolvedValue(Buffer.from('enc'));
      decrypt.mockReturnValue(Buffer.from('original'));

      const { computeHash } = require('../../src/utils/hash.service');
      computeHash.mockReturnValue('abc123hash');

      await verify(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'verified',
          currentHash: 'abc123hash',
          originalHash: 'abc123hash'
        })
      );
    });

    it('should return tampered status when hashes do not match', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      const mockEvidence = {
        _id: '507f1f77bcf86cd799439011',
        sha256Hash: 'original-hash',
        storagePath: '/storage/test.enc',
        encryptionIV: 'aabb',
        encryptionAuthTag: 'ccdd'
      };
      Evidence.findById.mockResolvedValue(mockEvidence);

      const MockFileStorageService = require('../../src/utils/fileStorage.service');
      const mockInstance = new MockFileStorageService();
      mockInstance.retrieve.mockResolvedValue(Buffer.from('enc'));
      decrypt.mockReturnValue(Buffer.from('tampered'));

      const { computeHash } = require('../../src/utils/hash.service');
      computeHash.mockReturnValue('different-hash');

      await verify(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'tampered',
          currentHash: 'different-hash',
          originalHash: 'original-hash'
        })
      );
    });

    it('should log verification to audit trail', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      const mockEvidence = {
        _id: '507f1f77bcf86cd799439011',
        sha256Hash: 'abc123',
        storagePath: '/storage/test.enc',
        encryptionIV: 'aabb',
        encryptionAuthTag: 'ccdd'
      };
      Evidence.findById.mockResolvedValue(mockEvidence);

      const MockFileStorageService = require('../../src/utils/fileStorage.service');
      const mockInstance = new MockFileStorageService();
      mockInstance.retrieve.mockResolvedValue(Buffer.from('enc'));
      decrypt.mockReturnValue(Buffer.from('dec'));

      const { computeHash } = require('../../src/utils/hash.service');
      computeHash.mockReturnValue('abc123');

      await verify(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user123',
          actionType: 'verify',
          outcome: 'success'
        })
      );
    });
  });

  describe('softDelete', () => {
    it('should return 404 if evidence not found', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      Evidence.findById.mockResolvedValue(null);

      await softDelete(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'NOT_FOUND' })
      );
    });

    it('should soft delete evidence and return 200', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      const mockEvidence = {
        _id: '507f1f77bcf86cd799439011',
        originalFilename: 'test.pdf',
        status: 'verified',
        save: jest.fn().mockResolvedValue(true)
      };
      Evidence.findById.mockResolvedValue(mockEvidence);

      await softDelete(req, res);

      expect(mockEvidence.status).toBe('rejected');
      expect(mockEvidence.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: true })
      );
    });

    it('should log deletion to audit trail', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      const mockEvidence = {
        _id: '507f1f77bcf86cd799439011',
        originalFilename: 'test.pdf',
        status: 'verified',
        save: jest.fn().mockResolvedValue(true)
      };
      Evidence.findById.mockResolvedValue(mockEvidence);

      await softDelete(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user123',
          actionType: 'delete',
          resourceType: 'evidence',
          outcome: 'success'
        })
      );
    });

    it('should return 400 for invalid ID format', async () => {
      req.params = { id: 'invalid' };
      const castError = new Error('Cast error');
      castError.name = 'CastError';
      Evidence.findById.mockRejectedValue(castError);

      await softDelete(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });
  });

  describe('getChainOfCustody', () => {
    it('should return 404 if evidence not found', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      Evidence.findById.mockResolvedValue(null);

      await getChainOfCustody(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'NOT_FOUND' })
      );
    });

    it('should return 200 with chain-of-custody entries', async () => {
      req.params = { id: '507f1f77bcf86cd799439011' };
      Evidence.findById.mockResolvedValue({ _id: '507f1f77bcf86cd799439011' });

      const mockChain = [
        {
          _id: 'entry1',
          action: 'upload',
          actorId: { _id: 'user123', email: 'test@example.com', firstName: 'John', lastName: 'Doe' },
          timestamp: new Date('2024-01-01T10:00:00Z'),
          details: { filename: 'test.pdf' },
          previousEntryHash: '0000'
        },
        {
          _id: 'entry2',
          action: 'encrypt',
          actorId: { _id: 'user123', email: 'test@example.com', firstName: 'John', lastName: 'Doe' },
          timestamp: new Date('2024-01-01T10:00:01Z'),
          details: {},
          previousEntryHash: 'hash1'
        }
      ];

      ChainOfCustody.find.mockReturnValue({
        populate: jest.fn().mockReturnValue({
          sort: jest.fn().mockResolvedValue(mockChain)
        })
      });

      await getChainOfCustody(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          evidenceId: '507f1f77bcf86cd799439011',
          chainOfCustody: expect.arrayContaining([
            expect.objectContaining({ action: 'upload' }),
            expect.objectContaining({ action: 'encrypt' })
          ])
        })
      );
    });

    it('should return 400 for invalid ID format', async () => {
      req.params = { id: 'invalid' };
      const castError = new Error('Cast error');
      castError.name = 'CastError';
      Evidence.findById.mockRejectedValue(castError);

      await getChainOfCustody(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });
  });
});
