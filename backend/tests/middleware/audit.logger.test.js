/**
 * Unit tests for AuditLogger Service
 * Tests append-only logging, tamper-evident hash chaining,
 * query functionality, and chain verification.
 * 
 * Requirements: 7.3, 7.5
 */

const mongoose = require('mongoose');

// Mock the AuditLog model
jest.mock('../../src/models/AuditLog');
const AuditLog = require('../../src/models/AuditLog');

const { computeHash } = require('../../src/utils/hash.service');
const auditLogger = require('../../src/middleware/audit.logger');

describe('AuditLogger Service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('log()', () => {
    it('should create an audit log entry with all required fields', async () => {
      const mockEntry = {
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId().toString(),
        actionType: 'upload',
        resourceType: 'evidence',
        resourceId: new mongoose.Types.ObjectId().toString(),
        outcome: 'success',
        details: { previousEntryHash: expect.any(String) },
        timestamp: new Date()
      };

      // Mock findOne to return null (no previous entries - genesis)
      AuditLog.findOne.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null)
        })
      });

      AuditLog.create.mockResolvedValue(mockEntry);

      const result = await auditLogger.log({
        userId: mockEntry.userId,
        actionType: 'upload',
        resourceType: 'evidence',
        resourceId: mockEntry.resourceId,
        outcome: 'success'
      });

      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: mockEntry.userId,
          actionType: 'upload',
          resourceType: 'evidence',
          resourceId: mockEntry.resourceId,
          outcome: 'success',
          details: expect.objectContaining({
            previousEntryHash: expect.any(String)
          }),
          timestamp: expect.any(Date)
        })
      );
      expect(result).toEqual(mockEntry);
    });

    it('should include genesis hash when no previous entries exist', async () => {
      AuditLog.findOne.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null)
        })
      });

      AuditLog.create.mockResolvedValue({});

      const genesisHash = computeHash(Buffer.from('GENESIS', 'utf8'));

      await auditLogger.log({
        userId: new mongoose.Types.ObjectId().toString(),
        actionType: 'login',
        resourceType: 'system',
        outcome: 'success'
      });

      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({
            previousEntryHash: genesisHash
          })
        })
      );
    });

    it('should include hash of previous entry when entries exist', async () => {
      const previousEntry = {
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(),
        actionType: 'upload',
        resourceType: 'evidence',
        resourceId: new mongoose.Types.ObjectId(),
        outcome: 'success',
        details: {},
        timestamp: new Date('2024-01-01T00:00:00.000Z')
      };

      AuditLog.findOne.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(previousEntry)
        })
      });

      AuditLog.create.mockResolvedValue({});

      const expectedHash = auditLogger.computeEntryHash(previousEntry);

      await auditLogger.log({
        userId: new mongoose.Types.ObjectId().toString(),
        actionType: 'verify',
        resourceType: 'evidence',
        outcome: 'success'
      });

      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({
            previousEntryHash: expectedHash
          })
        })
      );
    });

    it('should include additional details alongside previousEntryHash', async () => {
      AuditLog.findOne.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null)
        })
      });

      AuditLog.create.mockResolvedValue({});

      await auditLogger.log({
        userId: new mongoose.Types.ObjectId().toString(),
        actionType: 'verify',
        resourceType: 'evidence',
        outcome: 'failure',
        details: { reason: 'hash mismatch', expectedHash: 'abc123' }
      });

      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({
            reason: 'hash mismatch',
            expectedHash: 'abc123',
            previousEntryHash: expect.any(String)
          })
        })
      );
    });

    it('should set timestamp with millisecond precision', async () => {
      AuditLog.findOne.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null)
        })
      });

      AuditLog.create.mockResolvedValue({});

      const before = new Date();

      await auditLogger.log({
        userId: new mongoose.Types.ObjectId().toString(),
        actionType: 'login',
        resourceType: 'system',
        outcome: 'success'
      });

      const after = new Date();

      const callArgs = AuditLog.create.mock.calls[0][0];
      const timestamp = callArgs.timestamp;

      expect(timestamp).toBeInstanceOf(Date);
      expect(timestamp.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(timestamp.getTime()).toBeLessThanOrEqual(after.getTime());
    });

    it('should throw error when userId is missing', async () => {
      await expect(auditLogger.log({
        actionType: 'upload',
        resourceType: 'evidence',
        outcome: 'success'
      })).rejects.toThrow('userId is required for audit logging');
    });

    it('should throw error when actionType is missing', async () => {
      await expect(auditLogger.log({
        userId: new mongoose.Types.ObjectId().toString(),
        resourceType: 'evidence',
        outcome: 'success'
      })).rejects.toThrow('actionType is required for audit logging');
    });

    it('should throw error when resourceType is missing', async () => {
      await expect(auditLogger.log({
        userId: new mongoose.Types.ObjectId().toString(),
        actionType: 'upload',
        outcome: 'success'
      })).rejects.toThrow('resourceType is required for audit logging');
    });

    it('should throw error when outcome is missing', async () => {
      await expect(auditLogger.log({
        userId: new mongoose.Types.ObjectId().toString(),
        actionType: 'upload',
        resourceType: 'evidence'
      })).rejects.toThrow('outcome is required for audit logging');
    });

    it('should default resourceId to null when not provided', async () => {
      AuditLog.findOne.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null)
        })
      });

      AuditLog.create.mockResolvedValue({});

      await auditLogger.log({
        userId: new mongoose.Types.ObjectId().toString(),
        actionType: 'login',
        resourceType: 'system',
        outcome: 'success'
      });

      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          resourceId: null
        })
      );
    });
  });

  describe('query()', () => {
    it('should return entries sorted by timestamp descending', async () => {
      const mockEntries = [
        { actionType: 'upload', timestamp: new Date('2024-01-02') },
        { actionType: 'login', timestamp: new Date('2024-01-01') }
      ];

      const mockQuery = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(mockEntries)
      };
      AuditLog.find.mockReturnValue(mockQuery);

      const result = await auditLogger.query();

      expect(AuditLog.find).toHaveBeenCalledWith({});
      expect(mockQuery.sort).toHaveBeenCalledWith({ timestamp: -1, _id: -1 });
      expect(mockQuery.limit).toHaveBeenCalledWith(100);
      expect(mockQuery.skip).toHaveBeenCalledWith(0);
      expect(result).toEqual(mockEntries);
    });

    it('should apply userId filter', async () => {
      const userId = new mongoose.Types.ObjectId().toString();
      const mockQuery = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([])
      };
      AuditLog.find.mockReturnValue(mockQuery);

      await auditLogger.query({ userId });

      expect(AuditLog.find).toHaveBeenCalledWith({ userId });
    });

    it('should apply actionType filter', async () => {
      const mockQuery = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([])
      };
      AuditLog.find.mockReturnValue(mockQuery);

      await auditLogger.query({ actionType: 'upload' });

      expect(AuditLog.find).toHaveBeenCalledWith({ actionType: 'upload' });
    });

    it('should apply date range filters', async () => {
      const startDate = new Date('2024-01-01');
      const endDate = new Date('2024-01-31');
      const mockQuery = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([])
      };
      AuditLog.find.mockReturnValue(mockQuery);

      await auditLogger.query({ startDate, endDate });

      expect(AuditLog.find).toHaveBeenCalledWith({
        timestamp: { $gte: startDate, $lte: endDate }
      });
    });

    it('should respect custom limit and skip', async () => {
      const mockQuery = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([])
      };
      AuditLog.find.mockReturnValue(mockQuery);

      await auditLogger.query({ limit: 50, skip: 10 });

      expect(mockQuery.limit).toHaveBeenCalledWith(50);
      expect(mockQuery.skip).toHaveBeenCalledWith(10);
    });
  });

  describe('computeEntryHash()', () => {
    it('should produce a consistent hash for the same entry', () => {
      const entry = {
        userId: new mongoose.Types.ObjectId(),
        actionType: 'upload',
        resourceType: 'evidence',
        resourceId: new mongoose.Types.ObjectId(),
        outcome: 'success',
        timestamp: new Date('2024-01-01T12:00:00.000Z'),
        details: { info: 'test' }
      };

      const hash1 = auditLogger.computeEntryHash(entry);
      const hash2 = auditLogger.computeEntryHash(entry);

      expect(hash1).toBe(hash2);
      expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    });

    it('should produce different hashes for different entries', () => {
      const entry1 = {
        userId: new mongoose.Types.ObjectId(),
        actionType: 'upload',
        resourceType: 'evidence',
        resourceId: new mongoose.Types.ObjectId(),
        outcome: 'success',
        timestamp: new Date('2024-01-01T12:00:00.000Z'),
        details: {}
      };

      const entry2 = {
        ...entry1,
        actionType: 'delete',
        timestamp: new Date('2024-01-02T12:00:00.000Z')
      };

      const hash1 = auditLogger.computeEntryHash(entry1);
      const hash2 = auditLogger.computeEntryHash(entry2);

      expect(hash1).not.toBe(hash2);
    });

    it('should handle null resourceId', () => {
      const entry = {
        userId: new mongoose.Types.ObjectId(),
        actionType: 'login',
        resourceType: 'system',
        resourceId: null,
        outcome: 'success',
        timestamp: new Date('2024-01-01T12:00:00.000Z'),
        details: {}
      };

      const hash = auditLogger.computeEntryHash(entry);
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  describe('Append-only enforcement', () => {
    it('should not expose any update method', () => {
      expect(auditLogger.update).toBeUndefined();
      expect(auditLogger.updateOne).toBeUndefined();
      expect(auditLogger.updateMany).toBeUndefined();
      expect(auditLogger.modify).toBeUndefined();
      expect(auditLogger.edit).toBeUndefined();
    });

    it('should not expose any delete method', () => {
      expect(auditLogger.delete).toBeUndefined();
      expect(auditLogger.deleteOne).toBeUndefined();
      expect(auditLogger.deleteMany).toBeUndefined();
      expect(auditLogger.remove).toBeUndefined();
      expect(auditLogger.destroy).toBeUndefined();
    });

    it('should only expose log, query, verifyChain, and computeEntryHash', () => {
      const exportedKeys = Object.keys(auditLogger);
      expect(exportedKeys).toEqual(
        expect.arrayContaining(['log', 'query', 'verifyChain', 'computeEntryHash'])
      );
      expect(exportedKeys.length).toBe(4);
    });
  });

  describe('verifyChain()', () => {
    it('should return valid when no entries exist', async () => {
      const mockQuery = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([])
      };
      AuditLog.find.mockReturnValue(mockQuery);
      AuditLog.countDocuments.mockResolvedValue(0);

      const result = await auditLogger.verifyChain();

      expect(result.valid).toBe(true);
      expect(result.entriesChecked).toBe(0);
    });

    it('should verify a valid chain of entries', async () => {
      const genesisHash = computeHash(Buffer.from('GENESIS', 'utf8'));

      const entry1 = {
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(),
        actionType: 'login',
        resourceType: 'system',
        resourceId: null,
        outcome: 'success',
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: { previousEntryHash: genesisHash }
      };

      const entry1Hash = auditLogger.computeEntryHash(entry1);

      const entry2 = {
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(),
        actionType: 'upload',
        resourceType: 'evidence',
        resourceId: new mongoose.Types.ObjectId(),
        outcome: 'success',
        timestamp: new Date('2024-01-01T00:01:00.000Z'),
        details: { previousEntryHash: entry1Hash }
      };

      const mockQuery = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([entry1, entry2])
      };
      AuditLog.find.mockReturnValue(mockQuery);

      // Mock for the genesis check
      AuditLog.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null)
      });

      const result = await auditLogger.verifyChain();

      expect(result.valid).toBe(true);
      expect(result.entriesChecked).toBe(2);
    });

    it('should detect a broken chain', async () => {
      const genesisHash = computeHash(Buffer.from('GENESIS', 'utf8'));

      const entry1 = {
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(),
        actionType: 'login',
        resourceType: 'system',
        resourceId: null,
        outcome: 'success',
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: { previousEntryHash: genesisHash }
      };

      const entry2 = {
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(),
        actionType: 'upload',
        resourceType: 'evidence',
        resourceId: new mongoose.Types.ObjectId(),
        outcome: 'success',
        timestamp: new Date('2024-01-01T00:01:00.000Z'),
        details: { previousEntryHash: 'tampered_hash_value_that_does_not_match' }
      };

      const mockQuery = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([entry1, entry2])
      };
      AuditLog.find.mockReturnValue(mockQuery);

      AuditLog.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null)
      });

      const result = await auditLogger.verifyChain();

      expect(result.valid).toBe(false);
      expect(result.brokenAt).toEqual(entry2._id);
    });
  });
});
