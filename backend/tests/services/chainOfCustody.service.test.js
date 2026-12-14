/**
 * Unit tests for ChainOfCustodyService
 * Tests addEntry, getChain, verifyChain, and computeEntryHash.
 */

const crypto = require('crypto');
const {
  addEntry,
  getChain,
  verifyChain,
  computeEntryHash
} = require('../../src/services/chainOfCustody.service');

// Mock the ChainOfCustody model
jest.mock('../../src/models/ChainOfCustody', () => {
  const entries = [];

  return {
    create: jest.fn(async (data) => {
      const entry = {
        _id: `entry_${entries.length}`,
        ...data,
        timestamp: data.timestamp || new Date(),
        toString: () => JSON.stringify(data)
      };
      entries.push(entry);
      return entry;
    }),
    findOne: jest.fn(() => ({
      sort: jest.fn(() => ({
        exec: jest.fn(async () => {
          // Return the last entry matching the evidenceId
          const evidenceId = entries.length > 0 ? entries[entries.length - 1].evidenceId : null;
          const matching = entries.filter(e => e.evidenceId === evidenceId);
          return matching.length > 0 ? matching[matching.length - 1] : null;
        })
      }))
    })),
    find: jest.fn(() => ({
      sort: jest.fn(() => ({
        exec: jest.fn(async () => [...entries])
      }))
    })),
    __getEntries: () => entries,
    __clearEntries: () => { entries.length = 0; }
  };
});

const ChainOfCustody = require('../../src/models/ChainOfCustody');

