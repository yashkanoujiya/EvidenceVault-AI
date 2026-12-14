/**
 * Unit tests for PasswordRecoveryService.requestRecovery
 *
 * Covers Requirements 1.1, 1.2, 1.3, 1.4 — the leaf scope of task 3.1:
 *   - Constant-floor latency across hit / disabled / no-match branches.
 *   - 256-bit raw token, SHA-256 persisted, 15-minute expiry.
 *   - Prior unconsumed tokens are invalidated before issuing a new one.
 *   - DisabledUser path persists nothing and dispatches no email but does
 *     clean up prior unconsumed tokens.
 *   - No-match path persists nothing and dispatches no email.
 */

const crypto = require('crypto');

// --- Mock the email transport factory before requiring the service.
// Variables prefixed with `mock` are explicitly permitted inside hoisted
// jest.mock factories.
const mockSend = jest.fn();
jest.mock('../../src/services/email/emailTransport.factory', () => ({
  getEmailTransport: () => ({ send: mockSend })
}));

// --- Mock User and RecoveryToken models with controllable behaviour.
const mockUserFindOne = jest.fn();
jest.mock('../../src/models/User', () => ({
  findOne: (...args) => mockUserFindOne(...args)
}));

const mockRecoveryCreate = jest.fn();
const mockRecoveryUpdateMany = jest.fn();
jest.mock('../../src/models/RecoveryToken', () => ({
  create: (...args) => mockRecoveryCreate(...args),
  updateMany: (...args) => mockRecoveryUpdateMany(...args)
}));

const passwordRecoveryService = require('../../src/services/passwordRecovery.service');

/**
 * Helper: build a User-like document.
 */
function makeUser({
  id = '507f1f77bcf86cd799439011',
  email = 'investigator@example.test',
  isDisabled = false
} = {}) {
  return { _id: id, email, isDisabled };
}

