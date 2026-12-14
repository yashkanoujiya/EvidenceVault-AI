/**
 * Session Info Controller — GET /api/session/info
 *
 * Returns the clearance level, label, active node, encryption mode, and
 * encryption details for the authenticated user. Read-only and stateless;
 * no audit entry is written for this endpoint (Requirement 5.9 — only
 * mutation endpoints go through withAudit).
 *
 * Requirements: 5.1, 5.2, 5.3, 5.9
 */

const sessionInfoService = require('../services/sessionInfo.service');

/**
 * GET /api/session/info
 * Derives session metadata from the authenticated user's role.
 * Auth middleware guarantees req.user is present with { userId, role }.
 */
function getInfo(req, res, next) {
  try {
    const info = sessionInfoService.getSessionInfo(req.user);
    res.status(200).json(info);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getInfo
};
