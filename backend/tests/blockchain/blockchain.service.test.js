/**
 * Unit tests for BlockchainService (Ethers.js integration)
 * Tests register, verify, and getProof methods with mocked Ethers.js provider/contract.
 */

const { ethers } = require('ethers');

// Mock the blockchain config
jest.mock('../../src/config/blockchain.config', () => ({
  networkUrl: 'http://127.0.0.1:8545',
  contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
  privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  gasLimit: 3000000,
  retryAttempts: 3,
  retryDelayMs: 2000
}));

// Mock ethers module
jest.mock('ethers', () => {
  const mockContract = {
    registerEvidence: jest.fn(),
    verifyEvidence: jest.fn(),
    getProof: jest.fn(),
    isRegistered: jest.fn(),
    interface: {
      parseLog: jest.fn()
    }
  };

  // Add staticCall mock for verifyEvidence
  mockContract.verifyEvidence.staticCall = jest.fn();

  const mockWallet = {};
  const mockProvider = {
    getBlock: jest.fn()
  };

  return {
    ethers: {
      JsonRpcProvider: jest.fn(() => mockProvider),
      Wallet: jest.fn(() => mockWallet),
      Contract: jest.fn(() => mockContract)
    },
    __mockContract: mockContract,
    __mockProvider: mockProvider
  };
});

// Get mock references
const { __mockContract: mockContract, __mockProvider: mockProvider } = require('ethers');

