/**
 * Unit tests for JWT Authentication Middleware
 * Tests token verification, expired tokens, invalid tokens,
 * session inactivity timeout, and user identity extraction.
 */

const jwt = require('jsonwebtoken');

// Mock the User model so the middleware's isDisabled lookup is deterministic
// without needing a live MongoDB connection. Default behaviour is "user is
// not disabled"; individual tests can override via mockResolvedValueOnce.
jest.mock('../../src/models/User', () => ({
  findById: jest.fn().mockReturnValue({
    select: jest.fn().mockResolvedValue({ isDisabled: false })
  })
}));

const User = require('../../src/models/User');
const authMiddleware = require('../../src/middleware/auth.middleware');
const appConfig = require('../../src/config/app.config');

describe('Auth Middleware', () => {
  let req;
  let res;
  let next;

  const testSecret = appConfig.jwtSecret;
  const testUser = {
    userId: '507f1f77bcf86cd799439011',
    role: 'investigator',
    email: 'test@example.com'
  };

  beforeEach(() => {
    authMiddleware._clearDisabledCache();
    User.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({ isDisabled: false })
    });
    req = {
      headers: {}
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    next = jest.fn();
  });

  describe('Missing or malformed Authorization header', () => {
    it('should return 401 when no Authorization header is present', () => {
      authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'No token provided',
        code: 'AUTH_NO_TOKEN'
      });
      expect(next).not.toHaveBeenCalled();
    });

    it('should return 401 when Authorization header has no Bearer prefix', () => {
      req.headers.authorization = 'Basic sometoken';

      authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid token format',
        code: 'AUTH_INVALID_FORMAT'
      });
      expect(next).not.toHaveBeenCalled();
    });

    it('should return 401 when Authorization header has only Bearer without token', () => {
      req.headers.authorization = 'Bearer';

      authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid token format',
        code: 'AUTH_INVALID_FORMAT'
      });
      expect(next).not.toHaveBeenCalled();
    });

    it('should return 401 when Authorization header has extra parts', () => {
      req.headers.authorization = 'Bearer token extra';

      authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid token format',
        code: 'AUTH_INVALID_FORMAT'
      });
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe('Invalid tokens', () => {
    it('should return 401 with "Invalid token" for a malformed token', () => {
      req.headers.authorization = 'Bearer not.a.valid.jwt';

      authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid token',
        code: 'AUTH_INVALID_TOKEN'
      });
      expect(next).not.toHaveBeenCalled();
    });

    it('should return 401 with "Invalid token" for a token signed with wrong secret', () => {
      const token = jwt.sign(testUser, 'wrong-secret', { expiresIn: '15m' });
      req.headers.authorization = `Bearer ${token}`;

      authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid token',
        code: 'AUTH_INVALID_TOKEN'
      });
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe('Expired tokens', () => {
    it('should return 401 with "Token expired" for an expired token', () => {
      const token = jwt.sign(testUser, testSecret, { expiresIn: -1 });
      req.headers.authorization = `Bearer ${token}`;

      authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Token expired',
        code: 'AUTH_TOKEN_EXPIRED'
      });
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe('Session inactivity timeout', () => {
    it('should return 401 when session has been inactive for more than 15 minutes', () => {
      // Create a token issued 16 minutes ago
      const sixteenMinutesAgo = Math.floor(Date.now() / 1000) - (16 * 60);
      const token = jwt.sign(
        { ...testUser, iat: sixteenMinutesAgo },
        testSecret,
        { expiresIn: '1h' } // Token not expired, but session inactive
      );
      req.headers.authorization = `Bearer ${token}`;

      authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Session expired due to inactivity',
        code: 'AUTH_SESSION_INACTIVE'
      });
      expect(next).not.toHaveBeenCalled();
    });

    it('should pass when session is within 15-minute inactivity window', async () => {
      // Create a token issued 10 minutes ago
      const tenMinutesAgo = Math.floor(Date.now() / 1000) - (10 * 60);
      const token = jwt.sign(
        { ...testUser, iat: tenMinutesAgo },
        testSecret,
        { expiresIn: '1h' }
      );
      req.headers.authorization = `Bearer ${token}`;

      await authMiddleware(req, res, next);

      expect(next).toHaveBeenCalled();
      expect(res.status).not.toHaveBeenCalled();
    });

    it('should pass when token was just issued', async () => {
      const token = jwt.sign(testUser, testSecret, { expiresIn: '15m' });
      req.headers.authorization = `Bearer ${token}`;

      await authMiddleware(req, res, next);

      expect(next).toHaveBeenCalled();
      expect(res.status).not.toHaveBeenCalled();
    });
  });

  describe('Successful authentication', () => {
    it('should call next() and attach user info to req.user', async () => {
      const token = jwt.sign(testUser, testSecret, { expiresIn: '15m' });
      req.headers.authorization = `Bearer ${token}`;

      await authMiddleware(req, res, next);

      expect(next).toHaveBeenCalled();
      expect(req.user).toBeDefined();
      expect(req.user.userId).toBe(testUser.userId);
      expect(req.user.role).toBe(testUser.role);
      expect(req.user.email).toBe(testUser.email);
    });

    it('should extract only userId, role, and email from token payload', async () => {
      const payload = {
        ...testUser,
        extraField: 'should-not-be-included',
        anotherField: 123
      };
      const token = jwt.sign(payload, testSecret, { expiresIn: '15m' });
      req.headers.authorization = `Bearer ${token}`;

      await authMiddleware(req, res, next);

      expect(next).toHaveBeenCalled();
      expect(req.user).toEqual({
        userId: testUser.userId,
        role: testUser.role,
        email: testUser.email
      });
      expect(req.user.extraField).toBeUndefined();
      expect(req.user.anotherField).toBeUndefined();
    });

    it('should work with all valid roles', async () => {
      const roles = ['investigator', 'reviewer', 'admin'];

      for (const role of roles) {
        const user = { ...testUser, role };
        const token = jwt.sign(user, testSecret, { expiresIn: '15m' });
        req.headers.authorization = `Bearer ${token}`;
        next.mockClear();
        authMiddleware._clearDisabledCache();

        await authMiddleware(req, res, next);

        expect(next).toHaveBeenCalled();
        expect(req.user.role).toBe(role);
      }
    });
  });

  describe('Edge cases', () => {
    it('should pass when token is just under 15-minute inactivity boundary', async () => {
      // Token issued 14 minutes and 55 seconds ago (just under the boundary)
      const justUnderFifteenMinutes = Math.floor(Date.now() / 1000) - (14 * 60 + 55);
      const token = jwt.sign(
        { ...testUser, iat: justUnderFifteenMinutes },
        testSecret,
        { expiresIn: '1h' }
      );
      req.headers.authorization = `Bearer ${token}`;

      await authMiddleware(req, res, next);

      expect(next).toHaveBeenCalled();
    });

    it('should reject when token is over 15-minute inactivity boundary', () => {
      // Token issued 15 minutes and 5 seconds ago (just over the boundary)
      const justOverFifteenMinutes = Math.floor(Date.now() / 1000) - (15 * 60 + 5);
      const token = jwt.sign(
        { ...testUser, iat: justOverFifteenMinutes },
        testSecret,
        { expiresIn: '1h' }
      );
      req.headers.authorization = `Bearer ${token}`;

      authMiddleware(req, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Session expired due to inactivity',
        code: 'AUTH_SESSION_INACTIVE'
      });
      expect(next).not.toHaveBeenCalled();
    });

    it('should handle empty string token', () => {
      req.headers.authorization = 'Bearer ';

      authMiddleware(req, res, next);

      // "Bearer " splits into ["Bearer", ""] which is 2 parts but empty token
      expect(res.status).toHaveBeenCalledWith(401);
      expect(next).not.toHaveBeenCalled();
    });
  });
});
