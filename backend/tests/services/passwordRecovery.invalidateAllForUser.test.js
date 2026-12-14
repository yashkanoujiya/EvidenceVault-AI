/**
 * Unit tests for PasswordRecoveryService.invalidateAllForUser (task 3.6).
 *
 * Covers Requirement 4.9 — the "force password reset" orchestration must be
 * able to mark every unconsumed RecoveryToken for the target user as
 * consumed before a fresh recovery token is issued.
 *
 * The Mongoose models, mongoose.startSession, bcrypt, and SessionService
 * are mocked end-to-end so this suite runs without a Mongo instance, mirror
 * ing the conventions established by the sibling redeem and requestRecovery
 * suites.
 */

// --- Mock RecoveryToken model so we can observe the updateMany call.
const mockRecoveryUpdateMany = jest.fn();
jest.mock('../../src/models/RecoveryToken', () => ({
  updateMany: (...args) => mockRecoveryUpdateMany(...args),
  // Required by other code paths that load alongside the service.
  findOne: jest.fn(),
  create: jest.fn()
}));

// --- Stub the dependencies used elsewhere in the module so it loads
// cleanly in isolation.
jest.mock('../../src/models/User', () => ({
  findOne: jest.fn(),
  updateOne: jest.fn()
}));
jest.mock('../../src/services/email/emailTransport.factory', () => ({
  getEmailTransport: () => ({ send: jest.fn() })
}));
jest.mock('mongoose', () => ({
  startSession: jest.fn()
}));
jest.mock('../../src/services/session.service', () => ({
  revokeAllForUser: jest.fn(),
  recordIssuedJti: jest.fn(),
  isRevoked: jest.fn(),
  revoke: jest.fn(),
  logoutIdempotent: jest.fn()
}));
jest.mock('bcryptjs', () => ({ hash: jest.fn() }));

const passwordRecoveryService = require('../../src/services/passwordRecovery.service');

describe('PasswordRecoveryService.invalidateAllForUser (task 3.6, Requirement 4.9)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRecoveryUpdateMany.mockResolvedValue({ modifiedCount: 0 });
  });

  it('exposes invalidateAllForUser as a named module export', () => {
    expect(typeof passwordRecoveryService.invalidateAllForUser).toBe('function');
  });

  it('marks every unconsumed RecoveryToken for the target user as consumed', async () => {
    const userId = '64b0000000000000deadbeef';

    await passwordRecoveryService.invalidateAllForUser(userId);

    expect(mockRecoveryUpdateMany).toHaveBeenCalledTimes(1);
    const [filter, update] = mockRecoveryUpdateMany.mock.calls[0];

    // Filter targets the supplied user's unconsumed tokens.
    expect(filter).toEqual({ userId, consumedAt: null });

    // Update flips consumedAt from null to a Date instant.
    expect(update).toMatchObject({ $set: { consumedAt: expect.any(Date) } });
  });

  it('is a no-op shape when the user has no outstanding tokens', async () => {
    mockRecoveryUpdateMany.mockResolvedValueOnce({ modifiedCount: 0 });

    await expect(
      passwordRecoveryService.invalidateAllForUser('64b0000000000000cafef00d')
    ).resolves.toBeUndefined();

    expect(mockRecoveryUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('does not modify already-consumed tokens (filter excludes consumedAt != null)', async () => {
    await passwordRecoveryService.invalidateAllForUser('64b0000000000000abcdef01');

    const [filter] = mockRecoveryUpdateMany.mock.calls[0];
    // The filter must be exactly { userId, consumedAt: null } — no stray
    // operators that could affect already-consumed records.
    expect(Object.keys(filter).sort()).toEqual(['consumedAt', 'userId']);
    expect(filter.consumedAt).toBeNull();
  });

  it('propagates the underlying datastore error so callers can surface it', async () => {
    const boom = new Error('mongo unreachable');
    mockRecoveryUpdateMany.mockRejectedValueOnce(boom);

    await expect(
      passwordRecoveryService.invalidateAllForUser('64b00000000000000000face')
    ).rejects.toBe(boom);
  });
});
