/**
 * Unit tests for `users.controller.js` (task 10.1).
 *
 * Covers the six handlers wired by `users.routes.js`:
 *
 *   listUsers              — pure delegation to userManagementService.list
 *   createUser             — 201 with audit emission; EMAIL_EXISTS → 409
 *   updateUser             — chooses audit actionType from disableTransition;
 *                            LAST_ADMIN_PROTECTED → 409
 *   resetMfa               — 200 with mfa_reset audit
 *   forcePasswordReset     — 200 with force_password_reset audit
 *   terminateSessions      — 200 with admin_force_logout audit
 *
 *   USER_NOT_FOUND mapping across all five mutating routes
 *
 * The service layer (`userManagementService`) and the audit logger are
 * both mocked end-to-end so this suite runs without a Mongo instance and
 * does not depend on `mfaService` or `sessionService` directly. The
 * `req.user` shape mirrors what the `auth` middleware would populate at
 * runtime (`{ userId, role, email }`).
 *
 * Validates: Requirements 4.2, 4.12, 4.14
 */

'use strict';

// --- Mocks ----------------------------------------------------------------
//
// `userManagementService` carries its own `ValidationError`,
// `EmailExistsError`, `UserNotFoundError`, and `LastAdminProtectedError`
// classes. The mock factory below mirrors that surface so the controller
// can `instanceof`-free-match on `err.statusCode` + `err.code`.

jest.mock('../../src/services/userManagement.service', () => {
  class ValidationError extends Error {
    constructor(message, details) {
      super(message);
      this.name = 'ValidationError';
      this.statusCode = 400;
      this.code = 'VALIDATION_ERROR';
      if (details !== undefined) this.details = details;
    }
  }
  class EmailExistsError extends Error {
    constructor(message) {
      super(message || 'A user with this email already exists.');
      this.name = 'EmailExistsError';
      this.statusCode = 409;
      this.code = 'EMAIL_EXISTS';
    }
  }
  class UserNotFoundError extends Error {
    constructor(message) {
      super(message || 'User not found.');
      this.name = 'UserNotFoundError';
      this.statusCode = 404;
      this.code = 'USER_NOT_FOUND';
    }
  }
  class LastAdminProtectedError extends Error {
    constructor(message) {
      super(
        message ||
          'This change would leave the platform with no enabled administrators.'
      );
      this.name = 'LastAdminProtectedError';
      this.statusCode = 409;
      this.code = 'LAST_ADMIN_PROTECTED';
    }
  }

  return {
    list: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    adminResetMfa: jest.fn(),
    adminForcePasswordReset: jest.fn(),
    adminTerminateSessions: jest.fn(),
    ValidationError,
    EmailExistsError,
    UserNotFoundError,
    LastAdminProtectedError
  };
});

jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));

// --- Subject under test ---------------------------------------------------

const usersController = require('../../src/controllers/users.controller');
const userManagementService = require('../../src/services/userManagement.service');
const auditLogger = require('../../src/middleware/audit.logger');

// --- Helpers --------------------------------------------------------------

const ACTOR_ID = '64b00000000000000000ad11';
const TARGET_ID = '64b0000000000000deadbeef';

function buildRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis()
  };
}

