/**
 * Unit tests for PasswordRecoveryService.redeem (task 3.5).
 *
 * Covers Requirements 1.5, 1.6, 1.7, 1.8:
 *   - 1.5: validate token + password before any persistence change.
 *   - 1.6: atomic effects — bcrypt(newPassword, 12), passwordHash update,
 *          token consumption, failedAttempts reset, isLocked/lockedUntil
 *          cleared, all sessions revoked with reason 'password_reset'.
 *   - 1.7: missing/consumed/expired/not-found token → RESET_TOKEN_INVALID;
 *          no password update, no token consumption.
 *   - 1.8: newPassword length outside [8, 128] → VALIDATION_ERROR;
 *          no password update, no token consumption.
 *
 * The Mongoose models, `mongoose.startSession`, bcrypt, and SessionService
 * are mocked end-to-end so this suite can run without a Mongo instance.
 */

const crypto = require('crypto');

// --- Mock bcrypt: deterministic hash with the salt cost recorded so we can
// assert Requirement 1.6's "cost factor 12" without actually computing a
// bcrypt hash (which is slow and would dominate the suite runtime).
const mockBcryptHash = jest.fn();
jest.mock('bcryptjs', () => ({
  hash: (...args) => mockBcryptHash(...args)
}));

// --- Mock User model.
const mockUserUpdateOne = jest.fn();
jest.mock('../../src/models/User', () => ({
  updateOne: (...args) => mockUserUpdateOne(...args)
}));

// --- Mock RecoveryToken model. `findOne` returns a Mongoose-Query-like object
// so we can assert `.session(session)` participation when called inside a
// transaction.
const mockRecoveryFindOne = jest.fn();
jest.mock('../../src/models/RecoveryToken', () => ({
  findOne: (...args) => mockRecoveryFindOne(...args),
  // The other methods are required by requestRecovery import resolution but
  // are never invoked from the redeem tests.
  create: jest.fn(),
  updateMany: jest.fn()
}));

// --- Mock email transport so the requestRecovery side of the module loads
// without a real config.
jest.mock('../../src/services/email/emailTransport.factory', () => ({
  getEmailTransport: () => ({ send: jest.fn() })
}));

// --- Mock mongoose.startSession.
const mockStartSession = jest.fn();
jest.mock('mongoose', () => ({
  startSession: (...args) => mockStartSession(...args)
}));

// --- Mock SessionService.revokeAllForUser.
const mockRevokeAllForUser = jest.fn();
jest.mock('../../src/services/session.service', () => ({
  revokeAllForUser: (...args) => mockRevokeAllForUser(...args),
  // Other surface methods are not used by redeem.
  recordIssuedJti: jest.fn(),
  isRevoked: jest.fn(),
  revoke: jest.fn(),
  logoutIdempotent: jest.fn(),
  _getInvalidatedTokens: () => new Set(),
  _getIssuedJtiRegistry: () => new Map()
}));

const passwordRecoveryService = require('../../src/services/passwordRecovery.service');

/**
 * Build a Mongoose-Query-style chainable object for `findOne(...)` results
 * that records whether `.session(session)` was attached and resolves to the
 * supplied record.
 *
 * @param {object|null} record
 * @returns {{ promise: Promise<any>, sessionAttached: { value: any|null } }}
 */
function makeQueryResolving(record) {
  const sessionAttached = { value: undefined };
  // The chainable object IS the thenable. Mongoose Query objects are
  // thenables that also expose `.session()` for chaining.
  const query = {
    session(s) {
      sessionAttached.value = s;
      return query;
    },
    then(resolve, reject) {
      try {
        return Promise.resolve(record).then(resolve, reject);
      } catch (err) {
        return Promise.reject(err).then(resolve, reject);
      }
    }
  };
  return { query, sessionAttached };
}

/**
 * Build a fake Mongoose session that behaves like a real one in
 * `withTransaction(cb)`: invoke the callback once, propagate its return
 * value, and surface its errors. Records the lifecycle for assertions.
 */
function makeSuccessfulSession() {
  const tracker = {
    started: false,
    committed: false,
    aborted: false,
    ended: false,
    callbackInvocations: 0
  };
  const session = {
    async withTransaction(cb) {
      tracker.started = true;
      tracker.callbackInvocations += 1;
      try {
        await cb();
        tracker.committed = true;
      } catch (err) {
        tracker.aborted = true;
        throw err;
      }
    },
    async endSession() {
      tracker.ended = true;
    }
  };
  return { session, tracker };
}

/**
 * Build a RecoveryToken-like document that supports `.save()` so the
 * consumed-marker write can be observed.
 */
