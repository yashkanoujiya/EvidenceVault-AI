/**
 * Unit tests for SessionInfoService
 * Tests role-to-clearance mappings, clearance labels, and getSessionInfo output.
 *
 * Requirements: 5.3, 5.4, 5.5
 */

const {
  getSessionInfo,
  ROLE_TO_CLEARANCE,
  CLEARANCE_LABELS
} = require('../../src/services/sessionInfo.service');

jest.mock('../../src/config/app.config', () => ({
  serverNodeId: 'test-node-alpha',
  encryptionMode: 'AES-256',
  encryptionDetails: 'AES-256-GCM, key rotation every 24 hours, FIPS 140-2 compliant'
}));

describe('SessionInfoService', () => {
  describe('ROLE_TO_CLEARANCE mapping', () => {
    it('maps viewer to clearance level 1', () => {
      expect(ROLE_TO_CLEARANCE.viewer).toBe(1);
    });

    it('maps analyst to clearance level 2', () => {
      expect(ROLE_TO_CLEARANCE.analyst).toBe(2);
    });

    it('maps investigator to clearance level 3', () => {
      expect(ROLE_TO_CLEARANCE.investigator).toBe(3);
    });

    it('maps reviewer to clearance level 4', () => {
      expect(ROLE_TO_CLEARANCE.reviewer).toBe(4);
    });

    it('maps admin to clearance level 5', () => {
      expect(ROLE_TO_CLEARANCE.admin).toBe(5);
    });
  });

  describe('CLEARANCE_LABELS mapping', () => {
    it('maps level 1 to RESTRICTED', () => {
      expect(CLEARANCE_LABELS[1]).toBe('RESTRICTED');
    });

    it('maps level 2 to CONFIDENTIAL', () => {
      expect(CLEARANCE_LABELS[2]).toBe('CONFIDENTIAL');
    });

    it('maps level 3 to SECRET', () => {
      expect(CLEARANCE_LABELS[3]).toBe('SECRET');
    });

    it('maps level 4 to TOP SECRET', () => {
      expect(CLEARANCE_LABELS[4]).toBe('TOP SECRET');
    });

    it('maps level 5 to COSMIC', () => {
      expect(CLEARANCE_LABELS[5]).toBe('COSMIC');
    });
  });

  describe('getSessionInfo', () => {
    it('returns correct info for viewer role', () => {
      const result = getSessionInfo({ role: 'viewer' });
      expect(result).toEqual({
        clearanceLevel: 1,
        clearanceLabel: 'RESTRICTED',
        activeNode: 'test-node-alpha',
        encryptionMode: 'AES-256',
        encryptionDetails: 'AES-256-GCM, key rotation every 24 hours, FIPS 140-2 compliant'
      });
    });

    it('returns correct info for analyst role', () => {
      const result = getSessionInfo({ role: 'analyst' });
      expect(result.clearanceLevel).toBe(2);
      expect(result.clearanceLabel).toBe('CONFIDENTIAL');
    });

    it('returns correct info for investigator role', () => {
      const result = getSessionInfo({ role: 'investigator' });
      expect(result.clearanceLevel).toBe(3);
      expect(result.clearanceLabel).toBe('SECRET');
    });

    it('returns correct info for reviewer role', () => {
      const result = getSessionInfo({ role: 'reviewer' });
      expect(result.clearanceLevel).toBe(4);
      expect(result.clearanceLabel).toBe('TOP SECRET');
    });

    it('returns correct info for admin role', () => {
      const result = getSessionInfo({ role: 'admin' });
      expect(result.clearanceLevel).toBe(5);
      expect(result.clearanceLabel).toBe('COSMIC');
    });

    it('defaults unknown roles to clearance level 1 (RESTRICTED)', () => {
      const result = getSessionInfo({ role: 'unknown_role' });
      expect(result.clearanceLevel).toBe(1);
      expect(result.clearanceLabel).toBe('RESTRICTED');
    });

    it('defaults empty role to clearance level 1', () => {
      const result = getSessionInfo({ role: '' });
      expect(result.clearanceLevel).toBe(1);
      expect(result.clearanceLabel).toBe('RESTRICTED');
    });

    it('defaults null user to clearance level 1', () => {
      const result = getSessionInfo(null);
      expect(result.clearanceLevel).toBe(1);
      expect(result.clearanceLabel).toBe('RESTRICTED');
    });

    it('defaults undefined user to clearance level 1', () => {
      const result = getSessionInfo(undefined);
      expect(result.clearanceLevel).toBe(1);
      expect(result.clearanceLabel).toBe('RESTRICTED');
    });

    it('defaults user without role property to clearance level 1', () => {
      const result = getSessionInfo({});
      expect(result.clearanceLevel).toBe(1);
      expect(result.clearanceLabel).toBe('RESTRICTED');
    });

    it('returns activeNode from appConfig.serverNodeId', () => {
      const result = getSessionInfo({ role: 'admin' });
      expect(result.activeNode).toBe('test-node-alpha');
    });

    it('returns encryptionMode from appConfig', () => {
      const result = getSessionInfo({ role: 'admin' });
      expect(result.encryptionMode).toBe('AES-256');
    });

    it('returns encryptionDetails from appConfig', () => {
      const result = getSessionInfo({ role: 'admin' });
      expect(result.encryptionDetails).toBe(
        'AES-256-GCM, key rotation every 24 hours, FIPS 140-2 compliant'
      );
    });

    it('returns all five required fields', () => {
      const result = getSessionInfo({ role: 'viewer' });
      expect(result).toHaveProperty('clearanceLevel');
      expect(result).toHaveProperty('clearanceLabel');
      expect(result).toHaveProperty('activeNode');
      expect(result).toHaveProperty('encryptionMode');
      expect(result).toHaveProperty('encryptionDetails');
    });

    it('returns non-null values for all fields', () => {
      const result = getSessionInfo({ role: 'viewer' });
      expect(result.clearanceLevel).not.toBeNull();
      expect(result.clearanceLabel).not.toBeNull();
      expect(result.activeNode).not.toBeNull();
      expect(result.encryptionMode).not.toBeNull();
      expect(result.encryptionDetails).not.toBeNull();
    });
  });
});