describe('BlockchainService', () => {
  let blockchainService;

  beforeEach(() => {
    jest.clearAllMocks();
    // Clear the module cache to get a fresh instance
    jest.resetModules();

    // Re-mock after resetModules
    jest.mock('../../src/config/blockchain.config', () => ({
      networkUrl: 'http://127.0.0.1:8545',
      contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
      privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
      gasLimit: 3000000,
      retryAttempts: 3,
      retryDelayMs: 2000
    }));

    jest.mock('ethers', () => {
      const mockContractInner = {
        registerEvidence: jest.fn(),
        verifyEvidence: jest.fn(),
        getProof: jest.fn(),
        isRegistered: jest.fn(),
        interface: {
          parseLog: jest.fn()
        }
      };
      mockContractInner.verifyEvidence.staticCall = jest.fn();

      const mockProviderInner = {
        getBlock: jest.fn()
      };

      return {
        ethers: {
          JsonRpcProvider: jest.fn(() => mockProviderInner),
          Wallet: jest.fn(() => ({})),
          Contract: jest.fn(() => mockContractInner)
        },
        __mockContract: mockContractInner,
        __mockProvider: mockProviderInner
      };
    });

    blockchainService = require('../../src/blockchain/blockchain.service');
  });

  describe('register', () => {
    it('should register evidence hash on-chain and return txHash and blockNumber', async () => {
      const { __mockContract: contract, __mockProvider: provider } = require('ethers');

      const mockReceipt = {
        hash: '0xabc123def456',
        blockNumber: 42
      };
      const mockTx = { wait: jest.fn().mockResolvedValue(mockReceipt) };
      contract.registerEvidence.mockResolvedValue(mockTx);
      provider.getBlock.mockResolvedValue({ timestamp: 1700000000n });

      const result = await blockchainService.register(
        'evidence-001',
        'a'.repeat(64)
      );

      expect(result.txHash).toBe('0xabc123def456');
      expect(result.blockNumber).toBe(42);
      expect(result.timestamp).toBeInstanceOf(Date);
      expect(contract.registerEvidence).toHaveBeenCalledWith(
        'evidence-001',
        '0x' + 'a'.repeat(64),
        { gasLimit: 3000000 }
      );
    });

    it('should accept hash with 0x prefix', async () => {
      const { __mockContract: contract, __mockProvider: provider } = require('ethers');

      const mockReceipt = { hash: '0xtx123', blockNumber: 10 };
      const mockTx = { wait: jest.fn().mockResolvedValue(mockReceipt) };
      contract.registerEvidence.mockResolvedValue(mockTx);
      provider.getBlock.mockResolvedValue({ timestamp: 1700000000n });

      const hash = '0x' + 'b'.repeat(64);
      const result = await blockchainService.register('evidence-002', hash);

      expect(result.txHash).toBe('0xtx123');
      expect(contract.registerEvidence).toHaveBeenCalledWith(
        'evidence-002',
        '0x' + 'b'.repeat(64),
        { gasLimit: 3000000 }
      );
    });

    it('should throw error for empty evidenceId', async () => {
      await expect(blockchainService.register('', 'a'.repeat(64)))
        .rejects.toThrow('evidenceId is required');
    });

    it('should throw error for empty hash', async () => {
      await expect(blockchainService.register('evidence-001', ''))
        .rejects.toThrow('sha256Hash is required');
    });

    it('should throw error for invalid hash length', async () => {
      await expect(blockchainService.register('evidence-001', 'abc123'))
        .rejects.toThrow('invalid hash length');
    });

    it('should throw error for invalid hex characters in hash', async () => {
      await expect(blockchainService.register('evidence-001', 'g'.repeat(64)))
        .rejects.toThrow('invalid hex characters');
    });

    it('should wrap network errors with BLOCKCHAIN_UNAVAILABLE code', async () => {
      const { __mockContract: contract } = require('ethers');

      const networkError = new Error('network timeout');
      networkError.code = 'NETWORK_ERROR';
      contract.registerEvidence.mockRejectedValue(networkError);

      try {
        await blockchainService.register('evidence-001', 'a'.repeat(64));
        fail('Should have thrown');
      } catch (error) {
        expect(error.code).toBe('BLOCKCHAIN_UNAVAILABLE');
        expect(error.message).toContain('blockchain network unavailable');
        expect(error.message).toContain('register');
      }
    });

    it('should wrap contract errors with CONTRACT_ERROR code', async () => {
      const { __mockContract: contract } = require('ethers');

      const contractError = new Error('evidence already registered');
      contractError.code = 'CALL_EXCEPTION';
      contractError.reason = 'evidence already registered';
      contract.registerEvidence.mockRejectedValue(contractError);

      try {
        await blockchainService.register('evidence-001', 'a'.repeat(64));
        fail('Should have thrown');
      } catch (error) {
        expect(error.code).toBe('CONTRACT_ERROR');
        expect(error.message).toContain('contract call failed');
      }
    });
  });

  describe('verify', () => {
    it('should verify evidence and return matched result from event', async () => {
      const { __mockContract: contract } = require('ethers');

      const mockReceipt = {
        hash: '0xverify123',
        blockNumber: 50,
        logs: [
          {
            topics: ['0xevent'],
            data: '0xdata'
          }
        ]
      };
      const mockTx = { wait: jest.fn().mockResolvedValue(mockReceipt) };
      contract.verifyEvidence.mockResolvedValue(mockTx);
      contract.interface.parseLog.mockReturnValue({
        name: 'EvidenceVerified',
        args: {
          matched: true,
          timestamp: 1700000000n
        }
      });

      const result = await blockchainService.verify('evidence-001', 'c'.repeat(64));

      expect(result.matched).toBe(true);
      expect(result.timestamp).toBeInstanceOf(Date);
      expect(result.evidenceId).toBe('evidence-001');
    });

    it('should return false when hashes do not match', async () => {
      const { __mockContract: contract } = require('ethers');

      const mockReceipt = {
        hash: '0xverify456',
        blockNumber: 51,
        logs: [{ topics: ['0xevent'], data: '0xdata' }]
      };
      const mockTx = { wait: jest.fn().mockResolvedValue(mockReceipt) };
      contract.verifyEvidence.mockResolvedValue(mockTx);
      contract.interface.parseLog.mockReturnValue({
        name: 'EvidenceVerified',
        args: {
          matched: false,
          timestamp: 1700000000n
        }
      });

      const result = await blockchainService.verify('evidence-001', 'd'.repeat(64));

      expect(result.matched).toBe(false);
    });

    it('should fall back to staticCall when event parsing fails', async () => {
      const { __mockContract: contract } = require('ethers');

      const mockReceipt = {
        hash: '0xverify789',
        blockNumber: 52,
        logs: [{ topics: ['0xevent'], data: '0xdata' }]
      };
      const mockTx = { wait: jest.fn().mockResolvedValue(mockReceipt) };
      contract.verifyEvidence.mockResolvedValue(mockTx);
      contract.interface.parseLog.mockReturnValue(null); // Event parsing fails
      contract.verifyEvidence.staticCall.mockResolvedValue([true, 1700000000n]);

      const result = await blockchainService.verify('evidence-001', 'e'.repeat(64));

      expect(result.matched).toBe(true);
      expect(result.timestamp).toBeInstanceOf(Date);
    });

    it('should throw error for empty evidenceId', async () => {
      await expect(blockchainService.verify('', 'a'.repeat(64)))
        .rejects.toThrow('evidenceId is required');
    });

    it('should throw error for empty currentHash', async () => {
      await expect(blockchainService.verify('evidence-001', ''))
        .rejects.toThrow('currentHash is required');
    });
  });

  describe('getProof', () => {
    it('should retrieve integrity proof data from the contract', async () => {
      const { __mockContract: contract } = require('ethers');

      contract.getProof.mockResolvedValue({
        sha256Hash: '0x' + 'f'.repeat(64),
        timestamp: 1700000000n,
        evidenceId: 'evidence-001',
        registeredBy: '0x1234567890abcdef1234567890abcdef12345678'
      });

      const result = await blockchainService.getProof('evidence-001');

      expect(result.sha256Hash).toBe('0x' + 'f'.repeat(64));
      expect(result.timestamp).toBeInstanceOf(Date);
      expect(result.evidenceId).toBe('evidence-001');
      expect(result.registeredBy).toBe('0x1234567890abcdef1234567890abcdef12345678');
    });

    it('should throw error for empty evidenceId', async () => {
      await expect(blockchainService.getProof(''))
        .rejects.toThrow('evidenceId is required');
    });

    it('should wrap errors when evidence is not registered', async () => {
      const { __mockContract: contract } = require('ethers');

      const error = new Error('evidence not registered');
      error.code = 'CALL_EXCEPTION';
      error.reason = 'EvidenceRegistry: evidence not registered';
      contract.getProof.mockRejectedValue(error);

      try {
        await blockchainService.getProof('nonexistent');
        fail('Should have thrown');
      } catch (err) {
        expect(err.code).toBe('CONTRACT_ERROR');
        expect(err.message).toContain('getProof');
      }
    });
  });

  describe('isRegistered', () => {
    it('should return true for registered evidence', async () => {
      const { __mockContract: contract } = require('ethers');
      contract.isRegistered.mockResolvedValue(true);

      const result = await blockchainService.isRegistered('evidence-001');
      expect(result).toBe(true);
    });

    it('should return false for unregistered evidence', async () => {
      const { __mockContract: contract } = require('ethers');
      contract.isRegistered.mockResolvedValue(false);

      const result = await blockchainService.isRegistered('evidence-999');
      expect(result).toBe(false);
    });
  });

  describe('initialization', () => {
    it('should throw error when contract address is not configured', async () => {
      jest.resetModules();
      jest.mock('../../src/config/blockchain.config', () => ({
        networkUrl: 'http://127.0.0.1:8545',
        contractAddress: '',
        privateKey: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
        gasLimit: 3000000,
        retryAttempts: 3,
        retryDelayMs: 2000
      }));
      jest.mock('ethers', () => ({
        ethers: {
          JsonRpcProvider: jest.fn(),
          Wallet: jest.fn(),
          Contract: jest.fn()
        }
      }));

      const service = require('../../src/blockchain/blockchain.service');
      await expect(service.register('test', 'a'.repeat(64)))
        .rejects.toThrow('EVIDENCE_REGISTRY_ADDRESS is not configured');
    });

    it('should throw error when private key is not configured', async () => {
      jest.resetModules();
      jest.mock('../../src/config/blockchain.config', () => ({
        networkUrl: 'http://127.0.0.1:8545',
        contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
        privateKey: '',
        gasLimit: 3000000,
        retryAttempts: 3,
        retryDelayMs: 2000
      }));
      jest.mock('ethers', () => ({
        ethers: {
          JsonRpcProvider: jest.fn(),
          Wallet: jest.fn(),
          Contract: jest.fn()
        }
      }));

      const service = require('../../src/blockchain/blockchain.service');
      await expect(service.register('test', 'a'.repeat(64)))
        .rejects.toThrow('BLOCKCHAIN_PRIVATE_KEY is not configured');
    });
  });

  describe('_formatHashToBytes32', () => {
    it('should format a plain hex string to bytes32', () => {
      const hash = 'a'.repeat(64);
      const result = blockchainService._formatHashToBytes32(hash);
      expect(result).toBe('0x' + 'a'.repeat(64));
    });

    it('should handle 0x-prefixed hash', () => {
      const hash = '0x' + 'b'.repeat(64);
      const result = blockchainService._formatHashToBytes32(hash);
      expect(result).toBe('0x' + 'b'.repeat(64));
    });

    it('should throw for incorrect length', () => {
      expect(() => blockchainService._formatHashToBytes32('abc'))
        .toThrow('invalid hash length');
    });

    it('should throw for non-hex characters', () => {
      expect(() => blockchainService._formatHashToBytes32('z'.repeat(64)))
        .toThrow('invalid hex characters');
    });
  });
});
