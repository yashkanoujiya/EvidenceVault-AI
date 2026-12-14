/**
 * Unit tests for SessionService (task 4.1)
 *
 * Covers:
 *   - recordIssuedJti — populates the in-memory registry consumed by
 *     revokeAllForUser (task 4.2).
 *   - isRevoked        — true iff a SessionRevocation document exists for jti.
 *   - revoke           — upserts; duplicate jti is a no-op preserving the
 *     original revokedAt/reason/userId/expiresAt (Requirement 3.1).
 *   - logoutIdempotent — never throws regardless of token state (Req 3.4).
 *
 * The SessionRevocation Mongoose model is mocked end-to-end so these tests
 * don't need a live Mongo instance, mirroring the project's existing service
 * test conventions.
 */

const jwt = require('jsonwebtoken');

jest.mock('../../src/models/SessionRevocation', () => ({
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn(),
  deleteMany: jest.fn()
}));

const SessionRevocation = require('../../src/models/SessionRevocation');
const appConfig = require('../../src/config/app.config');

const sessionService = require('../../src/services/session.service');

const REFRESH_SECRET = appConfig.jwtRefreshSecret;

/**
 * Helper that mimics Mongoose's `findOne(...).lean()` chain by returning an
 * object whose `lean` returns the eventual value.
 */
function leanWrap(value) {
  return { lean: jest.fn().mockResolvedValue(value) };
}

