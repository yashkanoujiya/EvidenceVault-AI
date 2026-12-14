jest.mock('../../src/models/Evidence', () => ({ findOne: jest.fn() }));
jest.mock('../../src/models/IntegrityProof', () => ({ findOneAndUpdate: jest.fn() }));
jest.mock('../../src/models/AuditLog', () => ({ create: jest.fn().mockResolvedValue({}) }));
jest.mock('../../src/services/chainOfCustody.service', () => ({ addEntry: jest.fn() }));
jest.mock('../../src/config/blockchain.config', () => ({
  contractAddress: 'synthetic', privateKey: 'synthetic', retryAttempts: 2, retryDelayMs: 1
}));
jest.mock('../../src/blockchain/blockchain.service', () => ({ register: jest.fn() }));

const chain = require('../../src/blockchain/blockchain.service');
const Evidence = require('../../src/models/Evidence');
const { processNext } = require('../../src/services/evidence.worker');

it.each([true, false])('preserves manual review after registration retry, success=%s', async success => {
  const item = { _id: 'item', analysisStatus: 'manual_review', uploadedBy: 'user',
    sha256Hash: 'sample', workPending: true, save: jest.fn() };
  Evidence.findOne.mockReturnValue({ sort: async () => item });
  chain.register.mockReset().mockRejectedValueOnce(new Error('offline'));
  if (success) chain.register.mockResolvedValue({ txHash: 'proof', blockNumber: 1 });
  else chain.register.mockRejectedValue(new Error('offline'));
  await processNext();
  expect(chain.register).toHaveBeenCalledTimes(2);
  expect(item).toMatchObject({ workPending: false, status: 'manual_review',
    analysisStatus: 'manual_review', registrationStatus: success ? 'verified' : 'registration_failed' });
});