function buildReq({ params = {}, body = {}, query = {}, userId = ACTOR_ID } = {}) {
  return {
    params,
    body,
    query,
    user: { userId, role: 'admin', email: 'admin@example.com' },
    requestId: 'req-1'
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// listUsers
// ---------------------------------------------------------------------------

describe('UsersController.listUsers', () => {
  it('responds 200 with the service result and does NOT emit an audit entry', async () => {
    const serviceResult = {
      users: [{ _id: '1', email: 'a@x.example' }],
      total: 1,
      limit: 25,
      skip: 0
    };
    userManagementService.list.mockResolvedValue(serviceResult);

    const req = buildReq({ query: { role: 'admin' } });
    const res = buildRes();

    await usersController.listUsers(req, res);

    expect(userManagementService.list).toHaveBeenCalledTimes(1);
    expect(userManagementService.list).toHaveBeenCalledWith({ role: 'admin' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(serviceResult);

    // Read-only endpoints do not emit audit entries (Requirement 5.1
    // reserves the audit chain for state-changing actions).
    expect(auditLogger.log).not.toHaveBeenCalled();
  });

  it('maps a ValidationError from the service to 400 VALIDATION_ERROR with details', async () => {
    userManagementService.list.mockRejectedValue(
      new userManagementService.ValidationError(
        'limit must be between 1 and 100',
        { field: 'limit', value: 999 }
      )
    );

    const req = buildReq({ query: { limit: '999' } });
    const res = buildRes();

    await usersController.listUsers(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: { field: 'limit', value: 999 }
      })
    );
  });
});

// ---------------------------------------------------------------------------
// createUser
// ---------------------------------------------------------------------------

describe('UsersController.createUser', () => {
  it('responds 201 with { user, temporaryPassword } and emits a user_created audit entry', async () => {
    const created = {
      user: {
        _id: TARGET_ID,
        email: 'new@example.com',
        role: 'investigator',
        firstName: 'New',
        lastName: 'User'
      },
      temporaryPassword: 'TempPass123XYZ45'
    };
    userManagementService.create.mockResolvedValue(created);

    const req = buildReq({
      body: {
        email: 'New@example.com',
        firstName: 'New',
        lastName: 'User',
        role: 'investigator'
      }
    });
    const res = buildRes();

    await usersController.createUser(req, res);

    expect(userManagementService.create).toHaveBeenCalledTimes(1);
    expect(userManagementService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'New@example.com',
        firstName: 'New',
        lastName: 'User',
        role: 'investigator',
        actorId: ACTOR_ID
      })
    );

    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({
      user: created.user,
      temporaryPassword: 'TempPass123XYZ45'
    });

    // Best-effort audit emission for the user_created action.
    expect(auditLogger.log).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ACTOR_ID,
        actionType: 'user_created',
        resourceType: 'user',
        resourceId: TARGET_ID,
        outcome: 'success'
      })
    );
  });

  it('maps EmailExistsError to 409 EMAIL_EXISTS and does NOT emit an audit entry', async () => {
    userManagementService.create.mockRejectedValue(
      new userManagementService.EmailExistsError()
    );

    const req = buildReq({
      body: {
        email: 'dup@example.com',
        firstName: 'Dup',
        lastName: 'User',
        role: 'reviewer'
      }
    });
    const res = buildRes();

    await usersController.createUser(req, res);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'EMAIL_EXISTS' })
    );

    // No audit entry on failure paths — Requirement 5.1 reserves the
    // chain for the success outcome.
    expect(auditLogger.log).not.toHaveBeenCalled();
  });

  it('maps a ValidationError with details to 400 VALIDATION_ERROR', async () => {
    userManagementService.create.mockRejectedValue(
      new userManagementService.ValidationError(
        'email is not a valid email address',
        { field: 'email' }
      )
    );

    const req = buildReq({
      body: {
        email: 'bogus',
        firstName: 'X',
        lastName: 'Y',
        role: 'reviewer'
      }
    });
    const res = buildRes();

    await usersController.createUser(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: { field: 'email' }
      })
    );
  });
});

// ---------------------------------------------------------------------------
// updateUser
// ---------------------------------------------------------------------------

