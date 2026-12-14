/**
 * Unit tests for Session Controller — GET /api/session/info
 *
 * Tests role-to-clearance mapping, env-var fallback for serverNodeId,
 * latency budget (smoke check), and response shape.
 *
 * Requirements: 5.2, 5.4, 5.5, 5.6, 5.9
 */

const { getInfo } = require('../../src/controllers/session.controller');
const sessionInfoService = require('../../src/services/sessionInfo.service');
const appConfig = require('../../src/config/app.config');

describe('SessionController — GET /api/session/info', () => {
  let req, res, next;

  beforeEach(() => {
    req = { user: { userId: 'user-abc', role: 'viewer' } };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
    next = jest.fn();
  });

  // ─── Requirement 5.4: Role-to-clearance mapping ───────────────────────────

  describe('role-to-clearance mapping (Requirement 5.4)', () => {
    const roleMappings = [
      { role: 'viewer', expectedLevel: 1, expectedLabel: 'RESTRICTED' },
      { role: 'analyst', expectedLevel: 2, expectedLabel: 'CONFIDENTIAL' },
      { role: 'investigator', expectedLevel: 3, expectedLabel: 'SECRET' },
      { role: 'reviewer', expectedLevel: 4, expectedLabel: 'TOP SECRET' },
      { role: 'admin', expectedLevel: 5, expectedLabel: 'COSMIC' }
    ];

    roleMappings.forEach(({ role, expectedLevel, expectedLabel }) => {
      it(`should map role "${role}" to clearanceLevel ${expectedLevel} and label "${expectedLabel}"`, () => {
        req.user.role = role;

        getInfo(req, res, next);

        expect(res.status).toHaveBeenCalledWith(200);
        const body = res.json.mock.calls[0][0];
        expect(body.clearanceLevel).toBe(expectedLevel);
        expect(body.clearanceLabel).toBe(expectedLabel);
      });
    });

    it('should default unknown role to clearanceLevel 1 and label "RESTRICTED"', () => {
      req.user.role = 'unknown_role';

      getInfo(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      const body = res.json.mock.calls[0][0];
      expect(body.clearanceLevel).toBe(1);
      expect(body.clearanceLabel).toBe('RESTRICTED');
    });

    it('should default empty string role to clearanceLevel 1', () => {
      req.user.role = '';

      getInfo(req, res, next);

      const body = res.json.mock.calls[0][0];
      expect(body.clearanceLevel).toBe(1);
      expect(body.clearanceLabel).toBe('RESTRICTED');
    });

    it('should default undefined role to clearanceLevel 1', () => {
      req.user = { userId: 'user-abc' }; // no role property

      getInfo(req, res, next);

      const body = res.json.mock.calls[0][0];
      expect(body.clearanceLevel).toBe(1);
      expect(body.clearanceLabel).toBe('RESTRICTED');
    });
  });

  // ─── Requirement 5.5: Clearance label mapping ────────────────────────────

  describe('clearance label mapping (Requirement 5.5)', () => {
    it('should return labels between 1 and 32 characters', () => {
      const roles = ['viewer', 'analyst', 'investigator', 'reviewer', 'admin'];
      roles.forEach((role) => {
        req.user.role = role;
        getInfo(req, res, next);
        const body = res.json.mock.calls[res.json.mock.calls.length - 1][0];
        expect(body.clearanceLabel.length).toBeGreaterThanOrEqual(1);
        expect(body.clearanceLabel.length).toBeLessThanOrEqual(32);
      });
    });
  });

  // ─── Requirement 5.6: activeNode / serverNodeId fallback ──────────────────

  describe('activeNode / serverNodeId env-var fallback (Requirement 5.6)', () => {
    const originalServerNodeId = appConfig.serverNodeId;

    afterEach(() => {
      appConfig.serverNodeId = originalServerNodeId;
    });

    it('should use appConfig.serverNodeId as activeNode', () => {
      appConfig.serverNodeId = 'node-alpha-01';
      req.user.role = 'admin';

      getInfo(req, res, next);

      const body = res.json.mock.calls[0][0];
      expect(body.activeNode).toBe('node-alpha-01');
    });

    it('should fall back to "unknown-node" when serverNodeId is empty', () => {
      appConfig.serverNodeId = '';
      req.user.role = 'viewer';

      getInfo(req, res, next);

      const body = res.json.mock.calls[0][0];
      expect(body.activeNode).toBe('unknown-node');
    });

    it('should fall back to "unknown-node" when serverNodeId is null', () => {
      appConfig.serverNodeId = null;
      req.user.role = 'viewer';

      getInfo(req, res, next);

      const body = res.json.mock.calls[0][0];
      expect(body.activeNode).toBe('unknown-node');
    });

    it('should return activeNode as a string between 1 and 64 characters', () => {
      appConfig.serverNodeId = 'ev-production-node-03';
      req.user.role = 'analyst';

      getInfo(req, res, next);

      const body = res.json.mock.calls[0][0];
      expect(typeof body.activeNode).toBe('string');
      expect(body.activeNode.length).toBeGreaterThanOrEqual(1);
      expect(body.activeNode.length).toBeLessThanOrEqual(64);
    });
  });

  // ─── Requirement 5.2: Authentication required (response shape) ────────────

  describe('response shape (Requirement 5.2, 5.3)', () => {
    it('should return HTTP 200 with all required fields present and non-null', () => {
      req.user.role = 'investigator';

      getInfo(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      const body = res.json.mock.calls[0][0];
      expect(body).toHaveProperty('clearanceLevel');
      expect(body).toHaveProperty('clearanceLabel');
      expect(body).toHaveProperty('activeNode');
      expect(body).toHaveProperty('encryptionMode');
      expect(body).toHaveProperty('encryptionDetails');

      // All fields are non-null
      expect(body.clearanceLevel).not.toBeNull();
      expect(body.clearanceLabel).not.toBeNull();
      expect(body.activeNode).not.toBeNull();
      expect(body.encryptionMode).not.toBeNull();
      expect(body.encryptionDetails).not.toBeNull();
    });

    it('should return clearanceLevel as an integer between 1 and 5', () => {
      req.user.role = 'admin';

      getInfo(req, res, next);

      const body = res.json.mock.calls[0][0];
      expect(Number.isInteger(body.clearanceLevel)).toBe(true);
      expect(body.clearanceLevel).toBeGreaterThanOrEqual(1);
      expect(body.clearanceLevel).toBeLessThanOrEqual(5);
    });

    it('should return encryptionMode as one of AES-256 or AES-128', () => {
      req.user.role = 'viewer';

      getInfo(req, res, next);

      const body = res.json.mock.calls[0][0];
      expect(['AES-256', 'AES-128']).toContain(body.encryptionMode);
    });

    it('should return encryptionDetails as a non-empty string up to 256 characters', () => {
      req.user.role = 'viewer';

      getInfo(req, res, next);

      const body = res.json.mock.calls[0][0];
      expect(typeof body.encryptionDetails).toBe('string');
      expect(body.encryptionDetails.length).toBeGreaterThanOrEqual(1);
      expect(body.encryptionDetails.length).toBeLessThanOrEqual(256);
    });
  });

  // ─── Requirement 5.9: Latency budget (smoke check) ────────────────────────

  describe('latency budget (Requirement 5.9)', () => {
    it('should respond within 500ms', () => {
      req.user.role = 'admin';

      const start = Date.now();
      getInfo(req, res, next);
      const elapsed = Date.now() - start;

      expect(elapsed).toBeLessThan(500);
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  // ─── Error handling ────────────────────────────────────────────────────────

  describe('error handling', () => {
    it('should call next(err) when the service throws', () => {
      // Temporarily break the service
      const originalGetSessionInfo = sessionInfoService.getSessionInfo;
      sessionInfoService.getSessionInfo = () => {
        throw new Error('Service failure');
      };

      getInfo(req, res, next);

      expect(next).toHaveBeenCalledWith(expect.any(Error));
      expect(next.mock.calls[0][0].message).toBe('Service failure');

      // Restore
      sessionInfoService.getSessionInfo = originalGetSessionInfo;
    });
  });
});