describe('PasswordRecoveryService.requestRecovery', () => {
  const ORIGINAL_FLOOR = process.env.RESPONSE_FLOOR_MS;

  beforeEach(() => {
    jest.clearAllMocks();
    // Shorten the floor so the suite runs in seconds rather than minutes.
    process.env.RESPONSE_FLOOR_MS = '50';
    mockSend.mockResolvedValue(undefined);
    mockRecoveryCreate.mockResolvedValue({});
    mockRecoveryUpdateMany.mockResolvedValue({ modifiedCount: 0 });
  });

  afterAll(() => {
    if (ORIGINAL_FLOOR === undefined) {
      delete process.env.RESPONSE_FLOOR_MS;
    } else {
      process.env.RESPONSE_FLOOR_MS = ORIGINAL_FLOOR;
    }
  });

  describe('existing active user', () => {
    it('persists a SHA-256 token hash with a 15-minute expiry and dispatches an email', async () => {
      const user = makeUser();
      mockUserFindOne.mockResolvedValue(user);

      const before = Date.now();
      const result = await passwordRecoveryService.requestRecovery({
        email: user.email,
        requestStartedAt: before
      });
      const after = Date.now();

      expect(result).toEqual({ delivered: true });

      // Prior tokens were invalidated before persisting the new one.
      expect(mockRecoveryUpdateMany).toHaveBeenCalledTimes(1);
      expect(mockRecoveryUpdateMany).toHaveBeenCalledWith(
        { userId: user._id, consumedAt: null },
        { $set: { consumedAt: expect.any(Date) } }
      );
      expect(mockRecoveryUpdateMany).toHaveBeenCalledBefore(mockRecoveryCreate);

      // Exactly one new token persisted with the right shape.
      expect(mockRecoveryCreate).toHaveBeenCalledTimes(1);
      const persisted = mockRecoveryCreate.mock.calls[0][0];
      expect(persisted.userId).toBe(user._id);
      expect(persisted.consumedAt).toBeNull();
      // Hash is 64 lowercase hex characters (SHA-256 hex digest).
      expect(persisted.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      // Expiry is ~now + 15 minutes (900 seconds). Allow generous slack.
      const expiresAtMs = persisted.expiresAt.getTime();
      const targetMs = before + 900 * 1000;
      expect(expiresAtMs).toBeGreaterThanOrEqual(targetMs - 5000);
      expect(expiresAtMs).toBeLessThanOrEqual(after + 905 * 1000);

      // Email dispatched with the raw token embedded in the body.
      expect(mockSend).toHaveBeenCalledTimes(1);
      const message = mockSend.mock.calls[0][0];
      expect(message.to).toBe(user.email);
      expect(typeof message.subject).toBe('string');
      expect(message.subject.length).toBeGreaterThan(0);
      // The body should reference the reset link path so the user can redeem.
      expect(message.body).toContain('/auth/reset-password?token=');
    });

    it('persists the SHA-256 of the raw token (not the raw token itself)', async () => {
      const user = makeUser();
      mockUserFindOne.mockResolvedValue(user);

      await passwordRecoveryService.requestRecovery({
        email: user.email,
        requestStartedAt: Date.now()
      });

      const persistedHash = mockRecoveryCreate.mock.calls[0][0].tokenHash;
      const emailBody = mockSend.mock.calls[0][0].body;

      // Extract the raw token from the email body's reset link.
      const match = emailBody.match(/token=([0-9a-f]+)/);
      expect(match).not.toBeNull();
      const rawToken = match[1];
      // 256 bits → 64 hex chars.
      expect(rawToken).toHaveLength(64);

      const expectedHash = crypto
        .createHash('sha256')
        .update(rawToken, 'utf8')
        .digest('hex');
      expect(persistedHash).toBe(expectedHash);
      // The raw token must not be persisted directly.
      expect(persistedHash).not.toBe(rawToken);
    });

    it('still returns delivered=false but keeps the persisted token when the transport fails', async () => {
      const user = makeUser();
      mockUserFindOne.mockResolvedValue(user);
      mockSend.mockRejectedValueOnce(new Error('SMTP unavailable'));

      const result = await passwordRecoveryService.requestRecovery({
        email: user.email,
        requestStartedAt: Date.now()
      });

      // Persistence happened.
      expect(mockRecoveryCreate).toHaveBeenCalledTimes(1);
      // But delivery is reported false so the controller can audit failure.
      expect(result).toEqual({ delivered: false });
    });
  });

  describe('disabled user', () => {
    it('invalidates prior unconsumed tokens but issues no new token and dispatches no email', async () => {
      const user = makeUser({ isDisabled: true });
      mockUserFindOne.mockResolvedValue(user);

      const result = await passwordRecoveryService.requestRecovery({
        email: user.email,
        requestStartedAt: Date.now()
      });

      expect(result).toEqual({ delivered: false });

      expect(mockRecoveryUpdateMany).toHaveBeenCalledTimes(1);
      expect(mockRecoveryUpdateMany).toHaveBeenCalledWith(
        { userId: user._id, consumedAt: null },
        { $set: { consumedAt: expect.any(Date) } }
      );

      expect(mockRecoveryCreate).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe('no matching user', () => {
    it('persists nothing and dispatches no email', async () => {
      mockUserFindOne.mockResolvedValue(null);

      const result = await passwordRecoveryService.requestRecovery({
        email: 'ghost@example.test',
        requestStartedAt: Date.now()
      });

      expect(result).toEqual({ delivered: false });
      expect(mockRecoveryUpdateMany).not.toHaveBeenCalled();
      expect(mockRecoveryCreate).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('persists nothing for missing or malformed email input', async () => {
      // A missing email string short-circuits the lookup.
      const result1 = await passwordRecoveryService.requestRecovery({
        email: '',
        requestStartedAt: Date.now()
      });
      const result2 = await passwordRecoveryService.requestRecovery({
        requestStartedAt: Date.now()
      });

      expect(result1).toEqual({ delivered: false });
      expect(result2).toEqual({ delivered: false });
      expect(mockRecoveryCreate).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe('latency floor (Requirement 1.1, enumeration resistance)', () => {
    it('pads the response to at least the configured floor regardless of branch', async () => {
      process.env.RESPONSE_FLOOR_MS = '120';

      // Branch (1): existing active user.
      mockUserFindOne.mockResolvedValueOnce(makeUser());
      const t1 = Date.now();
      await passwordRecoveryService.requestRecovery({
        email: 'a@example.test',
        requestStartedAt: t1
      });
      const elapsed1 = Date.now() - t1;

      // Branch (2): disabled user.
      mockUserFindOne.mockResolvedValueOnce(makeUser({ isDisabled: true }));
      const t2 = Date.now();
      await passwordRecoveryService.requestRecovery({
        email: 'b@example.test',
        requestStartedAt: t2
      });
      const elapsed2 = Date.now() - t2;

      // Branch (3): no match.
      mockUserFindOne.mockResolvedValueOnce(null);
      const t3 = Date.now();
      await passwordRecoveryService.requestRecovery({
        email: 'c@example.test',
        requestStartedAt: t3
      });
      const elapsed3 = Date.now() - t3;

      // Each branch waits at least the floor (allow a small timer-rounding
      // tolerance — Node's setTimeout can fire a millisecond or two early
      // depending on host scheduling).
      expect(elapsed1).toBeGreaterThanOrEqual(115);
      expect(elapsed2).toBeGreaterThanOrEqual(115);
      expect(elapsed3).toBeGreaterThanOrEqual(115);
    });

    it('falls back to the design default of 1500 ms when RESPONSE_FLOOR_MS is unset', () => {
      expect(passwordRecoveryService.RESPONSE_FLOOR_MS_DEFAULT).toBe(1500);
    });
  });
});

// --- jest matcher polyfill: toHaveBeenCalledBefore ---
// jest does not ship with `toHaveBeenCalledBefore` natively. The simplest
// in-file shim is enough for the single ordering assertion above.
expect.extend({
  toHaveBeenCalledBefore(receivedMock, otherMock) {
    if (!receivedMock || !receivedMock.mock || !otherMock || !otherMock.mock) {
      return {
        pass: false,
        message: () =>
          'toHaveBeenCalledBefore: both arguments must be jest.fn() mocks'
      };
    }
    const receivedOrder = receivedMock.mock.invocationCallOrder[0];
    const otherOrder = otherMock.mock.invocationCallOrder[0];
    if (receivedOrder == null) {
      return {
        pass: false,
        message: () => 'toHaveBeenCalledBefore: receivedMock was never called'
      };
    }
    if (otherOrder == null) {
      return {
        pass: false,
        message: () => 'toHaveBeenCalledBefore: otherMock was never called'
      };
    }
    const pass = receivedOrder < otherOrder;
    return {
      pass,
      message: () =>
        `expected first invocation order ${receivedOrder} to be ${
          pass ? 'NOT ' : ''
        }before ${otherOrder}`
    };
  }
});