describe('UsersController.updateUser', () => {
  const baseUser = {
    _id: TARGET_ID,
    email: 'existing@example.com',
    role: 'reviewer',
    firstName: 'Old',
    lastName: 'Name',
    isDisabled: false
  };

  it('responds 200 and emits a user_updated audit entry when no isDisabled transition occurs', async () => {
    userManagementService.update.mockResolvedValue({
      user: { ...baseUser, firstName: 'New' },
      disableTransition: null
    });

    const req = buildReq({
      params: { id: TARGET_ID },
      body: { firstName: 'New' }
    });
    const res = buildRes();

    await usersController.updateUser(req, res);

    expect(userManagementService.update).toHaveBeenCalledTimes(1);
    expect(userManagementService.update).toHaveBeenCalledWith(
      TARGET_ID,
      { firstName: 'New' },
      ACTOR_ID
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      user: { ...baseUser, firstName: 'New' }
    });

    expect(auditLogger.log).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ACTOR_ID,
        actionType: 'user_updated',
        resourceType: 'user',
        resourceId: TARGET_ID,
        outcome: 'success'
      })
    );
  });

  it('emits a user_disabled audit entry on a false → true isDisabled transition', async () => {
    userManagementService.update.mockResolvedValue({
      user: { ...baseUser, isDisabled: true },
      disableTransition: 'disable'
    });

    const req = buildReq({
      params: { id: TARGET_ID },
      body: { isDisabled: true }
    });
    const res = buildRes();

    await usersController.updateUser(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(auditLogger.log).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'user_disabled',
        resourceType: 'user',
        resourceId: TARGET_ID
      })
    );
  });

  it('emits a user_enabled audit entry on a true → false isDisabled transition', async () => {
    userManagementService.update.mockResolvedValue({
      user: { ...baseUser, isDisabled: false },
      disableTransition: 'enable'
    });

    const req = buildReq({
      params: { id: TARGET_ID },
      body: { isDisabled: false }
    });
    const res = buildRes();

    await usersController.updateUser(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(auditLogger.log).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'user_enabled',
        resourceType: 'user',
        resourceId: TARGET_ID
      })
    );
  });

  it('maps LastAdminProtectedError to 409 LAST_ADMIN_PROTECTED and does NOT emit an audit entry', async () => {
    userManagementService.update.mockRejectedValue(
      new userManagementService.LastAdminProtectedError()
    );

    const req = buildReq({
      params: { id: TARGET_ID },
      body: { role: 'reviewer' }
    });
    const res = buildRes();

    await usersController.updateUser(req, res);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'LAST_ADMIN_PROTECTED' })
    );
    expect(auditLogger.log).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// resetMfa
// ---------------------------------------------------------------------------

describe('UsersController.resetMfa', () => {
  it('responds 200 with { userId } and emits an mfa_reset audit entry', async () => {
    userManagementService.adminResetMfa.mockResolvedValue({
      userId: TARGET_ID
    });

    const req = buildReq({ params: { id: TARGET_ID } });
    const res = buildRes();

    await usersController.resetMfa(req, res);

    expect(userManagementService.adminResetMfa).toHaveBeenCalledTimes(1);
    expect(userManagementService.adminResetMfa).toHaveBeenCalledWith(
      TARGET_ID,
      ACTOR_ID
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ userId: TARGET_ID });

    expect(auditLogger.log).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ACTOR_ID,
        actionType: 'mfa_reset',
        resourceType: 'user',
        resourceId: TARGET_ID,
        outcome: 'success'
      })
    );
  });
});

// ---------------------------------------------------------------------------
// forcePasswordReset
// ---------------------------------------------------------------------------

describe('UsersController.forcePasswordReset', () => {
  it('responds 200 with { userId } and emits a force_password_reset audit entry', async () => {
    userManagementService.adminForcePasswordReset.mockResolvedValue({
      userId: TARGET_ID
    });

    const req = buildReq({ params: { id: TARGET_ID } });
    const res = buildRes();

    await usersController.forcePasswordReset(req, res);

    expect(userManagementService.adminForcePasswordReset).toHaveBeenCalledTimes(
      1
    );
    expect(userManagementService.adminForcePasswordReset).toHaveBeenCalledWith(
      TARGET_ID,
      ACTOR_ID
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ userId: TARGET_ID });

    expect(auditLogger.log).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ACTOR_ID,
        actionType: 'force_password_reset',
        resourceType: 'user',
        resourceId: TARGET_ID,
        outcome: 'success'
      })
    );
  });
});