function makeRecoveryRecord({
  userId = '64b000000000000000000001',
  rawToken,
  expiresAt = new Date(Date.now() + 5 * 60 * 1000),
  consumedAt = null
} = {}) {
  const tokenHash = crypto
    .createHash('sha256')
    .update(rawToken, 'utf8')
    .digest('hex');
  const saveCalls = [];
  const record = {
    _id: '64b000000000000000000099',
    userId,
    tokenHash,
    expiresAt,
    consumedAt,
    save: jest.fn(async function (opts) {
      saveCalls.push(opts);
      return record;
    }),
    saveCalls
  };
  return record;
}

describe('PasswordRecoveryService.redeem', () => {
  const RAW_TOKEN = 'a'.repeat(64);  // hex-shaped 256-bit token
  const VALID_PASSWORD = 'C0rrectHorseBatteryStaple!';

  beforeEach(() => {
    jest.clearAllMocks();
    mockBcryptHash.mockResolvedValue('bcrypt$cost12$fakehash');
    mockUserUpdateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
    mockRevokeAllForUser.mockResolvedValue(undefined);

    const { session } = makeSuccessfulSession();
    mockStartSession.mockResolvedValue(session);
  });

  // ---------------------------------------------------------------------------
  // Requirement 1.8 — newPassword length validation
  // ---------------------------------------------------------------------------
  describe('newPassword length validation (Requirement 1.8)', () => {
    it.each([
      ['too short', 'short'],
      ['empty', ''],
      ['too long', 'x'.repeat(129)]
    ])('rejects %s newPassword with VALIDATION_ERROR before any persistence', async (_label, badPassword) => {
      await expect(
        passwordRecoveryService.redeem({
          rawToken: RAW_TOKEN,
          newPassword: badPassword
        })
      ).rejects.toMatchObject({
        name: 'RecoveryError',
        code: 'VALIDATION_ERROR',
        statusCode: 400
      });

      // Length validation precedes any DB touch.
      expect(mockRecoveryFindOne).not.toHaveBeenCalled();
      expect(mockBcryptHash).not.toHaveBeenCalled();
      expect(mockUserUpdateOne).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    });

    it.each([
      ['exactly 8 chars', 'a'.repeat(8)],
      ['exactly 128 chars', 'a'.repeat(128)]
    ])('accepts boundary length %s', async (_label, password) => {
      const record = makeRecoveryRecord({ rawToken: RAW_TOKEN });
      const { query } = makeQueryResolving(record);
      mockRecoveryFindOne.mockReturnValue(query);

      // Inside the transaction the second findValidTokenRecord lookup runs.
      const { query: txQuery } = makeQueryResolving(record);
      mockRecoveryFindOne.mockReturnValueOnce(query); // preflight
      mockRecoveryFindOne.mockReturnValueOnce(txQuery); // in-transaction

      await expect(
        passwordRecoveryService.redeem({ rawToken: RAW_TOKEN, newPassword: password })
      ).resolves.toEqual({ userId: String(record.userId) });

      expect(mockBcryptHash).toHaveBeenCalledWith(password, 12);
    });
  });

  // ---------------------------------------------------------------------------
  // Requirement 1.7 — token validation
  // ---------------------------------------------------------------------------
  describe('token validation (Requirement 1.7)', () => {
    it('throws RESET_TOKEN_INVALID when rawToken is missing', async () => {
      await expect(
        passwordRecoveryService.redeem({
          rawToken: '',
          newPassword: VALID_PASSWORD
        })
      ).rejects.toMatchObject({
        name: 'RecoveryError',
        code: 'RESET_TOKEN_INVALID',
        statusCode: 400
      });

      expect(mockRecoveryFindOne).not.toHaveBeenCalled();
      expect(mockBcryptHash).not.toHaveBeenCalled();
      expect(mockUserUpdateOne).not.toHaveBeenCalled();
    });

    it('throws RESET_TOKEN_INVALID when no record matches the supplied token', async () => {
      const { query } = makeQueryResolving(null);
      mockRecoveryFindOne.mockReturnValue(query);

      await expect(
        passwordRecoveryService.redeem({
          rawToken: RAW_TOKEN,
          newPassword: VALID_PASSWORD
        })
      ).rejects.toMatchObject({
        code: 'RESET_TOKEN_INVALID',
        statusCode: 400
      });

      expect(mockBcryptHash).not.toHaveBeenCalled();
      expect(mockUserUpdateOne).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    });

    it('throws RESET_TOKEN_INVALID when the matched record is already consumed', async () => {
      const record = makeRecoveryRecord({
        rawToken: RAW_TOKEN,
        consumedAt: new Date()
      });
      const { query } = makeQueryResolving(record);
      mockRecoveryFindOne.mockReturnValue(query);

      await expect(
        passwordRecoveryService.redeem({
          rawToken: RAW_TOKEN,
          newPassword: VALID_PASSWORD
        })
      ).rejects.toMatchObject({ code: 'RESET_TOKEN_INVALID' });

      expect(mockBcryptHash).not.toHaveBeenCalled();
      expect(mockUserUpdateOne).not.toHaveBeenCalled();
      expect(record.save).not.toHaveBeenCalled();
    });

    it('throws RESET_TOKEN_INVALID when the matched record has expired', async () => {
      const record = makeRecoveryRecord({
        rawToken: RAW_TOKEN,
        expiresAt: new Date(Date.now() - 1000)
      });
      const { query } = makeQueryResolving(record);
      mockRecoveryFindOne.mockReturnValue(query);

      await expect(
        passwordRecoveryService.redeem({
          rawToken: RAW_TOKEN,
          newPassword: VALID_PASSWORD
        })
      ).rejects.toMatchObject({ code: 'RESET_TOKEN_INVALID' });

      expect(mockBcryptHash).not.toHaveBeenCalled();
      expect(mockUserUpdateOne).not.toHaveBeenCalled();
      expect(record.save).not.toHaveBeenCalled();
    });

    it('looks up the record by SHA-256 hash of the raw token, not by the raw token', async () => {
      const { query } = makeQueryResolving(null);
      mockRecoveryFindOne.mockReturnValue(query);

      try {
        await passwordRecoveryService.redeem({
          rawToken: RAW_TOKEN,
          newPassword: VALID_PASSWORD
        });
      } catch (_swallow) {
        /* expected — no record */
      }

      const expectedHash = crypto
        .createHash('sha256')
        .update(RAW_TOKEN, 'utf8')
        .digest('hex');
      expect(mockRecoveryFindOne).toHaveBeenCalledWith({ tokenHash: expectedHash });
      // The raw token must never be passed to the persistence layer.
      const findOneCalls = mockRecoveryFindOne.mock.calls;
      for (const call of findOneCalls) {
        expect(JSON.stringify(call)).not.toContain(RAW_TOKEN);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Requirement 1.6 — atomic effects on success
  // ---------------------------------------------------------------------------
  describe('atomic effects on success (Requirement 1.6)', () => {
    it('hashes the password with bcrypt cost 12, updates the user, marks the token consumed, and revokes sessions', async () => {
      const record = makeRecoveryRecord({ rawToken: RAW_TOKEN });

      // First call (preflight) and second call (inside transaction) both
      // return the record. Two distinct query objects so we can verify the
      // second one had `.session(session)` attached.
      const preflight = makeQueryResolving(record);
      const inTx = makeQueryResolving(record);
      mockRecoveryFindOne
        .mockReturnValueOnce(preflight.query)
        .mockReturnValueOnce(inTx.query);

      const { session, tracker } = makeSuccessfulSession();
      mockStartSession.mockResolvedValue(session);

      const result = await passwordRecoveryService.redeem({
        rawToken: RAW_TOKEN,
        newPassword: VALID_PASSWORD
      });

      // Returned shape per design.
      expect(result).toEqual({ userId: String(record.userId) });

      // Bcrypt cost 12 (Requirement 1.6).
      expect(mockBcryptHash).toHaveBeenCalledTimes(1);
      expect(mockBcryptHash).toHaveBeenCalledWith(VALID_PASSWORD, 12);

      // User update sets passwordHash, resets failedAttempts, clears lock fields.
      expect(mockUserUpdateOne).toHaveBeenCalledTimes(1);
      const [filter, update, opts] = mockUserUpdateOne.mock.calls[0];
      expect(filter).toEqual({ _id: record.userId });
      expect(update.$set.passwordHash).toBe('bcrypt$cost12$fakehash');
      expect(update.$set.failedAttempts).toBe(0);
      expect(update.$set.isLocked).toBe(false);
      expect(update.$set.lockedUntil).toBeNull();
      // Update participates in the same session as the token consumption.
      expect(opts).toBeDefined();
      expect(opts.session).toBe(session);

      // Token marked consumed via save() inside the same session.
      expect(record.save).toHaveBeenCalledTimes(1);
      expect(record.save).toHaveBeenCalledWith({ session });
      expect(record.consumedAt).toBeInstanceOf(Date);

      // The transaction-internal lookup attached the session.
      expect(inTx.sessionAttached.value).toBe(session);

      // Transaction lifecycle.
      expect(tracker.committed).toBe(true);
      expect(tracker.aborted).toBe(false);
      expect(tracker.ended).toBe(true);

      // Sessions revoked AFTER the transaction commits, with reason 'password_reset'.
      expect(mockRevokeAllForUser).toHaveBeenCalledTimes(1);
      expect(mockRevokeAllForUser).toHaveBeenCalledWith({
        userId: String(record.userId),
        reason: 'password_reset'
      });
    });

    it('does not revoke sessions when the user no longer exists (RESET_TOKEN_INVALID)', async () => {
      const record = makeRecoveryRecord({ rawToken: RAW_TOKEN });
      const preflight = makeQueryResolving(record);
      const inTx = makeQueryResolving(record);
      mockRecoveryFindOne
        .mockReturnValueOnce(preflight.query)
        .mockReturnValueOnce(inTx.query);

      // User update finds no matching user.
      mockUserUpdateOne.mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 });

      await expect(
        passwordRecoveryService.redeem({
          rawToken: RAW_TOKEN,
          newPassword: VALID_PASSWORD
        })
      ).rejects.toMatchObject({ code: 'RESET_TOKEN_INVALID' });

      // SessionService MUST NOT be invoked when the action failed.
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    });

    it('aborts the transaction if a parallel redemption consumed the token first', async () => {
      // Preflight finds an active token, but inside the transaction the
      // record has been consumed by a concurrent redeem. The TOCTOU re-read
      // must catch this.
      const activeRecord = makeRecoveryRecord({ rawToken: RAW_TOKEN });
      const consumedRecord = makeRecoveryRecord({
        rawToken: RAW_TOKEN,
        consumedAt: new Date()
      });

      const preflight = makeQueryResolving(activeRecord);
      const inTx = makeQueryResolving(consumedRecord);
      mockRecoveryFindOne
        .mockReturnValueOnce(preflight.query)
        .mockReturnValueOnce(inTx.query);

      const { session, tracker } = makeSuccessfulSession();
      mockStartSession.mockResolvedValue(session);

      await expect(
        passwordRecoveryService.redeem({
          rawToken: RAW_TOKEN,
          newPassword: VALID_PASSWORD
        })
      ).rejects.toMatchObject({ code: 'RESET_TOKEN_INVALID' });

      // The transaction was aborted by the thrown RecoveryError.
      expect(tracker.aborted).toBe(true);
      expect(tracker.committed).toBe(false);
      // No password hash, no user update, no session revocation.
      expect(mockBcryptHash).not.toHaveBeenCalled();
      expect(mockUserUpdateOne).not.toHaveBeenCalled();
      expect(mockRevokeAllForUser).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Standalone-Mongo fallback (transactions unavailable)
  // ---------------------------------------------------------------------------
  describe('standalone-Mongo fallback (transactions unavailable)', () => {
    it('falls back to non-transactional path when startSession fails', async () => {
      mockStartSession.mockRejectedValue(new Error('Transactions are not supported'));

      const record = makeRecoveryRecord({ rawToken: RAW_TOKEN });
      // Two findOne calls: preflight + non-transactional re-read.
      const preflight = makeQueryResolving(record);
      const fallback = makeQueryResolving(record);
      mockRecoveryFindOne
        .mockReturnValueOnce(preflight.query)
        .mockReturnValueOnce(fallback.query);

      const result = await passwordRecoveryService.redeem({
        rawToken: RAW_TOKEN,
        newPassword: VALID_PASSWORD
      });

      expect(result).toEqual({ userId: String(record.userId) });
      expect(mockBcryptHash).toHaveBeenCalledWith(VALID_PASSWORD, 12);
      expect(mockUserUpdateOne).toHaveBeenCalledTimes(1);
      // No session option attached when the fallback path runs.
      const [, , opts] = mockUserUpdateOne.mock.calls[0];
      expect(opts).toBeUndefined();
      expect(record.save).toHaveBeenCalledWith();
      expect(mockRevokeAllForUser).toHaveBeenCalledWith({
        userId: String(record.userId),
        reason: 'password_reset'
      });
    });

    it('falls back when withTransaction surfaces the standalone-Mongo error', async () => {
      const session = {
        async withTransaction() {
          const err = new Error(
            'Transaction numbers are only allowed on a replica set member or mongos'
          );
          throw err;
        },
        async endSession() {}
      };
      mockStartSession.mockResolvedValue(session);

      const record = makeRecoveryRecord({ rawToken: RAW_TOKEN });
      // findValidTokenRecord is called: preflight (succeeds) and once for
      // the non-transactional fallback re-read.
      const preflight = makeQueryResolving(record);
      const fallback = makeQueryResolving(record);
      mockRecoveryFindOne
        .mockReturnValueOnce(preflight.query)
        .mockReturnValueOnce(fallback.query);

      const result = await passwordRecoveryService.redeem({
        rawToken: RAW_TOKEN,
        newPassword: VALID_PASSWORD
      });

      expect(result).toEqual({ userId: String(record.userId) });
      expect(mockUserUpdateOne).toHaveBeenCalledTimes(1);
      expect(mockRevokeAllForUser).toHaveBeenCalledTimes(1);
    });
  });
});