describe('ChainOfCustodyService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    ChainOfCustody.__clearEntries();
  });

  describe('computeEntryHash', () => {
    it('should compute a deterministic SHA-256 hash for an entry', () => {
      const entry = {
        evidenceId: { toString: () => 'evidence123' },
        action: 'upload',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: { filename: 'test.pdf' },
        previousEntryHash: 'abc123'
      };

      const hash1 = computeEntryHash(entry);
      const hash2 = computeEntryHash(entry);

      expect(hash1).toBe(hash2);
      expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    });

    it('should produce different hashes for different entries', () => {
      const entry1 = {
        evidenceId: { toString: () => 'evidence123' },
        action: 'upload',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: {},
        previousEntryHash: 'abc123'
      };

      const entry2 = {
        evidenceId: { toString: () => 'evidence123' },
        action: 'verify',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: {},
        previousEntryHash: 'abc123'
      };

      expect(computeEntryHash(entry1)).not.toBe(computeEntryHash(entry2));
    });

    it('should include all fields in the hash computation', () => {
      const baseEntry = {
        evidenceId: { toString: () => 'evidence123' },
        action: 'upload',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: { key: 'value' },
        previousEntryHash: 'abc123'
      };

      // Changing any field should produce a different hash
      const modifiedDetails = { ...baseEntry, details: { key: 'different' } };
      const modifiedActor = { ...baseEntry, actorId: { toString: () => 'user789' } };
      const modifiedTimestamp = { ...baseEntry, timestamp: new Date('2024-01-02T00:00:00.000Z') };

      const baseHash = computeEntryHash(baseEntry);
      expect(computeEntryHash(modifiedDetails)).not.toBe(baseHash);
      expect(computeEntryHash(modifiedActor)).not.toBe(baseHash);
      expect(computeEntryHash(modifiedTimestamp)).not.toBe(baseHash);
    });
  });

  describe('addEntry', () => {
    it('should create a genesis entry with genesis hash when no previous entries exist', async () => {
      // Mock findOne to return null (no previous entries)
      ChainOfCustody.findOne.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => null)
        }))
      });

      const entry = await addEntry('evidence123', 'upload', 'user456', { filename: 'test.pdf' });

      const expectedGenesisHash = crypto.createHash('sha256').update('genesis').digest('hex');

      expect(ChainOfCustody.create).toHaveBeenCalledWith(
        expect.objectContaining({
          evidenceId: 'evidence123',
          action: 'upload',
          actorId: 'user456',
          details: { filename: 'test.pdf' },
          previousEntryHash: expectedGenesisHash
        })
      );
      expect(entry).toBeDefined();
      expect(entry.evidenceId).toBe('evidence123');
    });

    it('should compute hash of previous entry for subsequent entries', async () => {
      const previousEntry = {
        _id: 'prev_entry_1',
        evidenceId: { toString: () => 'evidence123' },
        action: 'upload',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: {},
        previousEntryHash: crypto.createHash('sha256').update('genesis').digest('hex')
      };

      // Mock findOne to return the previous entry
      ChainOfCustody.findOne.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => previousEntry)
        }))
      });

      await addEntry('evidence123', 'encrypt', 'user456', {});

      const expectedHash = computeEntryHash(previousEntry);

      expect(ChainOfCustody.create).toHaveBeenCalledWith(
        expect.objectContaining({
          previousEntryHash: expectedHash
        })
      );
    });

    it('should default details to empty object when not provided', async () => {
      ChainOfCustody.findOne.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => null)
        }))
      });

      await addEntry('evidence123', 'upload', 'user456');

      expect(ChainOfCustody.create).toHaveBeenCalledWith(
        expect.objectContaining({
          details: {}
        })
      );
    });

    it('should include a timestamp in the created entry', async () => {
      ChainOfCustody.findOne.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => null)
        }))
      });

      const before = new Date();
      await addEntry('evidence123', 'upload', 'user456');
      const after = new Date();

      const createCall = ChainOfCustody.create.mock.calls[0][0];
      expect(createCall.timestamp).toBeInstanceOf(Date);
      expect(createCall.timestamp.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(createCall.timestamp.getTime()).toBeLessThanOrEqual(after.getTime());
    });
  });

  describe('getChain', () => {
    it('should query entries by evidenceId sorted by timestamp ascending', async () => {
      await getChain('evidence123');

      expect(ChainOfCustody.find).toHaveBeenCalledWith({ evidenceId: 'evidence123' });
    });

    it('should return an empty array when no entries exist', async () => {
      ChainOfCustody.find.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => [])
        }))
      });

      const chain = await getChain('evidence123');
      expect(chain).toEqual([]);
    });

    it('should return entries in chronological order', async () => {
      const entries = [
        { _id: '1', action: 'upload', timestamp: new Date('2024-01-01') },
        { _id: '2', action: 'encrypt', timestamp: new Date('2024-01-02') },
        { _id: '3', action: 'store', timestamp: new Date('2024-01-03') }
      ];

      ChainOfCustody.find.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => entries)
        }))
      });

      const chain = await getChain('evidence123');
      expect(chain).toHaveLength(3);
      expect(chain[0].action).toBe('upload');
      expect(chain[2].action).toBe('store');
    });
  });

  describe('verifyChain', () => {
    it('should return valid for an empty chain', async () => {
      ChainOfCustody.find.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => [])
        }))
      });

      const result = await verifyChain('evidence123');

      expect(result.valid).toBe(true);
      expect(result.entriesVerified).toBe(0);
      expect(result.brokenAt).toBeNull();
    });

    it('should return valid for a correctly linked chain', async () => {
      const genesisHash = crypto.createHash('sha256').update('genesis').digest('hex');

      const entry1 = {
        _id: 'entry_0',
        evidenceId: { toString: () => 'evidence123' },
        action: 'upload',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: {},
        previousEntryHash: genesisHash
      };

      const entry2 = {
        _id: 'entry_1',
        evidenceId: { toString: () => 'evidence123' },
        action: 'encrypt',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T01:00:00.000Z'),
        details: {},
        previousEntryHash: computeEntryHash(entry1)
      };

      const entry3 = {
        _id: 'entry_2',
        evidenceId: { toString: () => 'evidence123' },
        action: 'store',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T02:00:00.000Z'),
        details: {},
        previousEntryHash: computeEntryHash(entry2)
      };

      ChainOfCustody.find.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => [entry1, entry2, entry3])
        }))
      });

      const result = await verifyChain('evidence123');

      expect(result.valid).toBe(true);
      expect(result.entriesVerified).toBe(3);
      expect(result.brokenAt).toBeNull();
    });

    it('should detect a broken chain when genesis hash is invalid', async () => {
      const entry1 = {
        _id: 'entry_0',
        evidenceId: { toString: () => 'evidence123' },
        action: 'upload',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: {},
        previousEntryHash: 'invalid_genesis_hash'
      };

      ChainOfCustody.find.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => [entry1])
        }))
      });

      const result = await verifyChain('evidence123');

      expect(result.valid).toBe(false);
      expect(result.entriesVerified).toBe(0);
      expect(result.brokenAt).not.toBeNull();
      expect(result.brokenAt.index).toBe(0);
      expect(result.brokenAt.reason).toContain('Genesis entry');
    });

    it('should detect a broken chain when an intermediate hash is tampered', async () => {
      const genesisHash = crypto.createHash('sha256').update('genesis').digest('hex');

      const entry1 = {
        _id: 'entry_0',
        evidenceId: { toString: () => 'evidence123' },
        action: 'upload',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: {},
        previousEntryHash: genesisHash
      };

      const entry2 = {
        _id: 'entry_1',
        evidenceId: { toString: () => 'evidence123' },
        action: 'encrypt',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T01:00:00.000Z'),
        details: {},
        previousEntryHash: 'tampered_hash_value_that_does_not_match'
      };

      ChainOfCustody.find.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => [entry1, entry2])
        }))
      });

      const result = await verifyChain('evidence123');

      expect(result.valid).toBe(false);
      expect(result.entriesVerified).toBe(1);
      expect(result.brokenAt).not.toBeNull();
      expect(result.brokenAt.index).toBe(1);
      expect(result.brokenAt.expected).toBe(computeEntryHash(entry1));
      expect(result.brokenAt.actual).toBe('tampered_hash_value_that_does_not_match');
    });

    it('should return valid for a single-entry chain with correct genesis hash', async () => {
      const genesisHash = crypto.createHash('sha256').update('genesis').digest('hex');

      const entry1 = {
        _id: 'entry_0',
        evidenceId: { toString: () => 'evidence123' },
        action: 'upload',
        actorId: { toString: () => 'user456' },
        timestamp: new Date('2024-01-01T00:00:00.000Z'),
        details: {},
        previousEntryHash: genesisHash
      };

      ChainOfCustody.find.mockReturnValueOnce({
        sort: jest.fn(() => ({
          exec: jest.fn(async () => [entry1])
        }))
      });

      const result = await verifyChain('evidence123');

      expect(result.valid).toBe(true);
      expect(result.entriesVerified).toBe(1);
      expect(result.brokenAt).toBeNull();
    });
  });
});
