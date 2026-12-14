/**
 * Unit tests for AuditLog model
 * Tests schema validation, defaults, enum constraints, and indexes.
 */

const mongoose = require('mongoose');

// Mock mongoose.model to capture the schema
let capturedSchema;

jest.mock('mongoose', () => {
  const actualMongoose = jest.requireActual('mongoose');
  return {
    ...actualMongoose,
    Schema: class MockSchema extends actualMongoose.Schema {
      constructor(definition, options) {
        super(definition, options);
      }
    },
    model: jest.fn((name, schema) => {
      capturedSchema = schema;
      return actualMongoose.model(name, schema);
    })
  };
});

// Clear any cached models before requiring AuditLog
beforeAll(() => {
  if (mongoose.connection && mongoose.connection.models) {
    delete mongoose.connection.models['AuditLog'];
  }
  if (mongoose.models) {
    delete mongoose.models['AuditLog'];
  }
});

const AuditLog = require('../../src/models/AuditLog');

describe('AuditLog Model', () => {
  describe('Schema definition', () => {
    it('should have all required fields defined', () => {
      const schemaPaths = capturedSchema.paths;
      expect(schemaPaths.userId).toBeDefined();
      expect(schemaPaths.actionType).toBeDefined();
      expect(schemaPaths.resourceType).toBeDefined();
      expect(schemaPaths.resourceId).toBeDefined();
      expect(schemaPaths.outcome).toBeDefined();
      expect(schemaPaths.details).toBeDefined();
      expect(schemaPaths.timestamp).toBeDefined();
    });

    it('should require userId field', () => {
      expect(capturedSchema.paths.userId.isRequired).toBeTruthy();
    });

    it('should require actionType field', () => {
      expect(capturedSchema.paths.actionType.isRequired).toBeTruthy();
    });

    it('should require resourceType field', () => {
      expect(capturedSchema.paths.resourceType.isRequired).toBeTruthy();
    });

    it('should require outcome field', () => {
      expect(capturedSchema.paths.outcome.isRequired).toBeTruthy();
    });

    it('should require timestamp field', () => {
      expect(capturedSchema.paths.timestamp.isRequired).toBeTruthy();
    });

    it('should set userId as ObjectId ref to User', () => {
      const userIdOptions = capturedSchema.paths.userId.options;
      expect(userIdOptions.type).toBe(mongoose.Schema.Types.ObjectId);
      expect(userIdOptions.ref).toBe('User');
    });

    it('should set resourceId as ObjectId with null default', () => {
      const resourceIdOptions = capturedSchema.paths.resourceId;
      expect(resourceIdOptions.defaultValue).toBe(null);
    });

    it('should default details to empty object', () => {
      const detailsDefault = capturedSchema.paths.details.defaultValue;
      // Mongoose stores object defaults as functions to avoid shared references
      const defaultValue = typeof detailsDefault === 'function' ? detailsDefault() : detailsDefault;
      expect(defaultValue).toEqual({});
    });

    it('should default timestamp to Date.now', () => {
      expect(capturedSchema.paths.timestamp.defaultValue).toBe(Date.now);
    });
  });

  describe('Enum validation', () => {
    const validActionTypes = [
      // Pre-existing action types
      'create', 'update', 'upload', 'encrypt', 'hash', 'store', 'analyze',
      'register', 'verify', 'access', 'download', 'delete',
      'login', 'logout', 'login_failed', 'account_locked',
      'report_generated', 'user_created', 'role_changed',
      'unauthorized_access',
      // Auth-onboarding-completion: password recovery
      'password_reset_requested', 'password_reset_completed', 'password_reset_failed',
      // Auth-onboarding-completion: MFA lifecycle
      'mfa_enrolled', 'mfa_activated', 'mfa_verified', 'mfa_disabled', 'mfa_reset',
      // Auth-onboarding-completion: session lifecycle
      'logout_all', 'admin_force_logout',
      // Auth-onboarding-completion: user management
      'user_updated', 'user_disabled', 'user_enabled', 'force_password_reset',
      // Interactive-header-controls: notifications
      'notification_marked_read', 'notification_marked_all_read'
    ];

    const validResourceTypes = ['evidence', 'investigation', 'user', 'report', 'system', 'notification'];
    const validOutcomes = ['success', 'failure'];

    it('should have correct actionType enum values', () => {
      expect(capturedSchema.paths.actionType.enumValues).toEqual(validActionTypes);
    });

    it('should have correct resourceType enum values', () => {
      expect(capturedSchema.paths.resourceType.enumValues).toEqual(validResourceTypes);
    });

    it('should have correct outcome enum values', () => {
      expect(capturedSchema.paths.outcome.enumValues).toEqual(validOutcomes);
    });

    it('should accept all valid actionType values', () => {
      validActionTypes.forEach(actionType => {
        const entry = new AuditLog({
          userId: new mongoose.Types.ObjectId(),
          actionType,
          resourceType: 'system',
          outcome: 'success'
        });
        const validationError = entry.validateSync();
        expect(validationError).toBeUndefined();
      });
    });

    it('should reject invalid actionType values', () => {
      const entry = new AuditLog({
        userId: new mongoose.Types.ObjectId(),
        actionType: 'invalid_action',
        resourceType: 'system',
        outcome: 'success'
      });
      const validationError = entry.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.actionType).toBeDefined();
    });

    it('should reject actionType values outside the permitted union', () => {
      // Sample a few clearly out-of-enum strings to confirm Mongoose rejects writes
      // whose actionType is not in the union of pre-existing and newly permitted values.
      const outOfUnion = [
        'password_changed',          // plausible but not permitted
        'mfa_enabled',               // close to mfa_enrolled, but not in the union
        'session_terminated',        // plausible but not permitted
        'admin_action',              // generic, not permitted
        '',                          // empty string
        'PASSWORD_RESET_REQUESTED',  // case-sensitive enum
        'unknown'
      ];
      outOfUnion.forEach(actionType => {
        const entry = new AuditLog({
          userId: new mongoose.Types.ObjectId(),
          actionType,
          resourceType: 'user',
          outcome: 'success'
        });
        const validationError = entry.validateSync();
        expect(validationError).toBeDefined();
        expect(validationError.errors.actionType).toBeDefined();
      });
    });

    it('should accept all valid resourceType values', () => {
      validResourceTypes.forEach(resourceType => {
        const entry = new AuditLog({
          userId: new mongoose.Types.ObjectId(),
          actionType: 'login',
          resourceType,
          outcome: 'success'
        });
        const validationError = entry.validateSync();
        expect(validationError).toBeUndefined();
      });
    });

    it('should reject invalid resourceType values', () => {
      const entry = new AuditLog({
        userId: new mongoose.Types.ObjectId(),
        actionType: 'login',
        resourceType: 'invalid_resource',
        outcome: 'success'
      });
      const validationError = entry.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.resourceType).toBeDefined();
    });

    it('should accept all valid outcome values', () => {
      validOutcomes.forEach(outcome => {
        const entry = new AuditLog({
          userId: new mongoose.Types.ObjectId(),
          actionType: 'login',
          resourceType: 'system',
          outcome
        });
        const validationError = entry.validateSync();
        expect(validationError).toBeUndefined();
      });
    });

    it('should reject invalid outcome values', () => {
      const entry = new AuditLog({
        userId: new mongoose.Types.ObjectId(),
        actionType: 'login',
        resourceType: 'system',
        outcome: 'partial'
      });
      const validationError = entry.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.outcome).toBeDefined();
    });
  });

  describe('Validation', () => {
    it('should fail validation without required fields', () => {
      const entry = new AuditLog({});
      const validationError = entry.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.userId).toBeDefined();
      expect(validationError.errors.actionType).toBeDefined();
      expect(validationError.errors.resourceType).toBeDefined();
      expect(validationError.errors.outcome).toBeDefined();
    });

    it('should pass validation with all required fields', () => {
      const entry = new AuditLog({
        userId: new mongoose.Types.ObjectId(),
        actionType: 'upload',
        resourceType: 'evidence',
        outcome: 'success'
      });
      const validationError = entry.validateSync();
      expect(validationError).toBeUndefined();
    });

    it('should pass validation with optional fields included', () => {
      const entry = new AuditLog({
        userId: new mongoose.Types.ObjectId(),
        actionType: 'upload',
        resourceType: 'evidence',
        resourceId: new mongoose.Types.ObjectId(),
        outcome: 'success',
        details: { filename: 'test.pdf', fileSize: 1024 }
      });
      const validationError = entry.validateSync();
      expect(validationError).toBeUndefined();
    });

    it('should allow details to contain arbitrary mixed data', () => {
      const entry = new AuditLog({
        userId: new mongoose.Types.ObjectId(),
        actionType: 'login_failed',
        resourceType: 'user',
        outcome: 'failure',
        details: {
          reason: 'invalid_password',
          ipAddress: '192.168.1.1',
          attemptNumber: 3,
          nested: { key: 'value' }
        }
      });
      const validationError = entry.validateSync();
      expect(validationError).toBeUndefined();
    });
  });

  describe('Indexes', () => {
    it('should have index on userId and timestamp', () => {
      const indexes = capturedSchema.indexes();
      const userTimestampIndex = indexes.find(
        ([fields]) => fields.userId === 1 && fields.timestamp === -1
      );
      expect(userTimestampIndex).toBeDefined();
    });

    it('should have index on resourceType and resourceId', () => {
      const indexes = capturedSchema.indexes();
      const resourceIndex = indexes.find(
        ([fields]) => fields.resourceType === 1 && fields.resourceId === 1
      );
      expect(resourceIndex).toBeDefined();
    });

    it('should have index on actionType and timestamp', () => {
      const indexes = capturedSchema.indexes();
      const actionIndex = indexes.find(
        ([fields]) => fields.actionType === 1 && fields.timestamp === -1
      );
      expect(actionIndex).toBeDefined();
    });
  });
});
