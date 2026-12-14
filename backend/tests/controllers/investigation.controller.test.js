/**
 * Unit tests for InvestigationController
 * Tests create, list, getById, update, archive, and assignTeamMember endpoints.
 */

const { create, list, getById, update, archive, assignTeamMember } = require('../../src/controllers/investigation.controller');
const investigationService = require('../../src/services/investigation.service');
const auditLogger = require('../../src/middleware/audit.logger');

// Mock dependencies
jest.mock('../../src/services/investigation.service');
jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn().mockResolvedValue({})
}));

describe('InvestigationController', () => {
  let req, res;

  beforeEach(() => {
    req = {
      body: {},
      params: {},
      query: {},
      user: { userId: 'user123', role: 'investigator', email: 'test@example.com' }
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    jest.clearAllMocks();
  });

  describe('create', () => {
    it('should create an investigation and return 201', async () => {
      const mockInvestigation = {
        _id: 'inv123',
        title: 'Test Case',
        description: 'A test investigation',
        status: 'open',
        createdBy: { email: 'test@example.com', firstName: 'Test', lastName: 'User' },
        teamMembers: ['user123']
      };

      investigationService.createInvestigation.mockResolvedValue(mockInvestigation);
      req.body = { title: 'Test Case', description: 'A test investigation' };

      await create(req, res);

      expect(investigationService.createInvestigation).toHaveBeenCalledWith(
        { title: 'Test Case', description: 'A test investigation' },
        'user123'
      );
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({ investigation: mockInvestigation });
    });

    it('should return 400 for validation errors', async () => {
      const error = new Error('Title is required');
      error.code = 'VALIDATION_ERROR';
      investigationService.createInvestigation.mockRejectedValue(error);
      req.body = { title: '' };

      await create(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 500 for internal errors', async () => {
      investigationService.createInvestigation.mockRejectedValue(new Error('DB error'));
      req.body = { title: 'Test' };

      await create(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'INTERNAL_ERROR' })
      );
    });

    it('should log creation to audit trail', async () => {
      const mockInvestigation = { _id: 'inv123', title: 'Test Case' };
      investigationService.createInvestigation.mockResolvedValue(mockInvestigation);
      req.body = { title: 'Test Case' };

      await create(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user123',
          actionType: 'create',
          resourceType: 'investigation',
          resourceId: 'inv123',
          outcome: 'success'
        })
      );
    });
  });

  describe('list', () => {
    it('should return investigations list with 200', async () => {
      const mockResult = {
        investigations: [{ _id: 'inv1', title: 'Case 1' }],
        total: 1
      };
      investigationService.listInvestigations.mockResolvedValue(mockResult);

      await list(req, res);

      expect(investigationService.listInvestigations).toHaveBeenCalledWith(
        'user123', 'investigator', {}
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        investigations: mockResult.investigations,
        total: 1
      });
    });

    it('should pass query parameters as options', async () => {
      req.query = { status: 'open', limit: '10', skip: '5' };
      investigationService.listInvestigations.mockResolvedValue({ investigations: [], total: 0 });

      await list(req, res);

      expect(investigationService.listInvestigations).toHaveBeenCalledWith(
        'user123', 'investigator', { status: 'open', limit: 10, skip: 5 }
      );
    });

    it('should return 500 on internal error', async () => {
      investigationService.listInvestigations.mockRejectedValue(new Error('DB error'));

      await list(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  });

  describe('getById', () => {
    it('should return investigation with evidence on 200', async () => {
      const mockResult = {
        investigation: { _id: 'inv123', title: 'Case 1' },
        evidence: [{ _id: 'ev1', originalFilename: 'file.pdf' }]
      };
      investigationService.getInvestigationById.mockResolvedValue(mockResult);
      req.params = { id: 'inv123' };

      await getById(req, res);

      expect(investigationService.getInvestigationById).toHaveBeenCalledWith(
        'inv123', 'user123', 'investigator'
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockResult);
    });

    it('should return 404 when investigation not found', async () => {
      const error = new Error('Investigation not found');
      error.code = 'NOT_FOUND';
      investigationService.getInvestigationById.mockRejectedValue(error);
      req.params = { id: 'nonexistent' };

      await getById(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('should return 403 when access denied', async () => {
      const error = new Error('Access denied');
      error.code = 'FORBIDDEN';
      investigationService.getInvestigationById.mockRejectedValue(error);
      req.params = { id: 'inv123' };

      await getById(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('should return 400 for invalid ID format', async () => {
      const error = new Error('Cast error');
      error.name = 'CastError';
      investigationService.getInvestigationById.mockRejectedValue(error);
      req.params = { id: 'invalid-id' };

      await getById(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });
  });

  describe('update', () => {
    it('should update investigation and return 200', async () => {
      const mockInvestigation = { _id: 'inv123', title: 'Updated Title', status: 'in-progress' };
      investigationService.updateInvestigation.mockResolvedValue(mockInvestigation);
      req.params = { id: 'inv123' };
      req.body = { title: 'Updated Title', status: 'in-progress' };

      await update(req, res);

      expect(investigationService.updateInvestigation).toHaveBeenCalledWith(
        'inv123', { title: 'Updated Title', status: 'in-progress' }, 'user123', 'investigator'
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ investigation: mockInvestigation });
    });

    it('should return 404 when investigation not found', async () => {
      const error = new Error('Investigation not found');
      error.code = 'NOT_FOUND';
      investigationService.updateInvestigation.mockRejectedValue(error);
      req.params = { id: 'nonexistent' };
      req.body = { title: 'New Title' };

      await update(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('should return 403 when access denied', async () => {
      const error = new Error('Access denied');
      error.code = 'FORBIDDEN';
      investigationService.updateInvestigation.mockRejectedValue(error);
      req.params = { id: 'inv123' };
      req.body = { title: 'New Title' };

      await update(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('should return 400 for validation errors', async () => {
      const error = new Error('Title cannot be empty');
      error.code = 'VALIDATION_ERROR';
      investigationService.updateInvestigation.mockRejectedValue(error);
      req.params = { id: 'inv123' };
      req.body = { title: '' };

      await update(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('should log update to audit trail', async () => {
      investigationService.updateInvestigation.mockResolvedValue({ _id: 'inv123' });
      req.params = { id: 'inv123' };
      req.body = { status: 'closed' };

      await update(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'update',
          resourceType: 'investigation',
          outcome: 'success'
        })
      );
    });
  });

  describe('archive', () => {
    it('should archive investigation and return 200', async () => {
      investigationService.archiveInvestigation.mockResolvedValue({ _id: 'inv123', status: 'archived' });
      req.params = { id: 'inv123' };

      await archive(req, res);

      expect(investigationService.archiveInvestigation).toHaveBeenCalledWith('inv123');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: true })
      );
    });

    it('should return 404 when investigation not found', async () => {
      const error = new Error('Investigation not found');
      error.code = 'NOT_FOUND';
      investigationService.archiveInvestigation.mockRejectedValue(error);
      req.params = { id: 'nonexistent' };

      await archive(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('should log archive to audit trail', async () => {
      investigationService.archiveInvestigation.mockResolvedValue({ _id: 'inv123' });
      req.params = { id: 'inv123' };

      await archive(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'delete',
          resourceType: 'investigation',
          outcome: 'success',
          details: expect.objectContaining({ action: 'archive' })
        })
      );
    });
  });

  describe('assignTeamMember', () => {
    it('should assign team member and return 200', async () => {
      const mockInvestigation = {
        _id: 'inv123',
        teamMembers: [
          { email: 'test@example.com', firstName: 'Test', lastName: 'User' },
          { email: 'new@example.com', firstName: 'New', lastName: 'Member' }
        ]
      };
      investigationService.assignTeamMember.mockResolvedValue(mockInvestigation);
      req.params = { id: 'inv123' };
      req.body = { userId: 'newuser456', role: 'investigator' };

      await assignTeamMember(req, res);

      expect(investigationService.assignTeamMember).toHaveBeenCalledWith(
        'inv123', 'newuser456', 'user123', 'investigator'
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: true })
      );
    });

    it('should return 400 if userId is missing', async () => {
      req.params = { id: 'inv123' };
      req.body = { role: 'investigator' };

      await assignTeamMember(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      );
    });

    it('should return 404 when investigation not found', async () => {
      const error = new Error('Investigation not found');
      error.code = 'NOT_FOUND';
      investigationService.assignTeamMember.mockRejectedValue(error);
      req.params = { id: 'nonexistent' };
      req.body = { userId: 'user456' };

      await assignTeamMember(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('should return 404 when target user not found', async () => {
      const error = new Error('User not found');
      error.code = 'NOT_FOUND';
      investigationService.assignTeamMember.mockRejectedValue(error);
      req.params = { id: 'inv123' };
      req.body = { userId: 'nonexistent' };

      await assignTeamMember(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('should return 409 when user is already a team member', async () => {
      const error = new Error('User is already a team member');
      error.code = 'CONFLICT';
      investigationService.assignTeamMember.mockRejectedValue(error);
      req.params = { id: 'inv123' };
      req.body = { userId: 'user123' };

      await assignTeamMember(req, res);

      expect(res.status).toHaveBeenCalledWith(409);
    });

    it('should return 403 when access denied', async () => {
      const error = new Error('Access denied');
      error.code = 'FORBIDDEN';
      investigationService.assignTeamMember.mockRejectedValue(error);
      req.params = { id: 'inv123' };
      req.body = { userId: 'user456' };

      await assignTeamMember(req, res);

      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('should log team assignment to audit trail', async () => {
      investigationService.assignTeamMember.mockResolvedValue({ _id: 'inv123' });
      req.params = { id: 'inv123' };
      req.body = { userId: 'user456', role: 'reviewer' };

      await assignTeamMember(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'update',
          resourceType: 'investigation',
          outcome: 'success',
          details: expect.objectContaining({
            action: 'assign_team_member',
            targetUserId: 'user456'
          })
        })
      );
    });

    it('should remove a team member when action is "remove"', async () => {
      const mockInvestigation = {
        _id: 'inv123',
        teamMembers: [
          { email: 'creator@example.com', firstName: 'Creator', lastName: 'User' }
        ]
      };
      investigationService.removeTeamMember.mockResolvedValue(mockInvestigation);
      req.params = { id: 'inv123' };
      req.body = { userId: 'member456', action: 'remove' };

      await assignTeamMember(req, res);

      expect(investigationService.removeTeamMember).toHaveBeenCalledWith(
        'inv123', 'member456', 'user123', 'investigator'
      );
      expect(investigationService.assignTeamMember).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ success: true })
      );
    });

    it('should log remove_team_member to audit trail when action is "remove"', async () => {
      investigationService.removeTeamMember.mockResolvedValue({ _id: 'inv123' });
      req.params = { id: 'inv123' };
      req.body = { userId: 'member456', action: 'remove' };

      await assignTeamMember(req, res);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actionType: 'update',
          resourceType: 'investigation',
          outcome: 'success',
          details: expect.objectContaining({
            action: 'remove_team_member',
            targetUserId: 'member456'
          })
        })
      );
    });

    it('should return 409 when removing the investigation creator', async () => {
      const error = new Error('Cannot remove the investigation creator from the team');
      error.code = 'CONFLICT';
      investigationService.removeTeamMember.mockRejectedValue(error);
      req.params = { id: 'inv123' };
      req.body = { userId: 'creator123', action: 'remove' };

      await assignTeamMember(req, res);

      expect(res.status).toHaveBeenCalledWith(409);
    });

    it('should return 404 when removing a user that is not a team member', async () => {
      const error = new Error('User is not a team member of this investigation');
      error.code = 'NOT_FOUND';
      investigationService.removeTeamMember.mockRejectedValue(error);
      req.params = { id: 'inv123' };
      req.body = { userId: 'stranger789', action: 'remove' };

      await assignTeamMember(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
    });
  });
});
