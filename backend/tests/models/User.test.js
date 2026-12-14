/**
 * Unit tests for User model
 * Tests schema validation, defaults, pre-save hook, and toJSON method.
 */

const mongoose = require('mongoose');
const User = require('../../src/models/User');

describe('User Model', () => {
  describe('Schema definition', () => {
    it('should have all required fields defined', () => {
      const schemaPaths = User.schema.paths;
      expect(schemaPaths.email).toBeDefined();
      expect(schemaPaths.passwordHash).toBeDefined();
      expect(schemaPaths.role).toBeDefined();
      expect(schemaPaths.firstName).toBeDefined();
      expect(schemaPaths.lastName).toBeDefined();
      expect(schemaPaths.isLocked).toBeDefined();
      expect(schemaPaths.failedAttempts).toBeDefined();
      expect(schemaPaths.lockedUntil).toBeDefined();
      expect(schemaPaths.lastLogin).toBeDefined();
      expect(schemaPaths.createdAt).toBeDefined();
      expect(schemaPaths.updatedAt).toBeDefined();
    });

    it('should have all admin-lifecycle fields defined', () => {
      const schemaPaths = User.schema.paths;
      expect(schemaPaths.isDisabled).toBeDefined();
      expect(schemaPaths.disabledAt).toBeDefined();
      expect(schemaPaths.disabledBy).toBeDefined();
      expect(schemaPaths.mustChangePassword).toBeDefined();
    });

    it('should have all MFA fields defined', () => {
      const schemaPaths = User.schema.paths;
      expect(schemaPaths.mfaEnabled).toBeDefined();
      expect(schemaPaths.mfaPendingActivation).toBeDefined();
      expect(schemaPaths.mfaSecretCiphertext).toBeDefined();
      expect(schemaPaths.mfaSecretIv).toBeDefined();
      expect(schemaPaths.mfaSecretTag).toBeDefined();
      expect(schemaPaths.recoveryCodeHashes).toBeDefined();
    });

    it('should have onboardingState field defined', () => {
      expect(User.schema.paths.onboardingState).toBeDefined();
    });

    it('should require email field', () => {
      expect(User.schema.paths.email.isRequired).toBeTruthy();
    });

    it('should set email to lowercase and trim', () => {
      const emailOptions = User.schema.paths.email.options;
      expect(emailOptions.lowercase).toBe(true);
      expect(emailOptions.trim).toBe(true);
    });

    it('should require passwordHash field', () => {
      expect(User.schema.paths.passwordHash.isRequired).toBeTruthy();
    });

    it('should require role field with correct enum values', () => {
      expect(User.schema.paths.role.isRequired).toBeTruthy();
      expect(User.schema.paths.role.enumValues).toEqual(['investigator', 'reviewer', 'admin']);
    });

    it('should require firstName and lastName with trim', () => {
      expect(User.schema.paths.firstName.isRequired).toBeTruthy();
      expect(User.schema.paths.firstName.options.trim).toBe(true);
      expect(User.schema.paths.lastName.isRequired).toBeTruthy();
      expect(User.schema.paths.lastName.options.trim).toBe(true);
    });

    it('should default isLocked to false', () => {
      expect(User.schema.paths.isLocked.defaultValue).toBe(false);
    });

    it('should default failedAttempts to 0', () => {
      expect(User.schema.paths.failedAttempts.defaultValue).toBe(0);
    });

    it('should default lockedUntil to null', () => {
      expect(User.schema.paths.lockedUntil.defaultValue).toBe(null);
    });

    it('should default lastLogin to null', () => {
      expect(User.schema.paths.lastLogin.defaultValue).toBe(null);
    });

    it('should default isDisabled to false', () => {
      expect(User.schema.paths.isDisabled.defaultValue).toBe(false);
    });

    it('should default disabledAt and disabledBy to null', () => {
      expect(User.schema.paths.disabledAt.defaultValue).toBe(null);
      expect(User.schema.paths.disabledBy.defaultValue).toBe(null);
    });

    it('should default mustChangePassword to false', () => {
      expect(User.schema.paths.mustChangePassword.defaultValue).toBe(false);
    });

    it('should default mfaEnabled and mfaPendingActivation to false', () => {
      expect(User.schema.paths.mfaEnabled.defaultValue).toBe(false);
      expect(User.schema.paths.mfaPendingActivation.defaultValue).toBe(false);
    });

    it('should default MFA secret triple to null', () => {
      expect(User.schema.paths.mfaSecretCiphertext.defaultValue).toBe(null);
      expect(User.schema.paths.mfaSecretIv.defaultValue).toBe(null);
      expect(User.schema.paths.mfaSecretTag.defaultValue).toBe(null);
    });

    it('should default recoveryCodeHashes to an empty array', () => {
      const user = new User({
        email: 'test@example.com',
        passwordHash: '$2a$10$hashedpassword',
        role: 'investigator',
        firstName: 'John',
        lastName: 'Doe'
      });
      expect(Array.isArray(user.recoveryCodeHashes)).toBe(true);
      expect(user.recoveryCodeHashes).toHaveLength(0);
    });

    it('should default onboardingState to identity_pending', () => {
      expect(User.schema.paths.onboardingState.defaultValue).toBe('identity_pending');
    });

    it('should accept all valid onboardingState enum values', () => {
      const states = [
        'identity_pending',
        'identity_complete',
        'mfa_pending',
        'mfa_complete',
        'role_pending',
        'role_complete',
        'workspace_pending',
        'workspace_complete',
        'activated'
      ];
      expect(User.schema.paths.onboardingState.enumValues).toEqual(states);
    });
  });

  describe('Validation', () => {
    it('should fail validation without required fields', () => {
      const user = new User({});
      const validationError = user.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.email).toBeDefined();
      expect(validationError.errors.passwordHash).toBeDefined();
      expect(validationError.errors.role).toBeDefined();
      expect(validationError.errors.firstName).toBeDefined();
      expect(validationError.errors.lastName).toBeDefined();
    });

    it('should pass validation with all required fields', () => {
      const user = new User({
        email: 'test@example.com',
        passwordHash: '$2a$10$hashedpassword',
        role: 'investigator',
        firstName: 'John',
        lastName: 'Doe'
      });
      const validationError = user.validateSync();
      expect(validationError).toBeUndefined();
    });

    it('should reject invalid role values', () => {
      const user = new User({
        email: 'test@example.com',
        passwordHash: '$2a$10$hashedpassword',
        role: 'superuser',
        firstName: 'John',
        lastName: 'Doe'
      });
      const validationError = user.validateSync();
      expect(validationError).toBeDefined();
      expect(validationError.errors.role).toBeDefined();
    });

    it('should accept all valid role values', () => {
      const roles = ['investigator', 'reviewer', 'admin'];
      roles.forEach(role => {
        const user = new User({
          email: 'test@example.com',
          passwordHash: '$2a$10$hashedpassword',
          role,
          firstName: 'John',
          lastName: 'Doe'
        });
        const validationError = user.validateSync();
        expect(validationError).toBeUndefined();
      });
    });
  });

  describe('Pre-save hook', () => {
    it('should have a pre-save hook registered', () => {
      const preSaveHooks = User.schema.s.hooks._pres.get('save');
      expect(preSaveHooks).toBeDefined();
      expect(preSaveHooks.length).toBeGreaterThan(0);
    });

    it('should update updatedAt on save', () => {
      const preSaveHooks = User.schema.s.hooks._pres.get('save');
      // Find the custom updatedAt hook (not the built-in validateBeforeSave)
      const updatedAtHook = preSaveHooks.find(hook => {
        const fnStr = hook.fn.toString();
        return fnStr.includes('updatedAt');
      });
      expect(updatedAtHook).toBeDefined();

      const context = { updatedAt: new Date('2020-01-01') };
      const next = jest.fn();
      updatedAtHook.fn.call(context, next);

      expect(context.updatedAt).toBeInstanceOf(Date);
      expect(context.updatedAt.getTime()).toBeGreaterThan(new Date('2020-01-01').getTime());
      expect(next).toHaveBeenCalled();
    });
  });

  describe('toJSON method', () => {
    it('should exclude passwordHash from JSON output', () => {
      const user = new User({
        email: 'test@example.com',
        passwordHash: '$2a$10$secrethash',
        role: 'investigator',
        firstName: 'John',
        lastName: 'Doe'
      });
      const json = user.toJSON();
      expect(json.passwordHash).toBeUndefined();
      expect(json.email).toBe('test@example.com');
      expect(json.firstName).toBe('John');
      expect(json.lastName).toBe('Doe');
      expect(json.role).toBe('investigator');
    });

    it('should exclude MFA secret triple and recovery code hashes from JSON output', () => {
      const user = new User({
        email: 'test@example.com',
        passwordHash: '$2a$10$secrethash',
        role: 'investigator',
        firstName: 'John',
        lastName: 'Doe',
        mfaEnabled: true,
        mfaPendingActivation: false,
        mfaSecretCiphertext: 'ciphertext-bytes',
        mfaSecretIv: 'iv-bytes',
        mfaSecretTag: 'tag-bytes',
        recoveryCodeHashes: ['$2a$10$hash1', '$2a$10$hash2']
      });
      const json = user.toJSON();
      expect(json.mfaSecretCiphertext).toBeUndefined();
      expect(json.mfaSecretIv).toBeUndefined();
      expect(json.mfaSecretTag).toBeUndefined();
      expect(json.recoveryCodeHashes).toBeUndefined();
      // Non-sensitive MFA flags remain visible so the UI can render state
      expect(json.mfaEnabled).toBe(true);
      expect(json.mfaPendingActivation).toBe(false);
    });
  });
});
