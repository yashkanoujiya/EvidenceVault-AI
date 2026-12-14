/**
 * Unit tests for RBAC middleware: manage_users / manage_roles / manage_teams
 *
 * Validates Requirement 4.2 of the auth-onboarding-completion spec:
 *   The RbacEnforcer SHALL grant only the `admin` role the `manage_users`
 *   permission required to invoke the `/api/users` endpoint family, and SHALL
 *   reject all other roles with HTTP 403 and error code `FORBIDDEN`.
 *
 * Also covers the related `manage_roles` and `manage_teams` permissions added
 * to the admin matrix entry.
 */

const rbac = require('../../src/middleware/rbac.middleware');
const { PERMISSION_MATRIX, hasPermission } = rbac;
const AuditLog = require('../../src/models/AuditLog');

jest.mock('../../src/models/AuditLog', () => ({
  create: jest.fn().mockResolvedValue({})
}));

describe('RBAC manage_users / manage_roles / manage_teams', () => {
  let mockReq;
  let mockRes;
  let mockNext;

  beforeEach(() => {
    jest.clearAllMocks();
    mockReq = {
      user: { id: '507f1f77bcf86cd799439011', role: 'admin' },
      method: 'GET',
      originalUrl: '/api/users',
      ip: '127.0.0.1'
    };
    mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    mockNext = jest.fn();
  });

  describe('Permission matrix', () => {
    it('grants manage_users only to admin', () => {
      expect(hasPermission('admin', 'manage_users')).toBe(true);
      expect(hasPermission('investigator', 'manage_users')).toBe(false);
      expect(hasPermission('reviewer', 'manage_users')).toBe(false);
    });

    it('grants manage_roles only to admin', () => {
      expect(hasPermission('admin', 'manage_roles')).toBe(true);
      expect(hasPermission('investigator', 'manage_roles')).toBe(false);
      expect(hasPermission('reviewer', 'manage_roles')).toBe(false);
    });

    it('grants manage_teams only to admin', () => {
      expect(hasPermission('admin', 'manage_teams')).toBe(true);
      expect(hasPermission('investigator', 'manage_teams')).toBe(false);
      expect(hasPermission('reviewer', 'manage_teams')).toBe(false);
    });

    it('lists manage_users, manage_roles, manage_teams in admin permissions', () => {
      expect(PERMISSION_MATRIX.admin).toEqual(
        expect.arrayContaining(['manage_users', 'manage_roles', 'manage_teams'])
      );
    });

    it('does not leak the three permissions into investigator or reviewer', () => {
      ['manage_users', 'manage_roles', 'manage_teams'].forEach((perm) => {
        expect(PERMISSION_MATRIX.investigator).not.toContain(perm);
        expect(PERMISSION_MATRIX.reviewer).not.toContain(perm);
      });
    });
  });

  describe('Admin can invoke /api/users/* with manage_users permission', () => {
    it('allows admin through middleware guarding manage_users', async () => {
      const middleware = rbac({ permissions: ['manage_users'] });
      mockReq.user.role = 'admin';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
      expect(mockRes.status).not.toHaveBeenCalled();
    });

    it('allows admin through middleware guarding manage_roles', async () => {
      const middleware = rbac({ permissions: ['manage_roles'] });
      mockReq.user.role = 'admin';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });

    it('allows admin through middleware guarding manage_teams', async () => {
      const middleware = rbac({ permissions: ['manage_teams'] });
      mockReq.user.role = 'admin';
      await middleware(mockReq, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalled();
    });
  });

  describe('Non-admin roles receive HTTP 403 FORBIDDEN on /api/users/*', () => {
    const protectedPermissions = ['manage_users', 'manage_roles', 'manage_teams'];
    const nonAdminRoles = ['investigator', 'reviewer'];

    nonAdminRoles.forEach((role) => {
      protectedPermissions.forEach((permission) => {
        it(`denies ${role} with permission ${permission} → 403 FORBIDDEN`, async () => {
          const middleware = rbac({ permissions: [permission] });
          mockReq.user.role = role;
          mockReq.originalUrl = '/api/users';

          await middleware(mockReq, mockRes, mockNext);

          expect(mockNext).not.toHaveBeenCalled();
          expect(mockRes.status).toHaveBeenCalledWith(403);
          expect(mockRes.json).toHaveBeenCalledWith(
            expect.objectContaining({
              code: 'FORBIDDEN'
            })
          );
        });
      });
    });

    it('emits an audit entry with actionType=unauthorized_access on denial', async () => {
      const middleware = rbac({ permissions: ['manage_users'] });
      mockReq.user.role = 'investigator';
      mockReq.method = 'POST';
      mockReq.originalUrl = '/api/users';

      await middleware(mockReq, mockRes, mockNext);

      expect(AuditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'unauthorized_access',
          outcome: 'failure',
          details: expect.objectContaining({
            method: 'POST',
            path: '/api/users',
            role: 'investigator'
          })
        })
      );
    });
  });

  describe('Sub-paths under /api/users/*', () => {
    const subPaths = [
      '/api/users',
      '/api/users/507f1f77bcf86cd799439012',
      '/api/users/507f1f77bcf86cd799439012/mfa/reset',
      '/api/users/507f1f77bcf86cd799439012/force-password-reset',
      '/api/users/507f1f77bcf86cd799439012/sessions/terminate'
    ];

    subPaths.forEach((path) => {
      it(`allows admin on ${path}`, async () => {
        const middleware = rbac({ permissions: ['manage_users'] });
        mockReq.user.role = 'admin';
        mockReq.originalUrl = path;

        await middleware(mockReq, mockRes, mockNext);

        expect(mockNext).toHaveBeenCalled();
      });

      it(`denies investigator on ${path} with 403 FORBIDDEN`, async () => {
        const middleware = rbac({ permissions: ['manage_users'] });
        mockReq.user.role = 'investigator';
        mockReq.originalUrl = path;

        await middleware(mockReq, mockRes, mockNext);

        expect(mockNext).not.toHaveBeenCalled();
        expect(mockRes.status).toHaveBeenCalledWith(403);
        expect(mockRes.json).toHaveBeenCalledWith(
          expect.objectContaining({ code: 'FORBIDDEN' })
        );
      });

      it(`denies reviewer on ${path} with 403 FORBIDDEN`, async () => {
        const middleware = rbac({ permissions: ['manage_users'] });
        mockReq.user.role = 'reviewer';
        mockReq.originalUrl = path;

        await middleware(mockReq, mockRes, mockNext);

        expect(mockNext).not.toHaveBeenCalled();
        expect(mockRes.status).toHaveBeenCalledWith(403);
        expect(mockRes.json).toHaveBeenCalledWith(
          expect.objectContaining({ code: 'FORBIDDEN' })
        );
      });
    });
  });
});