// ---------------------------------------------------------------------------
// terminateSessions
// ---------------------------------------------------------------------------

describe('UsersController.terminateSessions', () => {
  it('responds 200 with { revoked } and emits an admin_force_logout audit entry', async () => {
    userManagementService.adminTerminateSessions.mockResolvedValue({
      userId: TARGET_ID,
      revoked: 3
    });

    const req = buildReq({ params: { id: TARGET_ID } });
    const res = buildRes();

    await usersController.terminateSessions(req, res);

    expect(userManagementService.adminTerminateSessions).toHaveBeenCalledTimes(
      1
    );
    expect(userManagementService.adminTerminateSessions).toHaveBeenCalledWith(
      TARGET_ID,
      ACTOR_ID
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ revoked: 3 });

    expect(auditLogger.log).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: ACTOR_ID,
        actionType: 'admin_force_logout',
        resourceType: 'user',
        resourceId: TARGET_ID,
        outcome: 'success',
        details: { revoked: 3 }
      })
    );
  });
});

// ---------------------------------------------------------------------------
// USER_NOT_FOUND across all five mutating routes
// ---------------------------------------------------------------------------

describe('UsersController — USER_NOT_FOUND mapping across mutating routes', () => {
  function makeNotFoundError() {
    return new userManagementService.UserNotFoundError();
  }

  it('updateUser → 404 USER_NOT_FOUND when service rejects', async () => {
    userManagementService.update.mockRejectedValue(makeNotFoundError());

    const req = buildReq({
      params: { id: TARGET_ID },
      body: { firstName: 'X' }
    });
    const res = buildRes();

    await usersController.updateUser(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USER_NOT_FOUND' })
    );
    expect(auditLogger.log).not.toHaveBeenCalled();
  });

  it('resetMfa → 404 USER_NOT_FOUND when service rejects', async () => {
    userManagementService.adminResetMfa.mockRejectedValue(makeNotFoundError());

    const req = buildReq({ params: { id: TARGET_ID } });
    const res = buildRes();

    await usersController.resetMfa(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USER_NOT_FOUND' })
    );
    expect(auditLogger.log).not.toHaveBeenCalled();
  });

  it('forcePasswordReset → 404 USER_NOT_FOUND when service rejects', async () => {
    userManagementService.adminForcePasswordReset.mockRejectedValue(
      makeNotFoundError()
    );

    const req = buildReq({ params: { id: TARGET_ID } });
    const res = buildRes();

    await usersController.forcePasswordReset(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USER_NOT_FOUND' })
    );
    expect(auditLogger.log).not.toHaveBeenCalled();
  });

  it('terminateSessions → 404 USER_NOT_FOUND when service rejects', async () => {
    userManagementService.adminTerminateSessions.mockRejectedValue(
      makeNotFoundError()
    );

    const req = buildReq({ params: { id: TARGET_ID } });
    const res = buildRes();

    await usersController.terminateSessions(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USER_NOT_FOUND' })
    );
    expect(auditLogger.log).not.toHaveBeenCalled();
  });

  // The fifth mutating route is `createUser`. While `createUser` itself
  // does not raise USER_NOT_FOUND in normal operation (the service has
  // no target id to resolve), the controller's error mapper must still
  // honour the 404 code if any future service layer raises it. The test
  // below confirms the mapping is wired and an audit entry is NOT
  // emitted on the failure path.
  it('createUser → 404 USER_NOT_FOUND when service rejects (defensive)', async () => {
    userManagementService.create.mockRejectedValue(makeNotFoundError());

    const req = buildReq({
      body: {
        email: 'x@example.com',
        firstName: 'X',
        lastName: 'Y',
        role: 'reviewer'
      }
    });
    const res = buildRes();

    await usersController.createUser(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USER_NOT_FOUND' })
    );
    expect(auditLogger.log).not.toHaveBeenCalled();
  });
});
