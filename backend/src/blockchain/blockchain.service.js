/**
 * Blockchain Service
 * Orchestrates registration and verification workflows via Ethers.js
 * interaction with the EvidenceRegistry smart contract.
 *
 * Requirements: 5.2, 5.3
 */

const { ethers } = require('ethers');
const blockchainConfig = require('../config/blockchain.config');

// Contract ABI for EvidenceRegistry
const EVIDENCE_REGISTRY_ABI = [
  'function registerEvidence(string evidenceId, bytes32 hash) external',
  'function verifyEvidence(string evidenceId, bytes32 currentHash) external returns (bool matched, uint256 timestamp)',
  'function getProof(string evidenceId) external view returns (tuple(bytes32 sha256Hash, uint256 timestamp, string evidenceId, address registeredBy))',
  'function isRegistered(string evidenceId) external view returns (bool)',
  'event EvidenceRegistered(string indexed evidenceId, bytes32 hash, uint256 timestamp, address registeredBy)',
  'event EvidenceVerified(string indexed evidenceId, bool matched, uint256 timestamp)'
];

class BlockchainService {
  constructor() {
    this.provider = null;
    this.signer = null;
    this.contract = null;
    this._initialized = false;
  }

  /**
   * Initialize the blockchain connection and contract instance.
   * Uses blockchain.config.js for configuration.
   */
  _ensureInitialized() {
    if (this._initialized) return;

    if (!blockchainConfig.contractAddress) {
      throw new Error('EVIDENCE_REGISTRY_ADDRESS is not configured');
    }

    if (!blockchainConfig.privateKey) {
      throw new Error('BLOCKCHAIN_PRIVATE_KEY is not configured');
    }

    this.provider = new ethers.JsonRpcProvider(blockchainConfig.networkUrl);
    this.signer = new ethers.Wallet(blockchainConfig.privateKey, this.provider);
    this.contract = new ethers.Contract(blockchainConfig.contractAddress, EVIDENCE_REGISTRY_ABI, this.signer);
    this._initialized = true;
  }

  /**
   * Format a SHA-256 hash string to bytes32 format.
   * @param {string} hash - Hex string (with or without 0x prefix)
   * @returns {string} 0x-prefixed 64-character hex string
   */
  _formatHashToBytes32(hash) {
    const cleanHash = hash.replace(/^0x/, '');

    if (cleanHash.length !== 64) {
      throw new Error('invalid hash length: expected 64 hex characters');
    }

    if (!/^[a-fA-F0-9]+$/.test(cleanHash)) {
      throw new Error('invalid hex characters in hash');
    }

    return '0x' + cleanHash;
  }

  /**
   * Wrap blockchain errors with appropriate error codes.
   * @param {Error} error - The original error
   * @param {string} operation - The operation that failed
   * @returns {Error} Wrapped error with code
   */
  _wrapError(error, operation) {
    if (error.code === 'NETWORK_ERROR' || error.code === 'SERVER_ERROR' ||
        error.message.includes('network timeout') || error.message.includes('could not detect network')) {
      const wrappedError = new Error(`blockchain network unavailable during ${operation}: ${error.message}`);
      wrappedError.code = 'BLOCKCHAIN_UNAVAILABLE';
      wrappedError.originalError = error;
      return wrappedError;
    }

    if (error.code === 'CALL_EXCEPTION') {
      const wrappedError = new Error(`contract call failed during ${operation}: ${error.reason || error.message}`);
      wrappedError.code = 'CONTRACT_ERROR';
      wrappedError.originalError = error;
      return wrappedError;
    }

    return error;
  }