describe('SessionService (task 4.1)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionService._getInvalidatedTokens().clear();
    sessionService._getIssuedJtiRegistry().clear();
  });

  // -------------------------------------------------------------------------
  // recordIssuedJti
  // -------------------------------------------------------------------------
  describe('recordIssuedJti', () => {
    it('records the jti, userId, and expiresAt in the in-memory registry', () => {
      const expiresAt = new Date('2099-01-01T00:00:00Z');

      sessionService.recordIssuedJti({
        jti: 'jti-1',
        userId: 'user-1',
        expiresAt
      });

      const registry = sessionService._getIssuedJtiRegistry();
      expect(registry.has('jti-1')).toBe(true);
      const entry = registry.get('jti-1');
      expect(entry.userId).toBe('user-1');
      expect(entry.expiresAt).toEqual(expiresAt);
    });

    it('coerces ISO strings and epoch milliseconds into Date instances', () => {
      sessionService.recordIssuedJti({
        jti: 'jti-iso',
        userId: 'user-2',
        expiresAt: '2030-06-15T12:00:00Z'
      });
      sessionService.recordIssuedJti({
        jti: 'jti-num',
        userId: 'user-3',
        expiresAt: 1893456000000
      });

      const registry = sessionService._getIssuedJtiRegistry();
      expect(registry.get('jti-iso').expiresAt).toBeInstanceOf(Date);
      expect(registry.get('jti-num').expiresAt).toBeInstanceOf(Date);
    });

    it('overwrites a prior entry when the same jti is recorded twice', () => {
      sessionService.recordIssuedJti({
        jti: 'jti-dup',
        userId: 'user-A',
        expiresAt: new Date('2099-01-01T00:00:00Z')
      });
      sessionService.recordIssuedJti({
        jti: 'jti-dup',
        userId: 'user-B',
        expiresAt: new Date('2099-02-01T00:00:00Z')
      });

      const entry = sessionService._getIssuedJtiRegistry().get('jti-dup');
      expect(entry.userId).toBe('user-B');
    });

    it('ignores calls missing jti or userId (best-effort registry)', () => {
      sessionService.recordIssuedJti({ jti: '', userId: 'u' });
      sessionService.recordIssuedJti({ jti: 'j', userId: '' });
      sessionService.recordIssuedJti();

      expect(sessionService._getIssuedJtiRegistry().size).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // isRevoked
  // -------------------------------------------------------------------------
  describe('isRevoked', () => {
    it('returns true when a SessionRevocation document exists for the jti', async () => {
      SessionRevocation.findOne.mockReturnValue(
        leanWrap({ jti: 'jti-1', userId: 'u', reason: 'user_logout' })
      );

      await expect(sessionService.isRevoked('jti-1')).resolves.toBe(true);
      expect(SessionRevocation.findOne).toHaveBeenCalledWith({ jti: 'jti-1' });
    });

    it('returns false when no document exists for the jti', async () => {
      SessionRevocation.findOne.mockReturnValue(leanWrap(null));

      await expect(sessionService.isRevoked('jti-2')).resolves.toBe(false);
    });

    it('returns false for falsy jti without hitting the database', async () => {
      await expect(sessionService.isRevoked('')).resolves.toBe(false);
      await expect(sessionService.isRevoked(null)).resolves.toBe(false);
      await expect(sessionService.isRevoked(undefined)).resolves.toBe(false);
      expect(SessionRevocation.findOne).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // revoke
  // -------------------------------------------------------------------------
  describe('revoke', () => {
    it('inserts a new SessionRevocation when no record exists for jti', async () => {
      // rawResult shape: lastErrorObject.updatedExisting === false ⇒ insert.
      SessionRevocation.findOneAndUpdate.mockResolvedValue({
        value: null,
        lastErrorObject: { updatedExisting: false, upserted: 'oid' }
      });

      const expiresAt = new Date('2099-01-01T00:00:00Z');
      const result = await sessionService.revoke({
        jti: 'jti-new',
        userId: 'user-1',
        reason: 'user_logout',
        expiresAt
      });

      expect(result).toEqual({ jti: 'jti-new', inserted: true });
      expect(SessionRevocation.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, opts] = SessionRevocation.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({ jti: 'jti-new' });
      // The set-on-insert payload preserves caller-supplied fields verbatim
      // and stamps a fresh revokedAt; duplicates therefore preserve the
      // original revokedAt because nothing in $set ever overwrites it.
      expect(update.$setOnInsert).toEqual(
        expect.objectContaining({
          jti: 'jti-new',
          userId: 'user-1',
          reason: 'user_logout',
          expiresAt
        })
      );
      expect(update.$setOnInsert.revokedAt).toBeInstanceOf(Date);
      expect(opts).toEqual(
        expect.objectContaining({ upsert: true, rawResult: true })
      );
    });

    it('is a no-op when a record already exists for jti (preserves original)', async () => {
      // updatedExisting === true ⇒ existing record found, $setOnInsert was
      // ignored. We assert that revokedAt/reason/userId of the existing
      // document are *not* overwritten because we never set them outside
      // of $setOnInsert.
      SessionRevocation.findOneAndUpdate.mockResolvedValue({
        value: {
          jti: 'jti-existing',
          userId: 'original-user',
          reason: 'logout_all',
          revokedAt: new Date('2020-01-01T00:00:00Z'),
          expiresAt: new Date('2030-01-01T00:00:00Z')
        },
        lastErrorObject: { updatedExisting: true }
      });

      const result = await sessionService.revoke({
        jti: 'jti-existing',
        userId: 'different-user',
        reason: 'admin_disable',
        expiresAt: new Date('2099-01-01T00:00:00Z')
      });

      expect(result).toEqual({ jti: 'jti-existing', inserted: false });

      // Verify the operator we send is purely $setOnInsert (no $set), so
      // duplicates cannot mutate the original revokedAt/reason/userId.
      const update = SessionRevocation.findOneAndUpdate.mock.calls[0][1];
      expect(update.$set).toBeUndefined();
      expect(Object.keys(update)).toEqual(['$setOnInsert']);
    });

    it('treats a duplicate-key (E11000) race as a no-op rather than an error', async () => {
      const dupErr = Object.assign(new Error('E11000 duplicate key'), {
        code: 11000
      });
      SessionRevocation.findOneAndUpdate.mockRejectedValue(dupErr);

      await expect(
        sessionService.revoke({
          jti: 'jti-race',
          userId: 'user-1',
          reason: 'user_logout',
          expiresAt: new Date('2099-01-01T00:00:00Z')
        })
      ).resolves.toEqual({ jti: 'jti-race', inserted: false });
    });

    it('throws when required fields are missing', async () => {
      await expect(sessionService.revoke({})).rejects.toThrow(/jti is required/);
      await expect(
        sessionService.revoke({ jti: 'j' })
      ).rejects.toThrow(/userId is required/);
      await expect(
        sessionService.revoke({ jti: 'j', userId: 'u' })
      ).rejects.toThrow(/reason is required/);
    });

    it('defaults expiresAt to now + refresh-token lifetime when omitted', async () => {
      SessionRevocation.findOneAndUpdate.mockResolvedValue({
        value: null,
        lastErrorObject: { updatedExisting: false }
      });

      const before = Date.now();
      await sessionService.revoke({
        jti: 'jti-default-exp',
        userId: 'user-1',
        reason: 'user_logout'
      });
      const after = Date.now();

      const update = SessionRevocation.findOneAndUpdate.mock.calls[0][1];
      const exp = update.$setOnInsert.expiresAt;
      expect(exp).toBeInstanceOf(Date);
      // Should be roughly "now + 7d" (the default refresh-token lifetime)
      // — bound the assertion loosely to avoid clock-tick flakiness.
      const minMs = before + 6 * 24 * 60 * 60 * 1000;
      const maxMs = after + 8 * 24 * 60 * 60 * 1000;
      expect(exp.getTime()).toBeGreaterThanOrEqual(minMs);
      expect(exp.getTime()).toBeLessThanOrEqual(maxMs);
    });
  });

  // -------------------------------------------------------------------------
  // revokeAllForUser
  // -------------------------------------------------------------------------
  describe('revokeAllForUser (task 4.2)', () => {
    /**
     * Helper: configure findOneAndUpdate to return a "fresh insert" result
     * for every call. The exact result shape mirrors what `revoke` (task 4.1)
     * already exercises elsewhere in this file.
     */
    function mockAllInserts() {
      SessionRevocation.findOneAndUpdate.mockResolvedValue({
        value: null,
        lastErrorObject: { updatedExisting: false }
      });
    }

    it('inserts one SessionRevocation per known jti for the user', async () => {
      mockAllInserts();

      const expA = new Date('2099-01-01T00:00:00Z');
      const expB = new Date('2099-02-01T00:00:00Z');
      sessionService.recordIssuedJti({ jti: 'jti-A', userId: 'user-1', expiresAt: expA });
      sessionService.recordIssuedJti({ jti: 'jti-B', userId: 'user-1', expiresAt: expB });
      // Unrelated user — must not be revoked.
      sessionService.recordIssuedJti({
        jti: 'jti-other',
        userId: 'user-2',
        expiresAt: new Date('2099-03-01T00:00:00Z')
      });

      const result = await sessionService.revokeAllForUser({
        userId: 'user-1',
        reason: 'logout_all'
      });

      expect(result).toEqual({ revoked: 2 });
      expect(SessionRevocation.findOneAndUpdate).toHaveBeenCalledTimes(2);

      const filtersUsed = SessionRevocation.findOneAndUpdate.mock.calls.map(
        call => call[0].jti
      );
      expect(filtersUsed.sort()).toEqual(['jti-A', 'jti-B']);

      // Every insert payload must carry the requested reason and the
      // user-supplied expiresAt — never the unrelated user's data.
      for (const [, update] of SessionRevocation.findOneAndUpdate.mock.calls) {
        expect(update.$setOnInsert.userId).toBe('user-1');
        expect(update.$setOnInsert.reason).toBe('logout_all');
      }

      const expiresPersisted = SessionRevocation.findOneAndUpdate.mock.calls
        .map(call => call[1].$setOnInsert.expiresAt)
        .sort((a, b) => a.getTime() - b.getTime());
      expect(expiresPersisted).toEqual([expA, expB]);
    });

    it('falls back to a single sentinel revocation when the registry has no entries for the user', async () => {
      mockAllInserts();

      // Only an unrelated entry — the registry is "empty for user-1" in the
      // sense the function cares about.
      sessionService.recordIssuedJti({
        jti: 'jti-other',
        userId: 'user-2',
        expiresAt: new Date('2099-01-01T00:00:00Z')
      });

      const before = Date.now();
      const result = await sessionService.revokeAllForUser({
        userId: 'user-1',
        reason: 'admin_disable'
      });
      const after = Date.now();

      expect(result).toEqual({ revoked: 1 });
      expect(SessionRevocation.findOneAndUpdate).toHaveBeenCalledTimes(1);

      const [filter, update] = SessionRevocation.findOneAndUpdate.mock.calls[0];
      // Sentinel jti shape: sentinel:<userId>:<timestamp>
      expect(filter.jti).toMatch(/^sentinel:user-1:\d+$/);
      expect(update.$setOnInsert).toEqual(
        expect.objectContaining({
          userId: 'user-1',
          reason: 'admin_disable'
        })
      );
      expect(update.$setOnInsert.jti).toBe(filter.jti);

      // Sentinel expiresAt should be ~"now + 7d" (default refresh-token
      // lifetime). Match the loose bounds used by the revoke() default-exp
      // test above.
      const exp = update.$setOnInsert.expiresAt;
      expect(exp).toBeInstanceOf(Date);
      const minMs = before + 6 * 24 * 60 * 60 * 1000;
      const maxMs = after + 8 * 24 * 60 * 60 * 1000;
      expect(exp.getTime()).toBeGreaterThanOrEqual(minMs);
      expect(exp.getTime()).toBeLessThanOrEqual(maxMs);
    });

    it('also inserts a sentinel when the registry is completely empty', async () => {
      mockAllInserts();

      const result = await sessionService.revokeAllForUser({
        userId: 'user-empty',
        reason: 'password_reset'
      });

      expect(result).toEqual({ revoked: 1 });
      expect(SessionRevocation.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const filter = SessionRevocation.findOneAndUpdate.mock.calls[0][0];
      expect(filter.jti).toMatch(/^sentinel:user-empty:\d+$/);
    });

    it('only revokes jtis whose registry entry matches the requested userId', async () => {
      mockAllInserts();

      sessionService.recordIssuedJti({ jti: 'jti-A', userId: 'user-1', expiresAt: new Date('2099-01-01Z') });
      sessionService.recordIssuedJti({ jti: 'jti-B', userId: 'user-2', expiresAt: new Date('2099-01-01Z') });
      sessionService.recordIssuedJti({ jti: 'jti-C', userId: 'user-1', expiresAt: new Date('2099-01-01Z') });
      sessionService.recordIssuedJti({ jti: 'jti-D', userId: 'user-3', expiresAt: new Date('2099-01-01Z') });

      const result = await sessionService.revokeAllForUser({
        userId: 'user-1',
        reason: 'mfa_reset'
      });

      expect(result).toEqual({ revoked: 2 });
      const persistedJtis = SessionRevocation.findOneAndUpdate.mock.calls
        .map(call => call[0].jti)
        .sort();
      expect(persistedJtis).toEqual(['jti-A', 'jti-C']);
    });

    it('counts each known jti exactly once even when its persistent revocation already exists', async () => {
      // First call returns "fresh insert", second returns "existing".
      // revokeAllForUser must count both (the contract is "records inserted
      // or preserved").
      SessionRevocation.findOneAndUpdate
        .mockResolvedValueOnce({ value: null, lastErrorObject: { updatedExisting: false } })
        .mockResolvedValueOnce({
          value: {
            jti: 'jti-existing',
            userId: 'user-1',
            reason: 'logout_all',
            revokedAt: new Date('2020-01-01Z'),
            expiresAt: new Date('2030-01-01Z')
          },
          lastErrorObject: { updatedExisting: true }
        });

      sessionService.recordIssuedJti({ jti: 'jti-fresh', userId: 'user-1', expiresAt: new Date('2099-01-01Z') });
      sessionService.recordIssuedJti({ jti: 'jti-existing', userId: 'user-1', expiresAt: new Date('2099-01-01Z') });

      const result = await sessionService.revokeAllForUser({
        userId: 'user-1',
        reason: 'logout_all'
      });

      expect(result).toEqual({ revoked: 2 });
    });

    it('throws when required arguments are missing', async () => {
      await expect(sessionService.revokeAllForUser({})).rejects.toThrow(/userId is required/);
      await expect(
        sessionService.revokeAllForUser({ userId: 'u' })
      ).rejects.toThrow(/reason is required/);
    });
  });

  // -------------------------------------------------------------------------
  describe('logoutIdempotent', () => {
    it('does nothing for a missing/empty refresh token (never throws)', async () => {
      await expect(sessionService.logoutIdempotent()).resolves.toBeUndefined();
      await expect(sessionService.logoutIdempotent('')).resolves.toBeUndefined();
      await expect(sessionService.logoutIdempotent(null)).resolves.toBeUndefined();
      expect(SessionRevocation.findOneAndUpdate).not.toHaveBeenCalled();
      expect(sessionService._getInvalidatedTokens().size).toBe(0);
    });

    it('absorbs malformed tokens into the in-memory set without revoking persistently', async () => {
      await expect(
        sessionService.logoutIdempotent('not-a-jwt')
      ).resolves.toBeUndefined();

      expect(sessionService._getInvalidatedTokens().has('not-a-jwt')).toBe(true);
      expect(SessionRevocation.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('absorbs expired tokens without throwing', async () => {
      const expired = jwt.sign(
        { userId: 'u', type: 'refresh', jti: 'jti-old' },
        REFRESH_SECRET,
        { expiresIn: -1 }
      );

      await expect(
        sessionService.logoutIdempotent(expired)
      ).resolves.toBeUndefined();

      expect(sessionService._getInvalidatedTokens().has(expired)).toBe(true);
      expect(SessionRevocation.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('persists a SessionRevocation with reason user_logout for a valid token', async () => {
      SessionRevocation.findOneAndUpdate.mockResolvedValue({
        value: null,
        lastErrorObject: { updatedExisting: false }
      });

      const valid = jwt.sign(
        { userId: 'user-42', type: 'refresh', jti: 'jti-live' },
        REFRESH_SECRET,
        { expiresIn: '7d' }
      );

      await sessionService.logoutIdempotent(valid);

      expect(SessionRevocation.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const update = SessionRevocation.findOneAndUpdate.mock.calls[0][1];
      expect(update.$setOnInsert).toEqual(
        expect.objectContaining({
          jti: 'jti-live',
          userId: 'user-42',
          reason: 'user_logout'
        })
      );
      // expiresAt should mirror the JWT exp claim (within a few seconds).
      const decoded = jwt.decode(valid);
      const expSeconds = decoded.exp;
      const persistedMs = update.$setOnInsert.expiresAt.getTime();
      expect(Math.abs(persistedMs - expSeconds * 1000)).toBeLessThan(2000);

      expect(sessionService._getInvalidatedTokens().has(valid)).toBe(true);
    });

    it('swallows persistence errors and still records the in-memory invalidation', async () => {
      SessionRevocation.findOneAndUpdate.mockRejectedValue(
        new Error('database is down')
      );

      const valid = jwt.sign(
        { userId: 'user-77', type: 'refresh', jti: 'jti-fail' },
        REFRESH_SECRET,
        { expiresIn: '7d' }
      );

      await expect(
        sessionService.logoutIdempotent(valid)
      ).resolves.toBeUndefined();

      expect(sessionService._getInvalidatedTokens().has(valid)).toBe(true);
    });

    it('does not attempt to revoke when the token has no jti claim', async () => {
      const noJti = jwt.sign(
        { userId: 'u', type: 'refresh' }, // intentionally no jti
        REFRESH_SECRET,
        { expiresIn: '7d' }
      );

      await sessionService.logoutIdempotent(noJti);

      expect(SessionRevocation.findOneAndUpdate).not.toHaveBeenCalled();
      expect(sessionService._getInvalidatedTokens().has(noJti)).toBe(true);
    });

    it('does not attempt to revoke for non-refresh tokens', async () => {
      const accessLike = jwt.sign(
        { userId: 'u', type: 'access', jti: 'access-jti' },
        REFRESH_SECRET,
        { expiresIn: '15m' }
      );

      await sessionService.logoutIdempotent(accessLike);

      expect(SessionRevocation.findOneAndUpdate).not.toHaveBeenCalled();
      expect(sessionService._getInvalidatedTokens().has(accessLike)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // pruneExpired / startPruneSchedule / stopPruneSchedule (task 4.3)
  // -------------------------------------------------------------------------
  describe('pruneExpired (task 4.3)', () => {
    afterEach(() => {
      // Defensive: ensure no fake timers leak across cases.
      sessionService.stopPruneSchedule();
    });

    it('calls deleteMany with { expiresAt: { $lt: <now> } } and returns the deleted count', async () => {
      SessionRevocation.deleteMany.mockResolvedValue({
        acknowledged: true,
        deletedCount: 7
      });

      const before = Date.now();
      const result = await sessionService.pruneExpired();
      const after = Date.now();

      expect(result).toEqual({ deleted: 7 });
      expect(SessionRevocation.deleteMany).toHaveBeenCalledTimes(1);

      const filter = SessionRevocation.deleteMany.mock.calls[0][0];
      expect(filter).toEqual({ expiresAt: { $lt: expect.any(Date) } });

      // The Date passed in must be "now" at the moment of the call — bound
      // it loosely between the captured before/after timestamps.
      const passedNow = filter.expiresAt.$lt.getTime();
      expect(passedNow).toBeGreaterThanOrEqual(before);
      expect(passedNow).toBeLessThanOrEqual(after);
    });

    it('returns { deleted: 0 } when deleteMany reports no removals', async () => {
      SessionRevocation.deleteMany.mockResolvedValue({
        acknowledged: true,
        deletedCount: 0
      });

      await expect(sessionService.pruneExpired()).resolves.toEqual({ deleted: 0 });
    });

    it('falls back to legacy result.n when deletedCount is absent', async () => {
      SessionRevocation.deleteMany.mockResolvedValue({ n: 3 });

      await expect(sessionService.pruneExpired()).resolves.toEqual({ deleted: 3 });
    });
  });

  describe('startPruneSchedule / stopPruneSchedule (task 4.3)', () => {
    const ORIGINAL_HOURS = appConfig.sessionRevocationPruneIntervalHours;

    beforeEach(() => {
      jest.useFakeTimers();
      // Force a deterministic, well-behaved interval for these tests.
      appConfig.sessionRevocationPruneIntervalHours = 6;
      SessionRevocation.deleteMany.mockResolvedValue({
        acknowledged: true,
        deletedCount: 0
      });
    });

    afterEach(() => {
      sessionService.stopPruneSchedule();
      jest.useRealTimers();
      appConfig.sessionRevocationPruneIntervalHours = ORIGINAL_HOURS;
    });

    it('triggers exactly one pruneExpired call after the configured interval elapses', async () => {
      sessionService.startPruneSchedule();

      // Just before the interval boundary: nothing should have fired yet.
      jest.advanceTimersByTime(6 * 60 * 60 * 1000 - 1);
      expect(SessionRevocation.deleteMany).not.toHaveBeenCalled();

      // Crossing the boundary fires the callback exactly once.
      jest.advanceTimersByTime(1);
      // The callback enqueues a microtask via Promise.resolve().then(...);
      // flush it so the pruneExpired call is observable.
      await Promise.resolve();
      await Promise.resolve();

      expect(SessionRevocation.deleteMany).toHaveBeenCalledTimes(1);
      expect(SessionRevocation.deleteMany.mock.calls[0][0]).toEqual({
        expiresAt: { $lt: expect.any(Date) }
      });
    });

    it('keeps firing on each interval boundary and stops cleanly on stopPruneSchedule', async () => {
      sessionService.startPruneSchedule();

      jest.advanceTimersByTime(6 * 60 * 60 * 1000);
      await Promise.resolve();
      await Promise.resolve();
      expect(SessionRevocation.deleteMany).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(6 * 60 * 60 * 1000);
      await Promise.resolve();
      await Promise.resolve();
      expect(SessionRevocation.deleteMany).toHaveBeenCalledTimes(2);

      sessionService.stopPruneSchedule();

      // After stop, no further callback fires regardless of how much
      // simulated time elapses.
      jest.advanceTimersByTime(24 * 60 * 60 * 1000);
      await Promise.resolve();
      await Promise.resolve();
      expect(SessionRevocation.deleteMany).toHaveBeenCalledTimes(2);
    });

    it('is idempotent: a second startPruneSchedule does not double-schedule', async () => {
      sessionService.startPruneSchedule();
      sessionService.startPruneSchedule();
      sessionService.startPruneSchedule();

      jest.advanceTimersByTime(6 * 60 * 60 * 1000);
      await Promise.resolve();
      await Promise.resolve();

      // If a second start had double-scheduled, deleteMany would be called
      // twice in a single tick.
      expect(SessionRevocation.deleteMany).toHaveBeenCalledTimes(1);
    });

    it('swallows pruneExpired errors so the timer never throws', async () => {
      SessionRevocation.deleteMany.mockRejectedValueOnce(
        new Error('mongo unavailable')
      );

      const consoleErr = jest.spyOn(console, 'error').mockImplementation(() => {});

      sessionService.startPruneSchedule();
      // Use the async timer advancer so the rejected promise's catch
      // handler is allowed to run before we assert. Plain
      // advanceTimersByTime + manual microtask flushing is not enough on
      // modern Jest fake timers because the rejection settles across
      // multiple microtask boundaries.
      await jest.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);

      expect(consoleErr).toHaveBeenCalled();

      // Subsequent ticks continue to run normally (the interval is intact).
      await jest.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
      expect(SessionRevocation.deleteMany).toHaveBeenCalledTimes(2);

      consoleErr.mockRestore();
    });

    it('does not schedule when the configured interval is non-positive', () => {
      appConfig.sessionRevocationPruneIntervalHours = 0;
      const handle = sessionService.startPruneSchedule();
      expect(handle).toBeNull();

      jest.advanceTimersByTime(24 * 60 * 60 * 1000);
      expect(SessionRevocation.deleteMany).not.toHaveBeenCalled();
    });

    it('stopPruneSchedule is a no-op when nothing is scheduled', () => {
      expect(() => sessionService.stopPruneSchedule()).not.toThrow();
      expect(() => sessionService.stopPruneSchedule()).not.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // Backward compatibility — invalidatedTokens set is shared with auth.controller
  // -------------------------------------------------------------------------
  describe('_getInvalidatedTokens (backward compatibility)', () => {
    it('returns the same Set instance the auth controller imports', () => {
      // The auth controller imports this Set and continues to mutate it
      // directly (Requirement 3.14). Verify the helper exposes the live set.
      const set = sessionService._getInvalidatedTokens();
      set.add('marker-token');
      expect(sessionService._getInvalidatedTokens().has('marker-token')).toBe(true);
    });
  });
});
