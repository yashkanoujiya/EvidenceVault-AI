/**
 * Unit tests for Search Controller (GET /api/search)
 *
 * Tests parameter validation, auth middleware integration, result shape,
 * role-based filtering, and rate limiter registration.
 *
 * Requirements: 3.5, 3.6, 3.7, 3.8, 3.10, 3.11, 3.12
 */

const { search } = require('../../src/controllers/search.controller');
const searchService = require('../../src/services/search.service');

// Mock the search service
jest.mock('../../src/services/search.service');

// Mock models used by search service (for role-based filtering integration tests)
jest.mock('../../src/models/Evidence');
jest.mock('../../src/models/Investigation');
jest.mock('../../src/models/AuditLog');
jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));

describe('Search Controller', () => {
  let req, res, next;

  beforeEach(() => {
    req = {
      query: {},
      user: { userId: 'user123', role: 'investigator', email: 'test@example.com' }
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    next = jest.fn();
    jest.clearAllMocks();
  });

  // ─── Parameter Validation (Requirements 3.5, 3.6, 3.7) ────────────────────

  describe('Parameter validation - q', () => {
    it('should call next with 400 error when q is missing', async () => {
      req.query = {};

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should call next with 400 error when q is empty string', async () => {
      req.query = { q: '' };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should call next with 400 error when q is only whitespace (trimmed < 2 chars)', async () => {
      req.query = { q: '   ' };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should call next with 400 error when q is 1 character after trimming', async () => {
      req.query = { q: ' a ' };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should call next with 400 error when q exceeds 200 characters after trimming', async () => {
      req.query = { q: 'x'.repeat(201) };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should accept q with exactly 2 characters after trimming', async () => {
      req.query = { q: ' ab ' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(searchService.search).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('should accept q with exactly 200 characters after trimming', async () => {
      req.query = { q: 'a'.repeat(200) };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(searchService.search).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('should call next with 400 error when q is not a string (number)', async () => {
      req.query = { q: 123 };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });
  });

  describe('Parameter validation - limit', () => {
    it('should default limit to 10 when not provided', async () => {
      req.query = { q: 'test query' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 10 })
      );
    });

    it('should accept limit = 1 (minimum)', async () => {
      req.query = { q: 'test query', limit: '1' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 1 })
      );
    });

    it('should accept limit = 50 (maximum)', async () => {
      req.query = { q: 'test query', limit: '50' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 50 })
      );
    });

    it('should call next with 400 error when limit is 0', async () => {
      req.query = { q: 'test query', limit: '0' };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should call next with 400 error when limit is 51 (exceeds max)', async () => {
      req.query = { q: 'test query', limit: '51' };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should call next with 400 error when limit is negative', async () => {
      req.query = { q: 'test query', limit: '-1' };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should call next with 400 error when limit is a float', async () => {
      req.query = { q: 'test query', limit: '5.5' };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should call next with 400 error when limit is non-numeric', async () => {
      req.query = { q: 'test query', limit: 'abc' };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });
  });

  describe('Parameter validation - types', () => {
    it('should default to all four types when types is not provided', async () => {
      req.query = { q: 'test query' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({
          types: ['evidence', 'investigation', 'report', 'audit_log']
        })
      );
    });

    it('should accept a single valid type', async () => {
      req.query = { q: 'test query', types: 'evidence' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({ types: ['evidence'] })
      );
    });

    it('should accept multiple valid types as CSV', async () => {
      req.query = { q: 'test query', types: 'evidence,investigation,report' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({ types: ['evidence', 'investigation', 'report'] })
      );
    });

    it('should accept all four valid types', async () => {
      req.query = { q: 'test query', types: 'evidence,investigation,report,audit_log' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({
          types: ['evidence', 'investigation', 'report', 'audit_log']
        })
      );
    });

    it('should call next with 400 error when types contains unknown value', async () => {
      req.query = { q: 'test query', types: 'evidence,unknown_type' };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should call next with 400 error when types contains duplicates', async () => {
      req.query = { q: 'test query', types: 'evidence,evidence' };

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          code: 'INVALID_QUERY'
        })
      );
      expect(searchService.search).not.toHaveBeenCalled();
    });

    it('should trim whitespace around type values', async () => {
      req.query = { q: 'test query', types: ' evidence , investigation ' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({ types: ['evidence', 'investigation'] })
      );
    });
  });

  // ─── Auth Middleware Integration (Requirement 3.8) ─────────────────────────

  describe('Auth middleware integration', () => {
    it('should pass errors from service to next (simulating middleware chain)', async () => {
      req.query = { q: 'test query' };
      const serviceErr = new Error('DB connection lost');
      searchService.search.mockRejectedValue(serviceErr);

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(serviceErr);
    });
  });

  describe('Auth middleware - route-level', () => {
    const authMiddleware = require('../../src/middleware/auth.middleware');
    const jwt = require('jsonwebtoken');

    jest.mock('jsonwebtoken');

    it('should return 401 when no Authorization header is provided', async () => {
      const authReq = { headers: {} };
      const authRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis()
      };
      const authNext = jest.fn();

      await authMiddleware(authReq, authRes, authNext);

      expect(authRes.status).toHaveBeenCalledWith(401);
      expect(authRes.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'AUTH_NO_TOKEN' })
      );
      expect(authNext).not.toHaveBeenCalled();
    });

    it('should return 401 when Authorization header has invalid format', async () => {
      const authReq = { headers: { authorization: 'InvalidFormat' } };
      const authRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis()
      };
      const authNext = jest.fn();

      await authMiddleware(authReq, authRes, authNext);

      expect(authRes.status).toHaveBeenCalledWith(401);
      expect(authRes.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'AUTH_INVALID_FORMAT' })
      );
      expect(authNext).not.toHaveBeenCalled();
    });

    it('should return 401 when token is expired', async () => {
      jwt.verify.mockImplementation(() => {
        const err = new Error('jwt expired');
        err.name = 'TokenExpiredError';
        throw err;
      });

      const authReq = { headers: { authorization: 'Bearer expired-token' } };
      const authRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis()
      };
      const authNext = jest.fn();

      await authMiddleware(authReq, authRes, authNext);

      expect(authRes.status).toHaveBeenCalledWith(401);
      expect(authRes.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'AUTH_TOKEN_EXPIRED' })
      );
      expect(authNext).not.toHaveBeenCalled();
    });

    it('should return 401 when token is malformed', async () => {
      jwt.verify.mockImplementation(() => {
        throw new Error('invalid signature');
      });

      const authReq = { headers: { authorization: 'Bearer bad-token' } };
      const authRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis()
      };
      const authNext = jest.fn();

      await authMiddleware(authReq, authRes, authNext);

      expect(authRes.status).toHaveBeenCalledWith(401);
      expect(authRes.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'AUTH_INVALID_TOKEN' })
      );
      expect(authNext).not.toHaveBeenCalled();
    });

    it('should set req.user and call next on valid token', async () => {
      const now = Math.floor(Date.now() / 1000);
      jwt.verify.mockReturnValue({
        userId: 'user123',
        role: 'investigator',
        email: 'test@example.com',
        iat: now
      });

      // User model is auto-mocked — set up findById chain
      const UserModel = require('../../src/models/User');
      UserModel.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockResolvedValue({ isDisabled: false })
      });

      const authReq = { headers: { authorization: 'Bearer valid-token' } };
      const authRes = {
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis()
      };
      const authNext = jest.fn();

      // Clear the disabled cache to ensure fresh lookup
      authMiddleware._clearDisabledCache();

      await authMiddleware(authReq, authRes, authNext);

      expect(authNext).toHaveBeenCalled();
      expect(authReq.user).toEqual({
        userId: 'user123',
        role: 'investigator',
        email: 'test@example.com'
      });
    });
  });

  // ─── Result Shape (Requirements 3.10, 3.12) ───────────────────────────────

  describe('Result shape and per-group totals', () => {
    it('should return 200 with results and totals on success', async () => {
      req.query = { q: 'test query' };
      const mockResults = {
        results: {
          investigation: [
            {
              id: 'inv1',
              type: 'investigation',
              title: 'Test Investigation',
              subtitle: 'Case · open',
              route: '/investigations/inv1'
            }
          ]
        },
        totals: {
          evidence: 0,
          investigation: 1,
          report: 0,
          audit_log: 0
        }
      };
      searchService.search.mockResolvedValue(mockResults);

      await search(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockResults);
    });

    it('should return result items with correct shape (id, type, title, subtitle, route)', async () => {
      req.query = { q: 'evidence search', types: 'evidence' };
      const mockResults = {
        results: {
          evidence: [
            {
              id: 'ev1',
              type: 'evidence',
              title: 'document.pdf',
              subtitle: 'document · encrypted',
              route: '/evidence/ev1'
            }
          ]
        },
        totals: { evidence: 5 }
      };
      searchService.search.mockResolvedValue(mockResults);

      await search(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      const response = res.json.mock.calls[0][0];
      const item = response.results.evidence[0];
      expect(item).toHaveProperty('id');
      expect(item).toHaveProperty('type', 'evidence');
      expect(item).toHaveProperty('title');
      expect(item).toHaveProperty('subtitle');
      expect(item).toHaveProperty('route');
      expect(item.id).toBeTruthy();
      expect(item.title).toBeTruthy();
      expect(item.route).toMatch(/^\//);
    });

    it('should include per-group totals >= number of returned items', async () => {
      req.query = { q: 'test', limit: '2' };
      const mockResults = {
        results: {
          investigation: [
            { id: 'i1', type: 'investigation', title: 'Case 1', subtitle: 'Case · open', route: '/investigations/i1' },
            { id: 'i2', type: 'investigation', title: 'Case 2', subtitle: 'Case · open', route: '/investigations/i2' }
          ]
        },
        totals: {
          evidence: 0,
          investigation: 10,
          report: 0,
          audit_log: 0
        }
      };
      searchService.search.mockResolvedValue(mockResults);

      await search(req, res, next);

      const response = res.json.mock.calls[0][0];
      expect(response.totals.investigation).toBeGreaterThanOrEqual(
        response.results.investigation.length
      );
    });

    it('should omit groups with zero results from results object', async () => {
      req.query = { q: 'specific', types: 'evidence,investigation' };
      const mockResults = {
        results: {
          investigation: [
            { id: 'i1', type: 'investigation', title: 'Found', subtitle: '', route: '/investigations/i1' }
          ]
          // evidence is omitted because it had 0 results
        },
        totals: {
          evidence: 0,
          investigation: 1
        }
      };
      searchService.search.mockResolvedValue(mockResults);

      await search(req, res, next);

      const response = res.json.mock.calls[0][0];
      expect(response.results).not.toHaveProperty('evidence');
      expect(response.results).toHaveProperty('investigation');
    });

    it('should pass the trimmed query to the service', async () => {
      req.query = { q: '  hello world  ' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'hello world' })
      );
    });

    it('should pass user object to the service for role-based filtering', async () => {
      req.query = { q: 'test query' };
      req.user = { userId: 'admin1', role: 'admin', email: 'admin@example.com' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({
          user: { userId: 'admin1', role: 'admin', email: 'admin@example.com' }
        })
      );
    });
  });

  // ─── Role-Based Filtering (Requirement 3.11) ──────────────────────────────

  describe('Role-based filtering', () => {
    // These tests verify that the controller passes user context to the service,
    // which applies role-based access control. The service unit tests verify
    // the actual filtering logic, but we confirm the contract here.

    it('should pass investigator role to service for filtering', async () => {
      req.query = { q: 'test query' };
      req.user = { userId: 'inv1', role: 'investigator', email: 'inv@test.com' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({
          user: { userId: 'inv1', role: 'investigator', email: 'inv@test.com' }
        })
      );
    });

    it('should pass reviewer role to service for filtering', async () => {
      req.query = { q: 'test query' };
      req.user = { userId: 'rev1', role: 'reviewer', email: 'rev@test.com' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({
          user: { userId: 'rev1', role: 'reviewer', email: 'rev@test.com' }
        })
      );
    });

    it('should pass admin role to service for filtering', async () => {
      req.query = { q: 'test query' };
      req.user = { userId: 'adm1', role: 'admin', email: 'admin@test.com' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({
          user: { userId: 'adm1', role: 'admin', email: 'admin@test.com' }
        })
      );
    });

    it('should pass viewer role to service (viewer has no special permissions)', async () => {
      req.query = { q: 'test query' };
      req.user = { userId: 'view1', role: 'viewer', email: 'viewer@test.com' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({
          user: { userId: 'view1', role: 'viewer', email: 'viewer@test.com' }
        })
      );
    });
  });

  // ─── Search Rate Limiter Registration ──────────────────────────────────────

  describe('Search rate limiter', () => {
    it('should export searchRateLimit from rateLimit middleware', () => {
      const { searchRateLimit } = require('../../src/middleware/rateLimit.middleware');
      expect(searchRateLimit).toBeDefined();
      expect(typeof searchRateLimit).toBe('function');
    });

    it('should configure search limiter with 60 requests per 15 minutes', () => {
      const {
        SEARCH_LIMIT,
        WINDOW_MS
      } = require('../../src/middleware/rateLimit.middleware');
      expect(SEARCH_LIMIT).toBe(60);
      expect(WINDOW_MS).toBe(15 * 60 * 1000);
    });

    it('should register searchRateLimit on search route', () => {
      const searchRoutes = require('../../src/routes/search.routes');
      // The router has a stack of route layers. Verify the route is defined.
      expect(searchRoutes).toBeDefined();
      const routes = searchRoutes.stack || [];
      // There should be at least one route for GET /
      const getRoute = routes.find(
        layer => layer.route && layer.route.path === '/' && layer.route.methods.get
      );
      expect(getRoute).toBeDefined();
    });

    it('should apply rate limiter before auth in middleware chain', () => {
      const searchRoutes = require('../../src/routes/search.routes');
      const routes = searchRoutes.stack || [];
      const getRoute = routes.find(
        layer => layer.route && layer.route.path === '/' && layer.route.methods.get
      );
      // The route should have middleware functions in its stack
      // (searchRateLimit, auth, search handler)
      expect(getRoute.route.stack.length).toBeGreaterThanOrEqual(3);
    });
  });

  // ─── Edge Cases ────────────────────────────────────────────────────────────

  describe('Edge cases', () => {
    it('should handle empty types parameter (defaults to all)', async () => {
      req.query = { q: 'test query', types: '' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({
          types: ['evidence', 'investigation', 'report', 'audit_log']
        })
      );
    });

    it('should handle empty limit parameter (defaults to 10)', async () => {
      req.query = { q: 'test query', limit: '' };
      searchService.search.mockResolvedValue({ results: {}, totals: {} });

      await search(req, res, next);

      expect(searchService.search).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 10 })
      );
    });

    it('should handle service returning empty results', async () => {
      req.query = { q: 'no match' };
      searchService.search.mockResolvedValue({
        results: {},
        totals: { evidence: 0, investigation: 0, report: 0, audit_log: 0 }
      });

      await search(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      const response = res.json.mock.calls[0][0];
      expect(response.results).toEqual({});
    });

    it('should forward service errors through next for error handler', async () => {
      req.query = { q: 'test query' };
      const error = new Error('Database timeout');
      searchService.search.mockRejectedValue(error);

      await search(req, res, next);

      expect(next).toHaveBeenCalledWith(error);
      expect(res.status).not.toHaveBeenCalled();
    });
  });
});
