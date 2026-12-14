/**
 * Unit tests for Notification model
 * Tests schema validation, defaults, enum constraints, indexes,
 * and the route validator.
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

// Clear any cached models before requiring Notification
beforeAll(() => {
  if (mongoose.connection && mongoose.connection.models) {
    delete mongoose.connection.models['Notification'];
  }
  if (mongoose.models) {
    delete mongoose.models['Notification'];
  }
});

const Notification = require('../../src/models/Notification');

describe('Notification Model', () => {
  describe('Schema definition', () => {
    it('should have all required fields defined', () => {
      const schemaPaths = capturedSchema.paths;
      expect(schemaPaths.userId).toBeDefined();
      expect(schemaPaths.title).toBeDefined();
      expect(schemaPaths.body).toBeDefined();
      expect(schemaPaths.route).toBeDefined();
      expect(schemaPaths.category).toBeDefined();
      expect(schemaPaths.createdAt).toBeDefined();
      expect(schemaPaths.readAt).toBeDefined();
    });

    it('should require userId field', () => {
      expect(capturedSchema.paths.userId.isRequired).toBeTruthy();
    });

    it('should require title field', () => {
      expect(capturedSchema.paths.title.isRequired).toBeTruthy();
    });

    it('should require createdAt field', () => {
      expect(capturedSchema.paths.createdAt.isRequired).toBeTruthy();
    });

    it('should set userId as ObjectId ref to User', () => {
      const userIdOptions = capturedSchema.paths.userId.options;
      expect(userIdOptions.type).toBe(mongoose.Schema.Types.ObjectId);
      expect(userIdOptions.ref).toBe('User');
    });

    it('should set title maxlength to 200', () => {
      expect(capturedSchema.paths.title.options.maxlength).toBe(200);
    });

    it('should set title trim to true', () => {
      expect(capturedSchema.paths.title.options.trim).toBe(true);
    });

    it('should set body maxlength to 2000', () => {
      expect(capturedSchema.paths.body.options.maxlength).toBe(2000);
    });

    it('should default body to empty string', () => {
      expect(capturedSchema.paths.body.defaultValue).toBe('');
    });

    it('should default route to null', () => {
      expect(capturedSchema.paths.route.defaultValue).toBe(null);
    });

    it('should default category to system', () => {
      expect(capturedSchema.paths.category.defaultValue).toBe('system');
    });

    it('should default createdAt to Date.now', () => {
      expect(capturedSchema.paths.createdAt.defaultValue).toBe(Date.now);
    });

    it('should default readAt to null', () => {
      expect(capturedSchema.paths.readAt.defaultValue).toBe(null);
    });
  });

  describe('Enum validation', () => {
    const validCategories = ['system', 'evidence', 'investigation', 'report', 'audit', 'security'];

    it('should have correct category enum values', () => {
      expect(capturedSchema.paths.category.enumValues).toEqual(validCategories);
    });

    it('should accept all valid category values', () => {
      validCategories.forEach(category => {
        const notification = new Notification({
          userId: new mongoose.Types.ObjectId(),
          title: 'Test notification',
          body: 'Test body',
          category
        });
        const validationError = notification.validateSync();
        expect(validationError).toBeUndefined();
      });
    });

    it('should reject invalid category values', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'Test notification',
        body: 'Test body',
        category: 'invalid_category'
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.category).toBeDefined();
    });
  });

  describe('Route validation', () => {
    it('should accept null route', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'Test notification',
        body: 'Test body',
        route: null
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeUndefined();
    });

    it('should accept empty string route', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'Test notification',
        body: 'Test body',
        route: ''
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeUndefined();
    });

    it('should accept route starting with /', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'Test notification',
        body: 'Test body',
        route: '/evidence/123'
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeUndefined();
    });

    it('should accept route with nested paths', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'Test notification',
        body: 'Test body',
        route: '/investigations/abc/details'
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeUndefined();
    });

    it('should reject route not starting with /', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'Test notification',
        body: 'Test body',
        route: 'evidence/123'
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.route).toBeDefined();
    });

    it('should reject route with http prefix', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'Test notification',
        body: 'Test body',
        route: 'http://example.com/path'
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.route).toBeDefined();
    });
  });

  describe('Validation', () => {
    it('should fail validation without required fields', () => {
      const notification = new Notification({});
      const validationError = notification.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.userId).toBeDefined();
      expect(validationError.errors.title).toBeDefined();
    });

    it('should pass validation with all required fields', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'Test notification',
        body: 'Test body'
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeUndefined();
    });

    it('should pass validation with all fields populated', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'New evidence uploaded',
        body: 'A new evidence file has been uploaded to your investigation.',
        route: '/evidence/65f1abc123',
        category: 'evidence',
        createdAt: new Date(),
        readAt: new Date()
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeUndefined();
    });

    it('should reject title exceeding maxlength', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'a'.repeat(201)
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.title).toBeDefined();
    });

    it('should reject body exceeding maxlength', () => {
      const notification = new Notification({
        userId: new mongoose.Types.ObjectId(),
        title: 'Test',
        body: 'a'.repeat(2001)
      });
      const validationError = notification.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.body).toBeDefined();
    });
  });

  describe('Indexes', () => {
    it('should have compound index on userId and createdAt descending', () => {
      const indexes = capturedSchema.indexes();
      const userCreatedAtIndex = indexes.find(
        ([fields]) => fields.userId === 1 && fields.createdAt === -1
      );
      expect(userCreatedAtIndex).toBeDefined();
    });

    it('should have compound index on userId, readAt, and createdAt descending', () => {
      const indexes = capturedSchema.indexes();
      const unreadIndex = indexes.find(
        ([fields]) => fields.userId === 1 && fields.readAt === 1 && fields.createdAt === -1
      );
      expect(unreadIndex).toBeDefined();
    });
  });
});
