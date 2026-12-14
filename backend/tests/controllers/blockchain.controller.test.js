/**
 * Unit tests for BlockchainController
 * Tests register, verify, and getProof endpoints.
 */

const { register, verify, getProof } = require('../../src/controllers/blockchain.controller');
const Evidence = require('../../src/models/Evidence');
const IntegrityProof = require('../../src/models/IntegrityProof');
const auditLogger = require('../../src/middleware/audit.logger');
const blockchainService = require('../../src/blockchain/blockchain.service');

// Mock dependencies
jest.mock('../../src/models/Evidence');
jest.mock('../../src/models/IntegrityProof');
jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));
jest.mock('../../src/blockchain/blockchain.service');

describe('BlockchainController', () => {
  let req, res;

  beforeEach(() => {
    req = {
      body: {},
      params: {},
      user: { userId: 'user123', role: 'investigator', email: 'test@example.com' }
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    jest.clearAllMocks();
  });

  describe('register', () => {
    it('should return 400 if evidenceId is missing', async () => {
      req.body = { hash: 'a'.repeat(64) };

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'evidenceId is required', code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 400 if hash is missing', async () => {
      req.body = { evidenceId: 'ev123' };

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'hash is required', code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 400 if hash format is invalid', async () => {
      req.body = { evidenceId: 'ev123', hash: 'not-a-valid-hash' };

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 400 if hash is too short', async () => {
      req.body = { evidenceId: 'ev123', hash: 'abcdef' };

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 404 if evidence not found', async () => {
      req.body = { evidenceId: 'ev123', hash: 'a'.repeat(64) };
      Evidence.findById.mockResolvedValue(null);

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'NOT_FOUND' })
      );
    });

    it('should return 409 if evidence already has a confirmed proof', async () => {
      req.body = { evidenceId: 'ev123', hash: 'a'.repeat(64) };
      Evidence.findById.mockResolvedValue({ _id: 'ev123', status: 'verified' });
      IntegrityProof.findOne.mockResolvedValue({
        txHash: '0xabc',
        registeredAt: new Date('2024-01-01')
      });

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'DUPLICATE_REGISTRATION' })
      );
    });

    it('should return 201 on successful registration', async () => {
      const hash = 'a'.repeat(64);
      req.body = { evidenceId: 'ev123', hash };

      const mockEvidence = { _id: 'ev123', status: 'stored', save: jest.fn().mockResolvedValue(true) };
      Evidence.findById.mockResolvedValue(mockEvidence);
      IntegrityProof.findOne.mockResolvedValue(null);

      const mockResult = {
        txHash: '0xdef456',
        blockNumber: 42,
        timestamp: new Date('2024-01-15T12:00:00Z')
      };
      blockchainService.register.mockResolvedValue(mockResult);

      IntegrityProof.findOneAndUpdate.mockResolvedValue({
        evidenceId: 'ev123',
        sha256Hash: hash,
        txHash: '0xdef456',
        blockNumber: 42,
        registeredAt: mockResult.timestamp,
        status: 'confirmed'
      });

      await register(req, res);

      expect(blockchainService.register).toHaveBeenCalledWith('ev123', hash);
      expect(IntegrityProof.findOneAndUpdate).toHaveBeenCalledWith(
        { evidenceId: 'ev123' },
        expect.objectContaining({
          sha256Hash: hash,
          txHash: '0xdef456',
          blockNumber: 42,
          status: 'confirmed'
        }),
        { upsert: true, new: true }
      );
      expect(mockEvidence.status).toBe('verified');
      expect(mockEvidence.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          txHash: '0xdef456',
          blockNumber: 42,
          evidenceId: 'ev123',
          status: 'confirmed'
        })
      );
    });

    it('should accept hash with 0x prefix', async () => {
      const hash = '0x' + 'b'.repeat(64);
      req.body = { evidenceId: 'ev123', hash };

      const mockEvidence = { _id: 'ev123', status: 'stored', save: jest.fn().mockResolvedValue(true) };
      Evidence.findById.mockResolvedValue(mockEvidence);
      IntegrityProof.findOne.mockResolvedValue(null);
      blockchainService.register.mockResolvedValue({
        txHash: '0xabc',
        blockNumber: 10,
        timestamp: new Date()
      });
      IntegrityProof.findOneAndUpdate.mockResolvedValue({});

      await register(req, res);

      expect(blockchainService.register).toHaveBeenCalledWith('ev123', 'b'.repeat(64));
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('should return 503 on blockchain network error', async () => {
      req.body = { evidenceId: 'ev123', hash: 'c'.repeat(64) };
      Evidence.findById.mockResolvedValue({ _id: 'ev123', status: 'stored' });
      IntegrityProof.findOne.mockResolvedValue(null);

      const networkError = new Error('could not detect network');
      networkError.code = 'NETWORK_ERROR';
      blockchainService.register.mockRejectedValue(networkError);

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'BLOCKCHAIN_UNAVAILABLE' })
      );
    });

    it('should log successful registration to audit trail', async () => {
      req.body = { evidenceId: 'ev123', hash: 'd'.repeat(64) };
      Evidence.findById.mockResolvedValue({ _id: 'ev123', status: 'stored', save: jest.fn() });
      IntegrityProof.findOne.mockResolvedValue(null);
      blockchainService.register.mockResolvedValue({
        txHash: '0x123',
        blockNumber: 5,
        timestamp: new Date()
      });
      IntegrityProof.findOneAndUpdate.mockResolvedValue({});

      await register(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user123',
          actionType: 'register',
          resourceType: 'evidence',
          outcome: 'success'
        })
      );
    });

    it('should log failed registration to audit trail', async () => {
      req.body = { evidenceId: 'ev123', hash: 'e'.repeat(64) };
      Evidence.findById.mockResolvedValue({ _id: 'ev123', status: 'stored' });
      IntegrityProof.findOne.mockResolvedValue(null);
      blockchainService.register.mockRejectedValue(new Error('Transaction reverted'));

      await register(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'register',
          outcome: 'failure'
        })
      );
    });
  });

  describe('verify', () => {
    it('should return 400 if evidenceId is missing', async () => {
      req.body = {};

      await verify(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'evidenceId is required', code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 404 if evidence not found', async () => {
      req.body = { evidenceId: 'ev123' };
      Evidence.findById.mockResolvedValue(null);

      await verify(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Evidence not found', code: 'NOT_FOUND' })
      );
    });

    it('should return 404 if no integrity proof exists', async () => {
      req.body = { evidenceId: 'ev123' };
      Evidence.findById.mockResolvedValue({ _id: 'ev123', sha256Hash: 'abc' });
      IntegrityProof.findOne.mockResolvedValue(null);

      await verify(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'PROOF_NOT_FOUND' })
      );
    });

    it('should return 200 with verified status when hashes match', async () => {
      const hash = 'f'.repeat(64);
      req.body = { evidenceId: 'ev123' };
      Evidence.findById.mockResolvedValue({ _id: 'ev123', sha256Hash: hash });
      IntegrityProof.findOne.mockResolvedValue({
        sha256Hash: hash,
        txHash: '0xabc',
        blockNumber: 10,
        registeredAt: new Date('2024-01-01')
      });

      blockchainService.verify.mockResolvedValue({
        matched: true,
        timestamp: new Date('2024-01-01'),
        evidenceId: 'ev123'
      });

      await verify(req, res);

      expect(blockchainService.verify).toHaveBeenCalledWith('ev123', hash);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          evidenceId: 'ev123',
          verified: true,
          details: expect.objectContaining({
            status: 'verified'
          })
        })
      );
    });

    it('should return 200 with tampered status when hashes do not match', async () => {
      req.body = { evidenceId: 'ev123' };
      Evidence.findById.mockResolvedValue({ _id: 'ev123', sha256Hash: 'current-hash' });
      IntegrityProof.findOne.mockResolvedValue({
        sha256Hash: 'original-hash',
        txHash: '0xabc',
        blockNumber: 10,
        registeredAt: new Date('2024-01-01')
      });

      blockchainService.verify.mockResolvedValue({
        matched: false,
        timestamp: new Date('2024-01-01'),
        evidenceId: 'ev123'
      });

      await verify(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          verified: false,
          details: expect.objectContaining({
            status: 'tampered'
          })
        })
      );
    });

    it('should log tamper detection to audit trail', async () => {
      req.body = { evidenceId: 'ev123' };
      Evidence.findById.mockResolvedValue({ _id: 'ev123', sha256Hash: 'current-hash' });
      IntegrityProof.findOne.mockResolvedValue({
        sha256Hash: 'original-hash',
        txHash: '0xabc',
        blockNumber: 10,
        registeredAt: new Date('2024-01-01')
      });

      blockchainService.verify.mockResolvedValue({
        matched: false,
        timestamp: new Date('2024-01-01'),
        evidenceId: 'ev123'
      });

      await verify(req, res);

      // Should log both the verification and the tamper detection
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'tamper_detected',
          outcome: 'failure'
        })
      );
    });

    it('should return 503 on blockchain network error', async () => {
      req.body = { evidenceId: 'ev123' };
      Evidence.findById.mockResolvedValue({ _id: 'ev123', sha256Hash: 'abc' });
      IntegrityProof.findOne.mockResolvedValue({ sha256Hash: 'abc' });

      const networkError = new Error('could not detect network');
      networkError.code = 'NETWORK_ERROR';
      blockchainService.verify.mockRejectedValue(networkError);

      await verify(req, res);

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'BLOCKCHAIN_UNAVAILABLE' })
      );
    });

    it('should return 400 for invalid evidence ID format', async () => {
      req.body = { evidenceId: 'invalid-id' };
      const castError = new Error('Cast error');
      castError.name = 'CastError';
      Evidence.findById.mockRejectedValue(castError);

      await verify(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });
  });

  describe('getProof', () => {
    it('should return 404 if no integrity proof found', async () => {
      req.params = { id: 'ev123' };
      IntegrityProof.findOne.mockReturnValue({
        populate: jest.fn().mockResolvedValue(null)
      });

      await getProof(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'PROOF_NOT_FOUND' })
      );
    });

    it('should return 200 with integrity proof details', async () => {
      req.params = { id: 'ev123' };
      const mockProof = {
        _id: 'proof123',
        evidenceId: { _id: 'ev123', originalFilename: 'test.pdf', fileType: 'application/pdf', status: 'verified', sha256Hash: 'abc' },
        sha256Hash: 'a'.repeat(64),
        txHash: '0xdef',
        blockNumber: 42,
        registeredAt: new Date('2024-01-15'),
        status: 'confirmed'
      };
      IntegrityProof.findOne.mockReturnValue({
        populate: jest.fn().mockResolvedValue(mockProof)
      });

      await getProof(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        integrityProof: {
          id: 'proof123',
          evidenceId: mockProof.evidenceId,
          sha256Hash: 'a'.repeat(64),
          txHash: '0xdef',
          blockNumber: 42,
          registeredAt: new Date('2024-01-15'),
          status: 'confirmed'
        }
      });
    });

    it('should log access to audit trail', async () => {
      req.params = { id: 'ev123' };
      const mockProof = {
        _id: 'proof123',
        evidenceId: 'ev123',
        sha256Hash: 'abc',
        txHash: '0xdef',
        blockNumber: 42,
        registeredAt: new Date(),
        status: 'confirmed'
      };
      IntegrityProof.findOne.mockReturnValue({
        populate: jest.fn().mockResolvedValue(mockProof)
      });

      await getProof(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user123',
          actionType: 'access',
          resourceType: 'evidence',
          outcome: 'success'
        })
      );
    });

    it('should return 400 for invalid ID format', async () => {
      req.params = { id: 'invalid' };
      const castError = new Error('Cast error');
      castError.name = 'CastError';
      IntegrityProof.findOne.mockReturnValue({
        populate: jest.fn().mockRejectedValue(castError)
      });

      await getProof(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });
  });
});
