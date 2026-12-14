/**
 * Investigation Controller
 * Handles CRUD operations for investigations, team assignment,
 * and evidence association endpoints.
 *
 * Requirements: 4.4, 7.3
 */

const investigationService = require('../services/investigation.service');
const auditLogger = require('../middleware/audit.logger');

/**
 * POST /api/investigations
 * Create a new investigation (investigator/admin only).
 */
const create = async (req, res) => {
  try {
    const { title, description } = req.body;

    const investigation = await investigationService.createInvestigation(
      { title, description },
      req.user.userId
    );

    // Log successful creation
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'create',
        resourceType: 'investigation',
        resourceId: investigation._id.toString(),
        outcome: 'success',
        details: { title: investigation.title }
      });
    } catch (auditError) {
      console.error('Audit log failed (investigation create):', auditError.message);
    }

    return res.status(201).json({ investigation });
  } catch (error) {
    // Log failed creation
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'create',
        resourceType: 'investigation',
        resourceId: null,
        outcome: 'failure',
        details: { reason: error.message }
      });
    } catch (auditError) {
      console.error('Audit log failed (investigation create failure):', auditError.message);
    }

    if (error.code === 'VALIDATION_ERROR') {
      return res.status(400).json({
        error: error.message,
        code: 'VALIDATION_ERROR'
      });
    }

    return res.status(500).json({
      error: 'Failed to create investigation',
      code: 'INTERNAL_ERROR'
    });
  }
};

/**
 * GET /api/investigations
 * List investigations filtered by team membership.
 */
const list = async (req, res) => {
  try {
    const { status, limit, skip } = req.query;

    const options = {};
    if (status) options.status = status;
    if (limit) options.limit = parseInt(limit, 10);
    if (skip) options.skip = parseInt(skip, 10);

    const result = await investigationService.listInvestigations(
      req.user.userId,
      req.user.role,
      options
    );

    return res.status(200).json({
      investigations: result.investigations,
      total: result.total
    });
  } catch (error) {
    return res.status(500).json({
      error: 'Failed to list investigations',
      code: 'INTERNAL_ERROR'
    });
  }
};

/**
 * GET /api/investigations/:id
 * Get investigation with associated evidence.
 */
const getById = async (req, res) => {
  try {
    const { id } = req.params;

    const result = await investigationService.getInvestigationById(
      id,
      req.user.userId,
      req.user.role
    );

    // Log access
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'access',
        resourceType: 'investigation',
        resourceId: id,
        outcome: 'success',
        details: { action: 'view_detail' }
      });
    } catch (auditError) {
      console.error('Audit log failed (investigation access):', auditError.message);
    }

    return res.status(200).json(result);
  } catch (error) {
    if (error.code === 'NOT_FOUND') {
      return res.status(404).json({
        error: error.message,
        code: 'NOT_FOUND'
      });
    }

    if (error.code === 'FORBIDDEN') {
      return res.status(403).json({
        error: error.message,
        code: 'FORBIDDEN'
      });
    }

    if (error.name === 'CastError') {
      return res.status(400).json({
        error: 'Invalid investigation ID format',
        code: 'VALIDATION_ERROR'
      });
    }

    return res.status(500).json({
      error: 'Failed to retrieve investigation',
      code: 'INTERNAL_ERROR'
    });
  }
};

/**
 * PUT /api/investigations/:id
 * Update investigation details/status.
 */
const update = async (req, res) => {
  try {
    const { id } = req.params;
    const updates = req.body;

    const investigation = await investigationService.updateInvestigation(
      id,
      updates,
      req.user.userId,
      req.user.role
    );

    // Log successful update
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'update',
        resourceType: 'investigation',
        resourceId: id,
        outcome: 'success',
        details: { updatedFields: Object.keys(updates) }
      });
    } catch (auditError) {
      console.error('Audit log failed (investigation update):', auditError.message);
    }

    return res.status(200).json({ investigation });
  } catch (error) {
    // Log failed update
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'update',
        resourceType: 'investigation',
        resourceId: req.params.id || null,
        outcome: 'failure',
        details: { reason: error.message }
      });
    } catch (auditError) {
      console.error('Audit log failed (investigation update failure):', auditError.message);
    }

    if (error.code === 'NOT_FOUND') {
      return res.status(404).json({
        error: error.message,
        code: 'NOT_FOUND'
      });
    }

    if (error.code === 'FORBIDDEN') {
      return res.status(403).json({
        error: error.message,
        code: 'FORBIDDEN'
      });
    }

    if (error.code === 'VALIDATION_ERROR') {
      return res.status(400).json({
        error: error.message,
        code: 'VALIDATION_ERROR'
      });
    }

    if (error.name === 'CastError') {
      return res.status(400).json({
        error: 'Invalid investigation ID format',
        code: 'VALIDATION_ERROR'
      });
    }

    return res.status(500).json({
      error: 'Failed to update investigation',
      code: 'INTERNAL_ERROR'
    });
  }
};

