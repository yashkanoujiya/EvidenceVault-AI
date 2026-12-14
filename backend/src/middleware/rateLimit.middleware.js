/**
 * Rate Limit Middleware
 *
 * Provides per-IP, in-memory sliding-window rate limiting for the password
 * recovery endpoints. No external dependencies are used; storage is a Map
 * keyed by client IP whose value is an array of recent request timestamps.
 *
 * Exposed limiters (per Requirement 1.10):
 *   - forgotPasswordRateLimit: 5 requests per 15 minutes per source IP
 *   - resetPasswordRateLimit:  10 requests per 15 minutes per source IP
 *
 * On limit exceeded the middleware responds with HTTP 429 and the body shape:
 *   {
 *     error:   string,
 *     code:    'RATE_LIMITED',
 *     details: { retryAfterSeconds: number },
 *     timestamp: string (ISO-8601)
 *   }
 * It also sets the standard `Retry-After` header (in seconds).
 *
 * Test affordances:
 *   - `_resetCounters()` clears all in-memory state.
 *   - `createRateLimiter()` accepts an optional `{ now }` clock injector.
 *
 * Requirements: 1.10
 */

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

// Map<bucketName, Map<ip, number[]>>
const buckets = new Map();

/**
 * Resolve the source IP for the request. Express populates `req.ip` when the
 * `trust proxy` setting is configured; otherwise we fall back to the socket
 * remote address. A final `'unknown'` sentinel keeps the limiter total for
 * malformed requests rather than crashing.
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
function resolveClientIp(req) {
  if (req && typeof req.ip === 'string' && req.ip.length > 0) {
    return req.ip;
  }
  if (req && req.socket && typeof req.socket.remoteAddress === 'string') {
    return req.socket.remoteAddress;
  }
  if (req && req.connection && typeof req.connection.remoteAddress === 'string') {
    return req.connection.remoteAddress;
  }
  return 'unknown';
}

/**
 * Build a rate-limit middleware with the provided window/limit settings.
 *
 * @param {Object} options
 * @param {string} options.bucketName     - Logical bucket name (isolates counters per limiter).
 * @param {number} options.limit          - Maximum requests allowed within the window.
 * @param {number} options.windowMs       - Sliding window length in milliseconds.
 * @param {string} [options.errorMessage] - Human-readable error string returned in the body.
 * @param {() => number} [options.now]    - Clock injector for tests; defaults to Date.now.
 * @returns {import('express').RequestHandler}
 */
function createRateLimiter(options) {
  const {
    bucketName,
    limit,
    windowMs,
    errorMessage = 'Too many requests. Please try again later.',
    now = Date.now
  } = options;

  if (typeof bucketName !== 'string' || bucketName.length === 0) {
    throw new Error('createRateLimiter: bucketName is required');
  }
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error('createRateLimiter: limit must be a positive number');
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new Error('createRateLimiter: windowMs must be a positive number');
  }

  if (!buckets.has(bucketName)) {
    buckets.set(bucketName, new Map());
  }

  return function rateLimitMiddleware(req, res, next) {
    const bucket = buckets.get(bucketName) || new Map();
    if (!buckets.has(bucketName)) {
      buckets.set(bucketName, bucket);
    }

    const ip = resolveClientIp(req);
    const currentTime = now();
    const windowStart = currentTime - windowMs;

    // Drop timestamps that have aged out of the sliding window.
    const previous = bucket.get(ip) || [];
    const recent = [];
    for (let i = 0; i < previous.length; i += 1) {
      if (previous[i] > windowStart) {
        recent.push(previous[i]);
      }
    }

    if (recent.length >= limit) {
      // Oldest timestamp is the one whose expiry unblocks the next request.
      const oldest = recent[0];
      const retryAfterMs = Math.max(0, oldest + windowMs - currentTime);
      const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));

      res.set('Retry-After', String(retryAfterSeconds));

      // Persist the pruned list so subsequent checks remain consistent without
      // counting this rejected request against the bucket.
      bucket.set(ip, recent);

      return res.status(429).json({
        error: errorMessage,
        code: 'RATE_LIMITED',
        details: { retryAfterSeconds },
        timestamp: new Date(currentTime).toISOString()
      });
    }

    recent.push(currentTime);
    bucket.set(ip, recent);
    return next();
  };
}

/**
 * Forgot-password limiter: 5 requests per 15-minute rolling window per IP.
 * Requirements: 1.10
 */
const forgotPasswordRateLimit = createRateLimiter({
  bucketName: 'forgot-password',
  limit: 5,
  windowMs: FIFTEEN_MINUTES_MS,
  errorMessage:
    'Too many password recovery requests from this IP. Please try again later.'
});

/**
 * Reset-password limiter: 10 requests per 15-minute rolling window per IP.
 * Requirements: 1.10
 */
const resetPasswordRateLimit = createRateLimiter({
  bucketName: 'reset-password',
  limit: 10,
  windowMs: FIFTEEN_MINUTES_MS,
  errorMessage:
    'Too many password reset attempts from this IP. Please try again later.'
});

/**
 * Search limiter: 60 requests per 15-minute rolling window per IP.
 * Anti-scrape protection for GET /api/search.
 */
const searchRateLimit = createRateLimiter({
  bucketName: 'search',
  limit: 60,
  windowMs: FIFTEEN_MINUTES_MS,
  errorMessage:
    'Too many search requests from this IP. Please try again later.'
});

/**
 * Reset all in-memory rate-limit counters across every bucket. Intended for
 * test isolation; not exported as part of the production surface but
 * available via the module's exports for unit tests to import.
 */
function _resetCounters() {
  buckets.clear();
}

module.exports = {
  forgotPasswordRateLimit,
  resetPasswordRateLimit,
  searchRateLimit,
  createRateLimiter,
  _resetCounters,
  // Exposed constants help integration tests assert window/limit semantics
  // without re-deriving the magic numbers.
  FORGOT_PASSWORD_LIMIT: 5,
  RESET_PASSWORD_LIMIT: 10,
  SEARCH_LIMIT: 60,
  WINDOW_MS: FIFTEEN_MINUTES_MS
};
