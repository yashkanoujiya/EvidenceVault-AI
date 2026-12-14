/**
 * Blockchain Configuration
 * Hardhat/Ethereum network settings and contract addresses
 */

const blockchainConfig = {
  networkUrl: process.env.BLOCKCHAIN_NETWORK_URL || 'http://127.0.0.1:8545',
  contractAddress: process.env.EVIDENCE_REGISTRY_ADDRESS || '',
  privateKey: process.env.BLOCKCHAIN_PRIVATE_KEY || '',
  gasLimit: parseInt(process.env.BLOCKCHAIN_GAS_LIMIT, 10) || 3000000,
  retryAttempts: parseInt(process.env.BLOCKCHAIN_RETRY_ATTEMPTS, 10) || 3,
  retryDelayMs: parseInt(process.env.BLOCKCHAIN_RETRY_DELAY_MS, 10) || 2000
};

module.exports = blockchainConfig;
