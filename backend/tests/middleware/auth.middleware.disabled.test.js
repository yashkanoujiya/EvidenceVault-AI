/**
 * Unit tests for the `isDisabled` lockout enforcement in the JWT
 * authentication middleware (Requirements 4.7 and 4.8 of the
 * auth-onboarding-completion spec).
 *
 * These tests focus exclusively on the disabled-user code path:
 *   - Disabled user      -> 401 ACCOUNT_DISABLED, next() not invoked
 *   - Non-disabled user  -> next() invoked, req.user populated
 *   - Cache hit          -> only one DB lookup within DISABLED_CHECK_TTL_MS
 *   - Cache miss         -> second DB lookup after TTL has elapsed
 *   - DB lookup failure  -> 500 AUTH_LOOKUP_FAILED (fail-closed)
 *
 * The `User` model and `jsonwebtoken` are mocked so the suite runs without
 * a Mongo connection or real signing key. Time is controlled via a stubbed
 * Date.now to exercise the TTL boundary deterministically.
 */

// Mock jsonwebtoken so we never need a real key and can shape the decoded
// payload directly. We still load the real module reference below so that
// individual tests can program return values per call.
jest.mock('jsonwebtoken', () => ({
  verify: jest.fn()
}));

// Mock the User model. Each test programs `findById(...).select(...)` to
// resolve to a specific shape (or reject) so the middleware's
// `loadIsDisabled` helper exercises the desired branch.
jest.mock('../../src/models/User', () => ({
  findById: jest.fn()
}));

const jwt = require('jsonwebtoken');
const User = require('../../src/models/User');
const authMiddleware = require('../../src/middleware/auth.middleware');

const TEST_USER_ID = '507f1f77bcf86cd799439011';

function buildReq(token = 'stub-token') {
  return {
    headers: { authorization: `Bearer ${token}` }
  };
}

function buildRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

/**
 * Program User.findById so that exactly the next `count` invocations resolve
 * to a user document with the supplied isDisabled value, then any extra
 * calls fall through to a default value (or throw if `defaultBehaviour` is
 * 'throw'). Returns the underlying mock for assertions on call count.
 */
function programFindById({ isDisabled }) {
  User.findById.mockReturnValue({
    select: jest.fn().mockResolvedValue({ isDisabled })
  });
  return User.findById;
}

function programFindByIdRejection(error) {
  User.findById.mockReturnValue({
    select: jest.fn().mockRejectedValue(error)
  });
  return User.findById;
}

beforeEach(() => {
  jest.clearAllMocks();
  authMiddleware._clearDisabledCache();

  // Default decoded payload represents a freshly-issued, signature-valid
  // access token whose iat is "now" so the inactivity branch never trips.
  jwt.verify.mockReturnValue({
    userId: TEST_USER_ID,
    role: 'investigator',
    email: 'disabled-suite@example.com',
    iat: Math.floor(Date.now() / 1000)
  });
});

describe('auth.middleware - isDisabled lockout', () => {
  describe('Requirement 4.7 - disabled users are rejected', () => {
    it('returns 401 ACCOUNT_DISABLED and does not invoke next() for a disabled user', async () => {
      programFindById({ isDisabled: true });

      const req = buildReq();
      const res = buildRes();
      const next = jest.fn();

      await authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        code: 'ACCOUNT_DISABLED'
      }));
      // The response includes a human-readable error and a timestamp;
      // asserting on the code is the contract that frontend code relies on.
      const payload = res.json.mock.calls[0][0];
      expect(payload.error).toEqual(expect.any(String));
      expect(payload.timestamp).toEqual(expect.any(String));

      expect(next).not.toHaveBeenCalled();
      expect(req.user).toBeUndefined();
    });
  });

  describe('Requirement 4.8 - non-disabled users pass through', () => {
    it('calls next() and populates req.user when isDisabled is false', async () => {
      programFindById({ isDisabled: false });

      const req = buildReq();
      const res = buildRes();
      const next = jest.fn();

      await authMiddleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
      expect(req.user).toEqual({
        userId: TEST_USER_ID,
        role: 'investigator',
        email: 'disabled-suite@example.com'
      });
    });
  });

  describe('TTL cache - hit within the window', () => {
    it('serves repeated authenticated requests from cache without re-querying the DB', async () => {
      const findById = programFindById({ isDisabled: false });

      // First call: cache miss, one DB lookup expected.
      await authMiddleware(buildReq(), buildRes(), jest.fn());
      expect(findById).toHaveBeenCalledTimes(1);

      // Second and third calls inside the TTL window: should be cache hits.
      await authMiddleware(buildReq(), buildRes(), jest.fn());
      await authMiddleware(buildReq(), buildRes(), jest.fn());

      expect(findById).toHaveBeenCalledTimes(1);
      expect(findById).toHaveBeenCalledWith(TEST_USER_ID);
    });
  });

  describe('TTL cache - miss after expiry', () => {
    it('re-queries the DB after DISABLED_CHECK_TTL_MS has elapsed', async () => {
      const findById = programFindById({ isDisabled: false });

      const realDateNow = Date.now.bind(Date);
      const baseTime = realDateNow();
      const dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseTime);

      try {
        // Initial request seeds the cache at t=baseTime.
        await authMiddleware(buildReq(), buildRes(), jest.fn());
        expect(findById).toHaveBeenCalledTimes(1);

        // Advance to just before the TTL boundary - still a cache hit.
        dateNowSpy.mockReturnValue(
          baseTime + authMiddleware.DISABLED_CHECK_TTL_MS - 1
        );
        await authMiddleware(buildReq(), buildRes(), jest.fn());
        expect(findById).toHaveBeenCalledTimes(1);

        // Advance past the TTL boundary - cache entry must be considered
        // stale and the middleware must re-query the database.
        dateNowSpy.mockReturnValue(
          baseTime + authMiddleware.DISABLED_CHECK_TTL_MS + 1
        );
        await authMiddleware(buildReq(), buildRes(), jest.fn());
        expect(findById).toHaveBeenCalledTimes(2);
      } finally {
        dateNowSpy.mockRestore();
      }
    });
  });

  describe('DB error - fail closed', () => {
    it('returns 500 AUTH_LOOKUP_FAILED and does not invoke next() when the lookup throws', async () => {
      programFindByIdRejection(new Error('mongo unreachable'));

      const req = buildReq();
      const res = buildRes();
      const next = jest.fn();

      await authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        code: 'AUTH_LOOKUP_FAILED'
      }));
      const payload = res.json.mock.calls[0][0];
      expect(payload.error).toEqual(expect.any(String));

      expect(next).not.toHaveBeenCalled();
      expect(req.user).toBeUndefined();
    });

    it('does not poison the cache: a subsequent successful lookup is served fresh', async () => {
      // First call rejects.
      programFindByIdRejection(new Error('transient db error'));
      await authMiddleware(buildReq(), buildRes(), jest.fn());

      // Reprogram to a healthy non-disabled user on the next call. The
      // middleware should re-query the DB rather than serve a cached error.
      const findById = programFindById({ isDisabled: false });

      const req = buildReq();
      const res = buildRes();
      const next = jest.fn();

      await authMiddleware(req, res, next);

      expect(findById).toHaveBeenCalledWith(TEST_USER_ID);
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    });
  });
});