/**
 * DELETE /api/investigations/:id
 * Archive investigation (admin only).
 */
const archive = async (req, res) => {
  try {
    const { id } = req.params;

    await investigationService.archiveInvestigation(id);

    // Log successful archive
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'delete',
        resourceType: 'investigation',
        resourceId: id,
        outcome: 'success',
        details: { action: 'archive' }
      });
    } catch (auditError) {
      console.error('Audit log failed (investigation archive):', auditError.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Investigation archived successfully'
    });
  } catch (error) {
    // Log failed archive
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'delete',
        resourceType: 'investigation',
        resourceId: req.params.id || null,
        outcome: 'failure',
        details: { reason: error.message }
      });
    } catch (auditError) {
      console.error('Audit log failed (investigation archive failure):', auditError.message);
    }

    if (error.code === 'NOT_FOUND') {
      return res.status(404).json({
        error: error.message,
        code: 'NOT_FOUND'
      });
    }

    if (error.name === 'CastError') {
      return res.status(400).json({
        error: 'Invalid investigation ID format',
        code: 'VALIDATION_ERROR'
      });
    }

    return res.status(500).json({
      error: 'Failed to archive investigation',
      code: 'INTERNAL_ERROR'
    });
  }
};

/**
 * POST /api/investigations/:id/team
 * Add or remove a team member on an investigation. The same endpoint handles
 * both operations to satisfy the "no new backend route" constraint of
 * Requirement 4.11. The body's optional `action` field selects the operation:
 *
 *   - `action: 'add'` (default)    → assign the supplied userId to the team
 *   - `action: 'remove'`           → remove the supplied userId from the team
 */
const assignTeamMember = async (req, res) => {
  try {
    const { id } = req.params;
    const { userId: targetUserId, role: memberRole, action } = req.body;

    if (!targetUserId) {
      return res.status(400).json({
        error: 'userId is required',
        code: 'VALIDATION_ERROR'
      });
    }

    const op = action === 'remove' ? 'remove' : 'add';

    const investigation = op === 'remove'
      ? await investigationService.removeTeamMember(
          id,
          targetUserId,
          req.user.userId,
          req.user.role
        )
      : await investigationService.assignTeamMember(
          id,
          targetUserId,
          req.user.userId,
          req.user.role
        );

    // Log successful team assignment / removal
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'update',
        resourceType: 'investigation',
        resourceId: id,
        outcome: 'success',
        details: {
          action: op === 'remove' ? 'remove_team_member' : 'assign_team_member',
          targetUserId,
          memberRole: memberRole || 'member'
        }
      });
    } catch (auditError) {
      console.error('Audit log failed (team membership change):', auditError.message);
    }

    return res.status(200).json({
      success: true,
      message: op === 'remove'
        ? 'Team member removed successfully'
        : 'Team member assigned successfully',
      investigation
    });
  } catch (error) {
    // Log failed team membership change
    try {
      await auditLogger.log({
        userId: req.user.userId.toString(),
        actionType: 'update',
        resourceType: 'investigation',
        resourceId: req.params.id || null,
        outcome: 'failure',
        details: {
          action: req.body && req.body.action === 'remove'
            ? 'remove_team_member'
            : 'assign_team_member',
          reason: error.message
        }
      });
    } catch (auditError) {
      console.error('Audit log failed (team membership change failure):', auditError.message);
    }

    if (error.code === 'NOT_FOUND') {
      return res.status(404).json({
        error: error.message,
        code: 'NOT_FOUND'
      });
    }

    if (error.code === 'FORBIDDEN') {
      return res.status(403).json({
        error: error.message,
        code: 'FORBIDDEN'
      });
    }

    if (error.code === 'CONFLICT') {
      return res.status(409).json({
        error: error.message,
        code: 'CONFLICT'
      });
    }

    if (error.name === 'CastError') {
      return res.status(400).json({
        error: 'Invalid ID format',
        code: 'VALIDATION_ERROR'
      });
    }

    return res.status(500).json({
      error: 'Failed to assign team member',
      code: 'INTERNAL_ERROR'
    });
  }
};

module.exports = {
  create,
  list,
  getById,
  update,
  archive,
  assignTeamMember
};
