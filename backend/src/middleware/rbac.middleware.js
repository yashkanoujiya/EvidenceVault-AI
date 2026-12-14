/**
 * RBAC (Role-Based Access Control) Middleware
 * 
 * Enforces permission-based access control on protected routes.
 * Must be used after auth.middleware.js (expects req.user with role property).
 * 
 * Permission Matrix:
 * - investigator: upload, analyze, verify, manage_custody, read_reports, view_verification
 * - reviewer: read_reports, view_verification, view_audit
 * - admin: upload, analyze, verify, manage_custody, manage_users, manage_roles, manage_teams, read_reports, view_verification, view_audit
 * 
 * Denies unauthorized access with 403 and creates an audit log entry.
 * 
 * Requirements: 2.3, 2.6, 7.2, 7.4, 4.2 (auth-onboarding-completion)
 */

const AuditLog = require('../models/AuditLog');

/**
 * Permission matrix defining which permissions each role has.
 */
const PERMISSION_MATRIX = {
  investigator: [
    'upload',
    'analyze',
    'verify',
    'manage_custody',
    'read_reports',
    'view_verification'
  ],
  reviewer: [
    'read_reports',
    'view_verification',
    'view_audit'
  ],
  admin: [
    'upload',
    'analyze',
    'verify',
    'manage_custody',
    'manage_users',
    'manage_roles',
    'manage_teams',
    'read_reports',
    'view_verification',
    'view_audit'
  ]
};

/**
 * Check if a role has a specific permission.
 * @param {string} role - The user's role
 * @param {string} permission - The permission to check
 * @returns {boolean} Whether the role has the permission
 */
function hasPermission(role, permission) {
  const permissions = PERMISSION_MATRIX[role];
  if (!permissions) {
    return false;
  }
  return permissions.includes(permission);
}

/**
 * Check if a role has any of the specified permissions.
 * @param {string} role - The user's role
 * @param {string[]} requiredPermissions - Array of permissions (any one grants access)
 * @returns {boolean} Whether the role has at least one of the permissions
 */
function hasAnyPermission(role, requiredPermissions) {
  return requiredPermissions.some(permission => hasPermission(role, permission));
}

/**
 * Creates RBAC middleware that checks if the authenticated user has the required
 * permissions or roles to access a route.
 * 
 * @param {Object} options - Access control options
 * @param {string[]} [options.permissions] - Required permissions (user needs at least one)
 * @param {string[]} [options.roles] - Required roles (user needs to have one of these roles)
 * @returns {Function} Express middleware function
 * 
 * @example
 * // Require specific permissions
 * router.post('/evidence/upload', rbac({ permissions: ['upload'] }), controller.upload);
 * 
 * @example
 * // Require specific roles
 * router.get('/admin/users', rbac({ roles: ['admin'] }), controller.listUsers);
 * 
 * @example
 * // Require either of multiple permissions
 * router.get('/reports', rbac({ permissions: ['read_reports', 'view_verification'] }), controller.getReport);
 */
function rbac(options = {}) {
  const { permissions = [], roles = [] } = options;

  return async (req, res, next) => {
    try {
      // Ensure user is authenticated (auth middleware should have set req.user)
      if (!req.user || !req.user.role) {
        await logUnauthorizedAccess(req, 'No authenticated user');
        return res.status(403).json({
          error: 'Access denied',
          code: 'FORBIDDEN',
          message: 'Authentication required before authorization check'
        });
      }

      const userRole = req.user.role;
      let authorized = false;

      // Check role-based access
      if (roles.length > 0 && roles.includes(userRole)) {
        authorized = true;
      }

      // Check permission-based access
      if (!authorized && permissions.length > 0 && hasAnyPermission(userRole, permissions)) {
        authorized = true;
      }

      // If neither roles nor permissions are specified, deny by default
      if (!authorized && roles.length === 0 && permissions.length === 0) {
        authorized = false;
      }

      if (!authorized) {
        await logUnauthorizedAccess(req, `Role '${userRole}' lacks required access`);
        return res.status(403).json({
          error: 'Access denied',
          code: 'FORBIDDEN',
          message: 'You do not have permission to perform this action'
        });
      }

      next();
    } catch (error) {
      // If audit logging fails, still deny access but don't crash
      return res.status(403).json({
        error: 'Access denied',
        code: 'FORBIDDEN',
        message: 'You do not have permission to perform this action'
      });
    }
  };
}

/**
 * Log an unauthorized access attempt to the audit trail.
 * @param {Object} req - Express request object
 * @param {string} reason - Reason for denial
 */
async function logUnauthorizedAccess(req, reason) {
  try {
    const userId = req.user ? (req.user.userId || req.user.id || req.user._id) : null;
    // Skip audit logging if no userId — the AuditLog model requires it
    if (!userId) return;

    await AuditLog.create({
      userId,
      actionType: 'unauthorized_access',
      resourceType: 'system',
      resourceId: null,
      outcome: 'failure',
      details: {
        method: req.method,
        path: req.originalUrl || req.path,
        reason,
        role: req.user ? req.user.role : 'unknown',
        ip: req.ip
      },
      timestamp: new Date()
    });
  } catch (auditError) {
    // Silently fail audit logging — don't block the response
    console.error('Failed to log unauthorized access to audit trail:', auditError.message);
  }
}

module.exports = rbac;
module.exports.PERMISSION_MATRIX = PERMISSION_MATRIX;
module.exports.hasPermission = hasPermission;
module.exports.hasAnyPermission = hasAnyPermission;
