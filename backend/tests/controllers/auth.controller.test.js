/**
 * Unit tests for AuthController
 * Tests register, login, refresh, and logout endpoints.
 */

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { register, login, refresh, logout, _getInvalidatedTokens } = require('../../src/controllers/auth.controller');
const User = require('../../src/models/User');
const appConfig = require('../../src/config/app.config');

// Mock dependencies
jest.mock('../../src/models/User');
jest.mock('bcryptjs');
jest.mock('jsonwebtoken');
jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));

describe('AuthController', () => {
  let req, res;

  beforeEach(() => {
    req = { body: {} };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    jest.clearAllMocks();
    // Clear invalidated tokens between tests
    _getInvalidatedTokens().clear();
  });

  describe('register', () => {
    it('should return 400 if required fields are missing', async () => {
      req.body = { email: 'test@example.com' };

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 400 for invalid email format', async () => {
      req.body = {
        email: 'invalid-email',
        password: 'password123',
        firstName: 'John',
        lastName: 'Doe'
      };

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 400 if password is too short', async () => {
      req.body = {
        email: 'test@example.com',
        password: 'short',
        firstName: 'John',
        lastName: 'Doe'
      };

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Password must be at least 8 characters long' })
      );
    });

    it('should return 409 if user already exists', async () => {
      req.body = {
        email: 'existing@example.com',
        password: 'password123',
        firstName: 'John',
        lastName: 'Doe'
      };
      User.findOne.mockResolvedValue({ email: 'existing@example.com' });

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'DUPLICATE_USER' })
      );
    });

    it('should create user and return 201 with userId on success', async () => {
      req.body = {
        email: 'new@example.com',
        password: 'password123',
        firstName: 'John',
        lastName: 'Doe'
      };
      User.findOne.mockResolvedValue(null);
      bcrypt.hash.mockResolvedValue('$2a$12$hashedpassword');

      const mockUser = { _id: 'user123', save: jest.fn().mockResolvedValue(true) };
      User.mockImplementation(() => mockUser);

      await register(req, res);

      expect(bcrypt.hash).toHaveBeenCalledWith('password123', 12);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user123' })
      );
    });

    it('should default role to investigator if not specified', async () => {
      req.body = {
        email: 'new@example.com',
        password: 'password123',
        firstName: 'John',
        lastName: 'Doe'
      };
      User.findOne.mockResolvedValue(null);
      bcrypt.hash.mockResolvedValue('$2a$12$hashedpassword');

      let constructedWith;
      User.mockImplementation((data) => {
        constructedWith = data;
        return { _id: 'user123', save: jest.fn().mockResolvedValue(true) };
      });

      await register(req, res);

      expect(constructedWith.role).toBe('investigator');
    });

    it('should accept valid role if specified', async () => {
      req.body = {
        email: 'new@example.com',
        password: 'password123',
        firstName: 'John',
        lastName: 'Doe',
        role: 'admin'
      };
      User.findOne.mockResolvedValue(null);
      bcrypt.hash.mockResolvedValue('$2a$12$hashedpassword');

      let constructedWith;
      User.mockImplementation((data) => {
        constructedWith = data;
        return { _id: 'user123', save: jest.fn().mockResolvedValue(true) };
      });

      await register(req, res);

      expect(constructedWith.role).toBe('admin');
    });

    it('should return 500 on internal error', async () => {
      req.body = {
        email: 'new@example.com',
        password: 'password123',
        firstName: 'John',
        lastName: 'Doe'
      };
      User.findOne.mockRejectedValue(new Error('DB error'));

      await register(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'INTERNAL_ERROR' })
      );
    });
  });

  describe('login', () => {
    it('should return 400 if email or password is missing', async () => {
      req.body = { email: 'test@example.com' };

      await login(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 401 if user not found', async () => {
      req.body = { email: 'nonexistent@example.com', password: 'password123' };
      User.findOne.mockResolvedValue(null);

      await login(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'INVALID_CREDENTIALS' })
      );
    });

    it('should return 423 if account is locked and lock period has not expired', async () => {
      req.body = { email: 'locked@example.com', password: 'password123' };
      const futureDate = new Date(Date.now() + 30 * 60 * 1000);
      User.findOne.mockResolvedValue({
        email: 'locked@example.com',
        isLocked: true,
        lockedUntil: futureDate,
        save: jest.fn()
      });

      await login(req, res);

      expect(res.status).toHaveBeenCalledWith(423);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'ACCOUNT_LOCKED' })
      );
    });

    it('should auto-unlock account if lock period has expired', async () => {
      req.body = { email: 'locked@example.com', password: 'password123' };
      const pastDate = new Date(Date.now() - 1000);
      const mockUser = {
        _id: 'user123',
        email: 'locked@example.com',
        passwordHash: '$2a$12$hash',
        role: 'investigator',
        firstName: 'John',
        lastName: 'Doe',
        isLocked: true,
        lockedUntil: pastDate,
        failedAttempts: 5,
        save: jest.fn().mockResolvedValue(true)
      };
      User.findOne.mockResolvedValue(mockUser);
      bcrypt.compare.mockResolvedValue(true);
      jwt.sign.mockReturnValueOnce('access-token').mockReturnValueOnce('refresh-token');

      await login(req, res);

      expect(mockUser.isLocked).toBe(false);
      expect(mockUser.failedAttempts).toBe(0);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('should return 401 and increment failedAttempts on wrong password', async () => {
      req.body = { email: 'test@example.com', password: 'wrongpassword' };
      const mockUser = {
        email: 'test@example.com',
        passwordHash: '$2a$12$hash',
        isLocked: false,
        failedAttempts: 0,
        save: jest.fn().mockResolvedValue(true)
      };
      User.findOne.mockResolvedValue(mockUser);
      bcrypt.compare.mockResolvedValue(false);

      await login(req, res);

      expect(mockUser.failedAttempts).toBe(1);
      expect(mockUser.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it('should lock account after 5 failed attempts', async () => {
      req.body = { email: 'test@example.com', password: 'wrongpassword' };
      const mockUser = {
        email: 'test@example.com',
        passwordHash: '$2a$12$hash',
        isLocked: false,
        failedAttempts: 4,
        save: jest.fn().mockResolvedValue(true)
      };
      User.findOne.mockResolvedValue(mockUser);
      bcrypt.compare.mockResolvedValue(false);

      await login(req, res);

      expect(mockUser.failedAttempts).toBe(5);
      expect(mockUser.isLocked).toBe(true);
      expect(mockUser.lockedUntil).toBeInstanceOf(Date);
    });

    it('should return 200 with tokens on successful login', async () => {
      req.body = { email: 'test@example.com', password: 'password123' };
      const mockUser = {
        _id: 'user123',
        email: 'test@example.com',
        passwordHash: '$2a$12$hash',
        role: 'investigator',
        firstName: 'John',
        lastName: 'Doe',
        isLocked: false,
        failedAttempts: 2,
        lockedUntil: null,
        save: jest.fn().mockResolvedValue(true)
      };
      User.findOne.mockResolvedValue(mockUser);
      bcrypt.compare.mockResolvedValue(true);
      jwt.sign.mockReturnValueOnce('access-token-123').mockReturnValueOnce('refresh-token-456');

      await login(req, res);

      expect(mockUser.failedAttempts).toBe(0);
      expect(mockUser.lastLogin).toBeInstanceOf(Date);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          accessToken: 'access-token-123',
          refreshToken: 'refresh-token-456'
        })
      );
    });

    it('should issue access token with correct payload and expiry', async () => {
      req.body = { email: 'test@example.com', password: 'password123' };
      const mockUser = {
        _id: 'user123',
        email: 'test@example.com',
        passwordHash: '$2a$12$hash',
        role: 'admin',
        firstName: 'Jane',
        lastName: 'Smith',
        isLocked: false,
        failedAttempts: 0,
        lockedUntil: null,
        save: jest.fn().mockResolvedValue(true)
      };
      User.findOne.mockResolvedValue(mockUser);
      bcrypt.compare.mockResolvedValue(true);
      jwt.sign.mockReturnValue('token');

      await login(req, res);

      expect(jwt.sign).toHaveBeenCalledWith(
        { userId: 'user123', email: 'test@example.com', role: 'admin' },
        appConfig.jwtSecret,
        { expiresIn: appConfig.jwtExpiresIn }
      );
    });
  });

  describe('refresh', () => {
    it('should return 400 if refreshToken is missing', async () => {
      req.body = {};

      await refresh(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 401 if token has been invalidated', async () => {
      req.body = { refreshToken: 'invalidated-token' };
      _getInvalidatedTokens().add('invalidated-token');

      await refresh(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'TOKEN_INVALIDATED' })
      );
    });

    it('should return 401 if token is expired', async () => {
      req.body = { refreshToken: 'expired-token' };
      jwt.verify.mockImplementation(() => {
        const err = new Error('jwt expired');
        err.name = 'TokenExpiredError';
        throw err;
      });

      await refresh(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'TOKEN_EXPIRED' })
      );
    });

    it('should return 401 if token is invalid', async () => {
      req.body = { refreshToken: 'bad-token' };
      jwt.verify.mockImplementation(() => {
        throw new Error('invalid signature');
      });

      await refresh(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'INVALID_TOKEN' })
      );
    });

    it('should return 401 if token type is not refresh', async () => {
      req.body = { refreshToken: 'access-token-used-as-refresh' };
      jwt.verify.mockReturnValue({ userId: 'user123', type: 'access' });

      await refresh(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'INVALID_TOKEN' })
      );
    });

    it('should return 401 if user not found', async () => {
      req.body = { refreshToken: 'valid-token' };
      jwt.verify.mockReturnValue({ userId: 'user123', type: 'refresh' });
      User.findById.mockResolvedValue(null);

      await refresh(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'USER_NOT_FOUND' })
      );
    });

    it('should return 200 with new access token on success', async () => {
      req.body = { refreshToken: 'valid-refresh-token' };
      jwt.verify.mockReturnValue({ userId: 'user123', type: 'refresh' });
      User.findById.mockResolvedValue({
        _id: 'user123',
        email: 'test@example.com',
        role: 'investigator',
        isLocked: false
      });
      jwt.sign.mockReturnValue('new-access-token');

      await refresh(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ accessToken: 'new-access-token' });
    });

    it('should return 423 if user account is locked', async () => {
      req.body = { refreshToken: 'valid-refresh-token' };
      jwt.verify.mockReturnValue({ userId: 'user123', type: 'refresh' });
      User.findById.mockResolvedValue({
        _id: 'user123',
        email: 'test@example.com',
        role: 'investigator',
        isLocked: true,
        lockedUntil: new Date(Date.now() + 30 * 60 * 1000)
      });

      await refresh(req, res);

      expect(res.status).toHaveBeenCalledWith(423);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'ACCOUNT_LOCKED' })
      );
    });
  });

  describe('logout', () => {
    it('should return 200 and invalidate the refresh token', async () => {
      req.body = { refreshToken: 'token-to-invalidate' };

      await logout(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: true })
      );
      expect(_getInvalidatedTokens().has('token-to-invalidate')).toBe(true);
    });

    it('should return 200 even without a refresh token', async () => {
      req.body = {};

      await logout(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: true })
      );
    });
  });
});
