/**
 * Unit tests for RBAC middleware
 * Tests permission matrix, role-based access, permission-based access,
 * denial with 403, and audit log creation on unauthorized access.
 */

const rbac = require('../../src/middleware/rbac.middleware');
const { PERMISSION_MATRIX, hasPermission, hasAnyPermission } = rbac;
const AuditLog = require('../../src/models/AuditLog');

// Mock the AuditLog model
jest.mock('../../src/models/AuditLog', () => ({
  create: jest.fn().mockResolvedValue({})
}));

describe('RBAC Middleware', () => {
  let mockReq;
  let mockRes;
  let mockNext;

  beforeEach(() => {
    jest.clearAllMocks();
    mockReq = {
      user: { id: '507f1f77bcf86cd799439011', role: 'investigator' },
      method: 'POST',
      originalUrl: '/api/evidence/upload',
      ip: '127.0.0.1'
    };
    mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    mockNext = jest.fn();
  });

  describe('PERMISSION_MATRIX', () => {
    it('should define investigator permissions correctly', () => {
      expect(PERMISSION_MATRIX.investigator).toEqual([
        'upload',
        'analyze',
        'verify',
        'manage_custody',
        'read_reports',
        'view_verification'
      ]);
    });

    it('should define reviewer permissions correctly', () => {
      expect(PERMISSION_MATRIX.reviewer).toEqual([
        'read_reports',
        'view_verification',
        'view_audit'
      ]);
    });

    it('should define admin permissions correctly', () => {
      expect(PERMISSION_MATRIX.admin).toEqual([
        'upload', 'analyze', 'verify', 'manage_custody',
        'manage_users',
        'manage_roles',
        'manage_teams',
        'read_reports',
        'view_verification',
        'view_audit'
      ]);
    });

    it('allows investigator reports but reserves user administration and audit', () => {
      expect(PERMISSION_MATRIX.investigator).toContain('read_reports');
      expect(PERMISSION_MATRIX.investigator).not.toContain('manage_users');
      expect(PERMISSION_MATRIX.investigator).not.toContain('manage_roles');
      expect(PERMISSION_MATRIX.investigator).not.toContain('view_audit');
    });

    it('should not give reviewer any investigator/admin permissions', () => {
      expect(PERMISSION_MATRIX.reviewer).not.toContain('upload');
      expect(PERMISSION_MATRIX.reviewer).not.toContain('analyze');
      expect(PERMISSION_MATRIX.reviewer).not.toContain('verify');
      expect(PERMISSION_MATRIX.reviewer).not.toContain('manage_users');
    });

    it('should give admin all reviewer permissions', () => {
      PERMISSION_MATRIX.reviewer.forEach(permission => {
        expect(PERMISSION_MATRIX.admin).toContain(permission);
      });
    });
  });

  describe('hasPermission()', () => {
    it('should return true when role has the permission', () => {
      expect(hasPermission('investigator', 'upload')).toBe(true);
      expect(hasPermission('reviewer', 'read_reports')).toBe(true);
      expect(hasPermission('admin', 'manage_users')).toBe(true);
    });

    it('should return false when role does not have the permission', () => {
      expect(hasPermission('investigator', 'manage_users')).toBe(false);
      expect(hasPermission('reviewer', 'upload')).toBe(false);
      expect(hasPermission('admin', 'upload')).toBe(true);
    });

    it('should return false for unknown roles', () => {
      expect(hasPermission('superuser', 'upload')).toBe(false);
      expect(hasPermission('', 'upload')).toBe(false);
    });

    it('should return false for unknown permissions', () => {
      expect(hasPermission('investigator', 'nonexistent')).toBe(false);
    });
  });

  describe('hasAnyPermission()', () => {
    it('should return true when role has at least one of the permissions', () => {
      expect(hasAnyPermission('investigator', ['upload', 'manage_users'])).toBe(true);
      expect(hasAnyPermission('admin', ['read_reports', 'upload'])).toBe(true);
    });

    it('should return false when role has none of the permissions', () => {
      expect(hasAnyPermission('reviewer', ['upload', 'analyze'])).toBe(false);
      expect(hasAnyPermission('investigator', ['manage_users', 'manage_roles'])).toBe(false);
    });

    it('should return false for empty permissions array', () => {
      expect(hasAnyPermission('investigator', [])).toBe(false);
    });
  });

  describe('rbac() middleware - permission-based access', () => {
    it('should call next() when investigator has required permission', async () => {
      const middleware = rbac({ permissions: ['upload'] });
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(mockRes.status).not.toHaveBeenCalled();
    });

    it('should call next() when user has any of the required permissions', async () => {
      const middleware = rbac({ permissions: ['upload', 'manage_users'] });
      mockReq.user.role = 'investigator';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });

    it('should deny access when user lacks all required permissions', async () => {
      const middleware = rbac({ permissions: ['manage_users'] });
      mockReq.user.role = 'investigator';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({
        error: 'Access denied',
        code: 'FORBIDDEN'
      }));
    });

    it('should allow reviewer to read reports', async () => {
      const middleware = rbac({ permissions: ['read_reports'] });
      mockReq.user.role = 'reviewer';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });

    it('should deny reviewer from uploading evidence', async () => {
      const middleware = rbac({ permissions: ['upload'] });
      mockReq.user.role = 'reviewer';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
    });

    it('should allow admin to read reports (inherited from reviewer)', async () => {
      const middleware = rbac({ permissions: ['read_reports'] });
      mockReq.user.role = 'admin';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });

    it('should allow admin to manage users', async () => {
      const middleware = rbac({ permissions: ['manage_users'] });
      mockReq.user.role = 'admin';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });
  });

  describe('rbac() middleware - role-based access', () => {
    it('should allow access when user has one of the required roles', async () => {
      const middleware = rbac({ roles: ['investigator', 'admin'] });
      mockReq.user.role = 'investigator';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });

    it('should deny access when user does not have any required role', async () => {
      const middleware = rbac({ roles: ['admin'] });
      mockReq.user.role = 'reviewer';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
    });

    it('should allow admin-only routes for admin', async () => {
      const middleware = rbac({ roles: ['admin'] });
      mockReq.user.role = 'admin';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });
  });

  describe('rbac() middleware - no user / missing role', () => {
    it('should deny access when req.user is undefined', async () => {
      const middleware = rbac({ permissions: ['upload'] });
      mockReq.user = undefined;
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
    });

    it('should deny access when req.user is null', async () => {
      const middleware = rbac({ permissions: ['upload'] });
      mockReq.user = null;
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
    });

    it('should deny access when req.user.role is missing', async () => {
      const middleware = rbac({ permissions: ['upload'] });
      mockReq.user = { id: '507f1f77bcf86cd799439011' };
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
    });

    it('should deny access when no permissions or roles are specified', async () => {
      const middleware = rbac({});
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
    });
  });

  describe('Audit logging on denial', () => {
    it('should create an audit log entry when access is denied', async () => {
      const middleware = rbac({ permissions: ['manage_users'] });
      mockReq.user.role = 'investigator';
      await middleware(mockReq, mockRes, mockNext);

      expect(AuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
        userId: '507f1f77bcf86cd799439011',
        actionType: 'unauthorized_access',
        resourceType: 'system',
        outcome: 'failure',
        details: expect.objectContaining({
          method: 'POST',
          path: '/api/evidence/upload',
          role: 'investigator'
        })
      }));
    });

    it('should not create an audit log entry when access is granted', async () => {
      const middleware = rbac({ permissions: ['upload'] });
      await middleware(mockReq, mockRes, mockNext);

      expect(AuditLog.create).not.toHaveBeenCalled();
    });

    it('should still deny access even if audit logging fails', async () => {
      AuditLog.create.mockRejectedValueOnce(new Error('DB connection failed'));
      const middleware = rbac({ permissions: ['manage_users'] });
      mockReq.user.role = 'investigator';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
    });

    it('should include IP address in audit log details', async () => {
      const middleware = rbac({ permissions: ['manage_users'] });
      mockReq.user.role = 'investigator';
      mockReq.ip = '192.168.1.100';
      await middleware(mockReq, mockRes, mockNext);

      expect(AuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
        details: expect.objectContaining({
          ip: '192.168.1.100'
        })
      }));
    });
  });

  // ---------------------------------------------------------------------
  // Task 7.2: explicit `manage_users` matrix coverage.
  //
  // Requirement 4.2 of the auth-onboarding-completion spec mandates that
  // ONLY the `admin` role carries the `manage_users` permission required to
  // invoke any `/api/users/*` route, and that every other role is rejected
  // with HTTP 403 `FORBIDDEN`. The user-management routes wired in task
  // 10.1 (`backend/src/routes/users.routes.js`) consume this permission via
  // `rbac({ permissions: ['manage_users'] })`. The block below pins those
  // assertions to the matrix so a regression that drops `manage_users` from
  // admin or accidentally adds it to another role surfaces immediately.
  // ---------------------------------------------------------------------
  describe('manage_users permission matrix (Requirement 4.2)', () => {
    it('grants manage_users to admin (matrix-level)', () => {
      expect(PERMISSION_MATRIX.admin).toContain('manage_users');
      expect(hasPermission('admin', 'manage_users')).toBe(true);
    });

    it('denies manage_users to investigator (matrix-level)', () => {
      expect(PERMISSION_MATRIX.investigator).not.toContain('manage_users');
      expect(hasPermission('investigator', 'manage_users')).toBe(false);
    });

    it('denies manage_users to reviewer (matrix-level)', () => {
      expect(PERMISSION_MATRIX.reviewer).not.toContain('manage_users');
      expect(hasPermission('reviewer', 'manage_users')).toBe(false);
    });

    it('admin passes rbac({ permissions: ["manage_users"] }) middleware', async () => {
      const middleware = rbac({ permissions: ['manage_users'] });
      mockReq.user.role = 'admin';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalledTimes(1);
      expect(mockRes.status).not.toHaveBeenCalled();
      expect(AuditLog.create).not.toHaveBeenCalled();
    });

    it('investigator is rejected with 403 FORBIDDEN by manage_users guard', async () => {
      const middleware = rbac({ permissions: ['manage_users'] });
      mockReq.user.role = 'investigator';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({
        code: 'FORBIDDEN'
      }));
    });

    it('reviewer is rejected with 403 FORBIDDEN by manage_users guard', async () => {
      const middleware = rbac({ permissions: ['manage_users'] });
      mockReq.user.role = 'reviewer';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({
        code: 'FORBIDDEN'
      }));
    });

    it('grants manage_roles and manage_teams only to admin', () => {
      // The same admin-only triple from the design's RBAC extension.
      expect(hasPermission('admin', 'manage_roles')).toBe(true);
      expect(hasPermission('admin', 'manage_teams')).toBe(true);
      expect(hasPermission('investigator', 'manage_roles')).toBe(false);
      expect(hasPermission('investigator', 'manage_teams')).toBe(false);
      expect(hasPermission('reviewer', 'manage_roles')).toBe(false);
      expect(hasPermission('reviewer', 'manage_teams')).toBe(false);
    });
  });

  describe('Combined roles and permissions', () => {
    it('should grant access if role matches even if permissions do not', async () => {
      const middleware = rbac({ roles: ['admin'], permissions: ['upload'] });
      mockReq.user.role = 'admin';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });

    it('should grant access if permissions match even if role does not', async () => {
      const middleware = rbac({ roles: ['admin'], permissions: ['upload'] });
      mockReq.user.role = 'investigator';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });

    it('should deny access if neither role nor permissions match', async () => {
      const middleware = rbac({ roles: ['admin'], permissions: ['manage_users'] });
      mockReq.user.role = 'reviewer';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).not.toHaveBeenCalled();
      expect(mockRes.status).toHaveBeenCalledWith(403);
    });
  });
});
