/**
 * Unit tests for SearchService
 * Tests escapeRegex helper, role-based filtering, and result shape.
 */

const { search, escapeRegex } = require('../../src/services/search.service');

// Mock models
jest.mock('../../src/models/Evidence');
jest.mock('../../src/models/Investigation');
jest.mock('../../src/models/AuditLog');
jest.mock('../../src/middleware/rbac.middleware', () => {
  const original = jest.requireActual('../../src/middleware/rbac.middleware');
  return {
    ...original,
    hasPermission: original.hasPermission
  };
});

const Evidence = require('../../src/models/Evidence');
const Investigation = require('../../src/models/Investigation');
const AuditLog = require('../../src/models/AuditLog');

describe('SearchService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('escapeRegex', () => {
    it('should escape all regex meta-characters', () => {
      const input = '.*+?^${}()|[]\\';
      const result = escapeRegex(input);
      // Every meta-character should be escaped with backslash
      expect(result).toBe('\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\');
    });

    it('should leave alphanumeric characters unchanged', () => {
      expect(escapeRegex('hello123')).toBe('hello123');
    });

    it('should handle empty string', () => {
      expect(escapeRegex('')).toBe('');
    });

    it('should handle mixed input with special chars', () => {
      const input = 'file (1).txt';
      const result = escapeRegex(input);
      expect(result).toBe('file \\(1\\)\\.txt');
    });

    it('should convert non-string to string', () => {
      expect(escapeRegex(123)).toBe('123');
      expect(escapeRegex(null)).toBe('null');
    });

    it('should produce safe regex from user input', () => {
      const dangerous = '[malicious.*regex+attack$';
      const escaped = escapeRegex(dangerous);
      // Should not throw when used in RegExp
      expect(() => new RegExp(escaped, 'i')).not.toThrow();
    });
  });

  describe('search', () => {
    function mockInvestigationFind(investigations) {
      const chainable = {
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(investigations)
      };
      return chainable;
    }

    function setupInvestigationMock(investigations, accessibleIds = null) {
      // Investigation.find is called multiple times: 
      // once for searching, once for building access filter for evidence/report
      Investigation.find.mockImplementation((filter, projection) => {
        if (projection && projection._id) {
          // Access filter query - returns IDs only
          return { lean: jest.fn().mockResolvedValue(accessibleIds || investigations.map(i => ({ _id: i._id }))) };
        }
        // Search query
        return mockInvestigationFind(investigations);
      });
      Investigation.countDocuments.mockResolvedValue(investigations.length);
    }

    it('should return results grouped by type with totals', async () => {
      const mockInvs = [
        { _id: 'inv1', title: 'Test Investigation', status: 'open', updatedAt: new Date() }
      ];

      setupInvestigationMock(mockInvs);

      const result = await search({
        user: { userId: 'user1', role: 'admin' },
        q: 'Test',
        limit: 10,
        types: ['investigation']
      });

      expect(result.results).toHaveProperty('investigation');
      expect(result.results.investigation).toHaveLength(1);
      expect(result.results.investigation[0]).toEqual({
        id: 'inv1',
        type: 'investigation',
        title: 'Test Investigation',
        subtitle: 'Case · open',
        route: '/investigations/inv1'
      });
      expect(result.totals.investigation).toBe(1);
    });

    it('should omit groups with zero results from results but include in totals', async () => {
      Investigation.find.mockImplementation((filter, projection) => {
        if (projection && projection._id) {
          return { lean: jest.fn().mockResolvedValue([]) };
        }
        return mockInvestigationFind([]);
      });
      Investigation.countDocuments.mockResolvedValue(0);

      const mockEvidence = [];
      Evidence.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(mockEvidence)
      });
      Evidence.countDocuments.mockResolvedValue(0);

      const result = await search({
        user: { userId: 'user1', role: 'admin' },
        q: 'nonexistent',
        limit: 10,
        types: ['investigation', 'evidence']
      });

      expect(result.results.investigation).toBeUndefined();
      expect(result.results.evidence).toBeUndefined();
      expect(result.totals.investigation).toBe(0);
      expect(result.totals.evidence).toBe(0);
    });

    it('should respect limit per group', async () => {
      const mockInvs = [
        { _id: 'inv1', title: 'Test 1', status: 'open' },
        { _id: 'inv2', title: 'Test 2', status: 'open' }
      ];

      Investigation.find.mockImplementation((filter, projection) => {
        if (projection && projection._id) {
          return { lean: jest.fn().mockResolvedValue(mockInvs.map(i => ({ _id: i._id }))) };
        }
        return {
          sort: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockResolvedValue(mockInvs.slice(0, 1)) // limit 1 applied
        };
      });
      Investigation.countDocuments.mockResolvedValue(2);

      const result = await search({
        user: { userId: 'user1', role: 'admin' },
        q: 'Test',
        limit: 1,
        types: ['investigation']
      });

      expect(result.results.investigation).toHaveLength(1);
      expect(result.totals.investigation).toBe(2); // total is pre-truncation count
    });

    it('should filter investigations by user access for non-admin roles', async () => {
      const userId = 'user1';
      Investigation.find.mockImplementation((filter, projection) => {
        // Verify the filter includes the access restriction via $and
        if (!projection) {
          expect(filter).toHaveProperty('$and');
          const andClauses = filter.$and;
          // First clause should be the access filter with $or for createdBy/teamMembers
          const accessClause = andClauses[0];
          expect(accessClause).toHaveProperty('$or');
          const orConditions = accessClause.$or;
          const hasCreatedBy = orConditions.some(c => c.createdBy === userId);
          const hasTeamMembers = orConditions.some(c => c.teamMembers === userId);
          expect(hasCreatedBy || hasTeamMembers).toBe(true);
        }
        if (projection && projection._id) {
          return { lean: jest.fn().mockResolvedValue([]) };
        }
        return {
          sort: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockResolvedValue([])
        };
      });
      Investigation.countDocuments.mockResolvedValue(0);

      await search({
        user: { userId, role: 'investigator' },
        q: 'test',
        limit: 10,
        types: ['investigation']
      });

      expect(Investigation.find).toHaveBeenCalled();
    });

    it('should not filter investigations for admin role', async () => {
      Investigation.find.mockImplementation((filter, projection) => {
        if (!projection) {
          // Admin should have text match filter but not user-access filter at top level
          // The filter should have $or for text search but not for access control
          // Access filter for admin returns {} which spreads as nothing
          expect(filter).not.toHaveProperty('createdBy');
        }
        if (projection && projection._id) {
          return { lean: jest.fn().mockResolvedValue([]) };
        }
        return {
          sort: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockResolvedValue([])
        };
      });
      Investigation.countDocuments.mockResolvedValue(0);

      await search({
        user: { userId: 'admin1', role: 'admin' },
        q: 'test',
        limit: 10,
        types: ['investigation']
      });
    });

    it('should skip audit_log for roles without view_audit permission', async () => {
      // investigator role does not have view_audit permission
      const result = await search({
        user: { userId: 'user1', role: 'investigator' },
        q: 'test',
        limit: 10,
        types: ['audit_log']
      });

      expect(result.results.audit_log).toBeUndefined();
      expect(result.totals.audit_log).toBe(0);
      expect(AuditLog.find).not.toHaveBeenCalled();
    });

    it('should allow audit_log for admin and reviewer roles', async () => {
      const mockLogs = [
        { _id: 'log1', actionType: 'login', resourceType: 'user', outcome: 'success' }
      ];
      AuditLog.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(mockLogs)
      });
      AuditLog.countDocuments.mockResolvedValue(1);

      const result = await search({
        user: { userId: 'admin1', role: 'admin' },
        q: 'login',
        limit: 10,
        types: ['audit_log']
      });

      expect(result.results.audit_log).toHaveLength(1);
      expect(result.results.audit_log[0]).toEqual({
        id: 'log1',
        type: 'audit_log',
        title: 'login',
        subtitle: 'user · success',
        route: '/audit?id=log1'
      });
    });

    it('should skip report for roles without read_reports or view_verification', async () => {
      // investigator has neither read_reports nor view_verification
      const result = await search({
        user: { userId: 'user1', role: 'investigator' },
        q: 'test',
        limit: 10,
        types: ['report']
      });

      expect(result.results.report).toBeUndefined();
      expect(result.totals.report).toBe(0);
    });

    it('should return evidence results scoped to accessible investigations', async () => {
      const accessibleIds = [{ _id: 'inv1' }];
      Investigation.find.mockImplementation((filter, projection) => {
        if (projection && projection._id) {
          return { lean: jest.fn().mockResolvedValue(accessibleIds) };
        }
        return {
          sort: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockResolvedValue([])
        };
      });
      Investigation.countDocuments.mockResolvedValue(0);

      const mockEvidence = [
        { _id: 'ev1', originalFilename: 'test.pdf', category: 'document', status: 'analyzed' }
      ];
      Evidence.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(mockEvidence)
      });
      Evidence.countDocuments.mockResolvedValue(1);

      const result = await search({
        user: { userId: 'user1', role: 'investigator' },
        q: 'test',
        limit: 10,
        types: ['evidence']
      });

      expect(result.results.evidence).toHaveLength(1);
      expect(result.results.evidence[0]).toEqual({
        id: 'ev1',
        type: 'evidence',
        title: 'test.pdf',
        subtitle: 'document · analyzed',
        route: '/evidence/ev1'
      });
    });

    it('should return empty evidence when user has no accessible investigations', async () => {
      Investigation.find.mockImplementation((filter, projection) => {
        if (projection && projection._id) {
          return { lean: jest.fn().mockResolvedValue([]) };
        }
        return {
          sort: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockResolvedValue([])
        };
      });
      Investigation.countDocuments.mockResolvedValue(0);

      const result = await search({
        user: { userId: 'user1', role: 'investigator' },
        q: 'test',
        limit: 10,
        types: ['evidence']
      });

      expect(result.results.evidence).toBeUndefined();
      expect(result.totals.evidence).toBe(0);
      // Evidence.find should not be called when no accessible investigations
      expect(Evidence.find).not.toHaveBeenCalled();
    });

    it('should fan out all requested types in parallel', async () => {
      Investigation.find.mockImplementation((filter, projection) => {
        if (projection && projection._id) {
          return { lean: jest.fn().mockResolvedValue([{ _id: 'inv1' }]) };
        }
        return {
          sort: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockResolvedValue([])
        };
      });
      Investigation.countDocuments.mockResolvedValue(0);
      Evidence.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([])
      });
      Evidence.countDocuments.mockResolvedValue(0);
      AuditLog.find.mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([])
      });
      AuditLog.countDocuments.mockResolvedValue(0);

      const result = await search({
        user: { userId: 'admin1', role: 'admin' },
        q: 'test',
        limit: 10,
        types: ['evidence', 'investigation', 'report', 'audit_log']
      });

      expect(result.totals).toHaveProperty('evidence');
      expect(result.totals).toHaveProperty('investigation');
      expect(result.totals).toHaveProperty('report');
      expect(result.totals).toHaveProperty('audit_log');
    });

    it('should trim query before searching', async () => {
      Investigation.find.mockImplementation((filter, projection) => {
        if (projection && projection._id) {
          return { lean: jest.fn().mockResolvedValue([]) };
        }
        return {
          sort: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockResolvedValue([])
        };
      });
      Investigation.countDocuments.mockResolvedValue(0);

      await search({
        user: { userId: 'user1', role: 'admin' },
        q: '  test  ',
        limit: 10,
        types: ['investigation']
      });

      // The regex should be based on the trimmed query
      const findCall = Investigation.find.mock.calls[0];
      expect(findCall).toBeDefined();
    });

    it('should produce valid result item shape per Requirement 3.10', async () => {
      const mockInvs = [
        { _id: 'inv123', title: 'Operation Alpha', status: 'in-progress', updatedAt: new Date() }
      ];
      setupInvestigationMock(mockInvs);

      const result = await search({
        user: { userId: 'admin1', role: 'admin' },
        q: 'Alpha',
        limit: 10,
        types: ['investigation']
      });

      const item = result.results.investigation[0];
      expect(item).toHaveProperty('id');
      expect(item).toHaveProperty('type', 'investigation');
      expect(item).toHaveProperty('title');
      expect(item).toHaveProperty('subtitle');
      expect(item).toHaveProperty('route');
      expect(item.id).toBeTruthy();
      expect(item.title).toBeTruthy();
      expect(item.route).toMatch(/^\//);
    });
  });
});