  /**
   * Register an evidence hash on-chain.
   * @param {string} evidenceId - The evidence identifier
   * @param {string} sha256Hash - The SHA-256 hash hex string (with or without 0x prefix)
   * @returns {Object} { txHash, blockNumber, timestamp }
   */
  async register(evidenceId, sha256Hash) {
    if (!evidenceId) {
      throw new Error('evidenceId is required');
    }
    if (!sha256Hash) {
      throw new Error('sha256Hash is required');
    }

    this._ensureInitialized();

    const hashBytes32 = this._formatHashToBytes32(sha256Hash);

    try {
      const tx = await this.contract.registerEvidence(evidenceId, hashBytes32, {
        gasLimit: blockchainConfig.gasLimit
      });
      const receipt = await tx.wait();

      const block = await this.provider.getBlock(receipt.blockNumber);
      const timestamp = new Date(Number(block.timestamp) * 1000);

      return {
        txHash: receipt.hash,
        blockNumber: receipt.blockNumber,
        timestamp
      };
    } catch (error) {
      throw this._wrapError(error, 'register');
    }
  }

  /**
   * Verify evidence integrity against on-chain proof.
   * @param {string} evidenceId - The evidence identifier
   * @param {string} currentHash - The current SHA-256 hash to verify against
   * @returns {Object} { matched, timestamp, evidenceId, txHash, blockNumber }
   */
  async verify(evidenceId, currentHash) {
    if (!evidenceId) {
      throw new Error('evidenceId is required');
    }
    if (!currentHash) {
      throw new Error('currentHash is required');
    }

    this._ensureInitialized();

    const hashBytes32 = this._formatHashToBytes32(currentHash);

    try {
      const tx = await this.contract.verifyEvidence(evidenceId, hashBytes32, {
        gasLimit: blockchainConfig.gasLimit
      });
      const receipt = await tx.wait();

      // Try to parse the EvidenceVerified event from logs
      let matched = false;
      let timestamp = new Date(0);

      if (receipt.logs && receipt.logs.length > 0) {
        for (const log of receipt.logs) {
          const parsed = this.contract.interface.parseLog(log);
          if (parsed && parsed.name === 'EvidenceVerified') {
            matched = parsed.args.matched;
            timestamp = new Date(Number(parsed.args.timestamp) * 1000);
            return {
              matched,
              timestamp,
              evidenceId,
              txHash: receipt.hash,
              blockNumber: receipt.blockNumber
            };
          }
        }
      }

      // Fallback: use staticCall to get the return value
      const [staticMatched, staticTimestamp] = await this.contract.verifyEvidence.staticCall(
        evidenceId, hashBytes32, { gasLimit: blockchainConfig.gasLimit }
      );

      return {
        matched: staticMatched,
        timestamp: new Date(Number(staticTimestamp) * 1000),
        evidenceId,
        txHash: receipt.hash,
        blockNumber: receipt.blockNumber
      };
    } catch (error) {
      throw this._wrapError(error, 'verify');
    }
  }

  /**
   * Retrieve the integrity proof from the blockchain.
   * @param {string} evidenceId - The evidence identifier
   * @returns {Object} { sha256Hash, timestamp, evidenceId, registeredBy }
   */
  async getProof(evidenceId) {
    if (!evidenceId) {
      throw new Error('evidenceId is required');
    }

    this._ensureInitialized();

    try {
      const proof = await this.contract.getProof(evidenceId);

      return {
        sha256Hash: proof.sha256Hash,
        timestamp: new Date(Number(proof.timestamp) * 1000),
        evidenceId: proof.evidenceId,
        registeredBy: proof.registeredBy
      };
    } catch (error) {
      throw this._wrapError(error, 'getProof');
    }
  }

  /**
   * Check if evidence is already registered on-chain.
   * @param {string} evidenceId - The evidence identifier
   * @returns {boolean} Whether the evidence is registered
   */
  async isRegistered(evidenceId) {
    if (!evidenceId) {
      throw new Error('evidenceId is required');
    }

    this._ensureInitialized();

    try {
      return await this.contract.isRegistered(evidenceId);
    } catch (error) {
      throw this._wrapError(error, 'isRegistered');
    }
  }
}

module.exports = new BlockchainService();
