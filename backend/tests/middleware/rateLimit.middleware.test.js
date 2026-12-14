/**
 * Unit tests for Rate Limit Middleware
 *
 * Validates the per-IP sliding-window limiter used for the password recovery
 * endpoints (Requirement 1.10).
 */

const {
  forgotPasswordRateLimit,
  resetPasswordRateLimit,
  createRateLimiter,
  _resetCounters,
  FORGOT_PASSWORD_LIMIT,
  RESET_PASSWORD_LIMIT,
  WINDOW_MS
} = require('../../src/middleware/rateLimit.middleware');

function buildReq(ip = '203.0.113.10') {
  return { ip, socket: { remoteAddress: ip } };
}

function buildRes() {
  const headers = {};
  return {
    headers,
    statusCode: null,
    body: null,
    set: jest.fn((key, value) => {
      headers[key] = value;
    }),
    status: jest.fn(function status(code) {
      this.statusCode = code;
      return this;
    }),
    json: jest.fn(function json(payload) {
      this.body = payload;
      return this;
    })
  };
}

beforeEach(() => {
  _resetCounters();
});

describe('rateLimit.middleware - forgotPasswordRateLimit', () => {
  it('allows up to 5 requests per IP within the 15-minute window', () => {
    for (let i = 0; i < FORGOT_PASSWORD_LIMIT; i += 1) {
      const req = buildReq('198.51.100.1');
      const res = buildRes();
      const next = jest.fn();
      forgotPasswordRateLimit(req, res, next);
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
    }
  });

  it('rejects the 6th request from the same IP with 429 RATE_LIMITED', () => {
    const ip = '198.51.100.2';
    for (let i = 0; i < FORGOT_PASSWORD_LIMIT; i += 1) {
      forgotPasswordRateLimit(buildReq(ip), buildRes(), jest.fn());
    }

    const res = buildRes();
    const next = jest.fn();
    forgotPasswordRateLimit(buildReq(ip), res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.body).toMatchObject({
      code: 'RATE_LIMITED',
      details: expect.objectContaining({
        retryAfterSeconds: expect.any(Number)
      }),
      timestamp: expect.any(String)
    });
    expect(res.body.error).toEqual(expect.any(String));
    expect(res.body.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(res.set).toHaveBeenCalledWith(
      'Retry-After',
      String(res.body.details.retryAfterSeconds)
    );
  });

  it('isolates counters per IP', () => {
    for (let i = 0; i < FORGOT_PASSWORD_LIMIT; i += 1) {
      forgotPasswordRateLimit(buildReq('198.51.100.3'), buildRes(), jest.fn());
    }

    // A different IP should still be allowed.
    const otherRes = buildRes();
    const otherNext = jest.fn();
    forgotPasswordRateLimit(buildReq('198.51.100.4'), otherRes, otherNext);

    expect(otherNext).toHaveBeenCalledTimes(1);
    expect(otherRes.status).not.toHaveBeenCalled();
  });
});

describe('rateLimit.middleware - resetPasswordRateLimit', () => {
  it('allows up to 10 requests per IP within the 15-minute window', () => {
    for (let i = 0; i < RESET_PASSWORD_LIMIT; i += 1) {
      const next = jest.fn();
      resetPasswordRateLimit(buildReq('203.0.113.20'), buildRes(), next);
      expect(next).toHaveBeenCalledTimes(1);
    }
  });

  it('rejects the 11th request from the same IP with 429 RATE_LIMITED', () => {
    const ip = '203.0.113.21';
    for (let i = 0; i < RESET_PASSWORD_LIMIT; i += 1) {
      resetPasswordRateLimit(buildReq(ip), buildRes(), jest.fn());
    }

    const res = buildRes();
    const next = jest.fn();
    resetPasswordRateLimit(buildReq(ip), res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
    expect(res.body.code).toBe('RATE_LIMITED');
    expect(res.body.details.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe('rateLimit.middleware - sliding window expiry', () => {
  it('admits a new request once the oldest timestamp ages out of the window', () => {
    let currentNow = 1_000_000;
    const limiter = createRateLimiter({
      bucketName: 'sliding-window-test',
      limit: 2,
      windowMs: 1000,
      now: () => currentNow
    });
    const ip = '192.0.2.50';

    limiter(buildReq(ip), buildRes(), jest.fn());
    currentNow += 100;
    limiter(buildReq(ip), buildRes(), jest.fn());

    // Third request inside the window is rejected.
    currentNow += 100;
    const blockedRes = buildRes();
    const blockedNext = jest.fn();
    limiter(buildReq(ip), blockedRes, blockedNext);
    expect(blockedRes.statusCode).toBe(429);
    expect(blockedNext).not.toHaveBeenCalled();

    // Advance past the window so the first two timestamps drop out.
    currentNow += 1500;
    const unblockedRes = buildRes();
    const unblockedNext = jest.fn();
    limiter(buildReq(ip), unblockedRes, unblockedNext);
    expect(unblockedNext).toHaveBeenCalledTimes(1);
    expect(unblockedRes.status).not.toHaveBeenCalled();
  });

  it('reports retryAfterSeconds bounded by the configured window', () => {
    const fixedNow = 5_000_000;
    const limiter = createRateLimiter({
      bucketName: 'retry-after-test',
      limit: 1,
      windowMs: WINDOW_MS,
      now: () => fixedNow
    });
    const ip = '192.0.2.99';

    limiter(buildReq(ip), buildRes(), jest.fn());
    const res = buildRes();
    limiter(buildReq(ip), res, jest.fn());

    expect(res.statusCode).toBe(429);
    expect(res.body.details.retryAfterSeconds).toBeLessThanOrEqual(
      WINDOW_MS / 1000
    );
    expect(res.body.details.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe('rateLimit.middleware - configuration guards', () => {
  it('rejects construction without a bucketName', () => {
    expect(() =>
      createRateLimiter({ limit: 5, windowMs: 1000 })
    ).toThrow(/bucketName/);
  });

  it('rejects non-positive limits', () => {
    expect(() =>
      createRateLimiter({ bucketName: 'x', limit: 0, windowMs: 1000 })
    ).toThrow(/limit/);
  });

  it('rejects non-positive windows', () => {
    expect(() =>
      createRateLimiter({ bucketName: 'y', limit: 5, windowMs: 0 })
    ).toThrow(/windowMs/);
  });
});
