/**
 * SessionInfoService
 *
 * Derives session metadata for the authenticated user: clearance level/label,
 * active backend node identifier, and encryption mode/details. Consumed by
 * the `GET /api/session/info` endpoint (session.controller.js).
 *
 * Requirements: 5.3, 5.4, 5.5, 5.6, 5.7, 5.8
 */

const appConfig = require('../config/app.config');

/**
 * Maps user roles to integer clearance levels (1–5).
 * Unknown roles default to level 1 (Requirement 5.4).
 */
const ROLE_TO_CLEARANCE = {
  viewer: 1,
  analyst: 2,
  investigator: 3,
  reviewer: 4,
  admin: 5
};

/**
 * Maps clearance levels (1–5) to human-readable labels (Requirement 5.5).
 */
const CLEARANCE_LABELS = {
  1: 'RESTRICTED',
  2: 'CONFIDENTIAL',
  3: 'SECRET',
  4: 'TOP SECRET',
  5: 'COSMIC'
};

/**
 * Build the session info payload for the authenticated user.
 *
 * @param {object} user - The authenticated user object (from auth middleware).
 * @param {string} user.role - The user's role string.
 * @returns {{ clearanceLevel: number, clearanceLabel: string, activeNode: string, encryptionMode: string, encryptionDetails: string }}
 */
function getSessionInfo(user) {
  const role = user && user.role ? user.role : '';
  const clearanceLevel = ROLE_TO_CLEARANCE[role] || 1;
  const clearanceLabel = CLEARANCE_LABELS[clearanceLevel];
  const activeNode = appConfig.serverNodeId || 'unknown-node';
  const encryptionMode = appConfig.encryptionMode || 'AES-256';
  const encryptionDetails =
    appConfig.encryptionDetails ||
    'AES-256-GCM, key rotation every 24 hours, FIPS 140-2 compliant';

  return {
    clearanceLevel,
    clearanceLabel,
    activeNode,
    encryptionMode,
    encryptionDetails
  };
}

module.exports = {
  getSessionInfo,
  ROLE_TO_CLEARANCE,
  CLEARANCE_LABELS
};
