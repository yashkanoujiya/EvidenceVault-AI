/**
 * Unit tests for UserManagementService.create (task 9.3)
 *
 * Covers Requirements 4.4 and 4.16:
 *   - Successful creation with a generated 16-char [A-Za-z0-9] password
 *   - Successful creation with a caller-supplied password
 *   - Validation errors for email format / length, names, role, and
 *     temporaryPassword bounds
 *   - Case-insensitive email uniqueness rejection (HTTP 409 EMAIL_EXISTS)
 *   - `mustChangePassword=true` is always set on the persisted user
 *   - Password is bcrypt-hashed with cost 12 before persistence
 *   - The returned user record never contains sensitive credential / MFA
 *     material
 *
 * The User Mongoose model is mocked to avoid a live Mongo dependency,
 * matching the convention used by `userManagement.list.test.js`.
 */

'use strict';

// --- Mock User model -------------------------------------------------------

const mockFindOne = jest.fn();
const mockCreate = jest.fn();

jest.mock('../../src/models/User', () => ({
  findOne: (...args) => mockFindOne(...args),
  create: (...args) => mockCreate(...args)
}));

// --- Mock bcryptjs ---------------------------------------------------------
//
// The real bcrypt is intentionally slow (cost 12 ≈ 250ms per call). The
// tests assert only that hashing happens with the right cost factor and
// that the hash result reaches the persisted document, so a fake suffices.

jest.mock('bcryptjs', () => ({
  hash: jest.fn((password, cost) =>
    Promise.resolve(`bcrypt$${cost}$${password}`)
  )
}));

const bcrypt = require('bcryptjs');
const userManagementService = require('../../src/services/userManagement.service');

// --- Helpers ---------------------------------------------------------------

const VALID_INPUT = Object.freeze({
  email: 'jane.doe@example.test',
  firstName: 'Jane',
  lastName: 'Doe',
  role: 'investigator'
});

/**
 * Stand-in for a freshly-created Mongoose document. `toObject` mimics the
 * Mongoose API so the service's `stripSensitiveFields` helper exercises
 * the same code path it will against a real document.
 */
function buildPersistedUser(overrides = {}) {
  const doc = {
    _id: 'mongoid-1',
    email: 'jane.doe@example.test',
    role: 'investigator',
    firstName: 'Jane',
    lastName: 'Doe',
    mustChangePassword: true,
    isDisabled: false,
    mfaEnabled: false,
    mfaPendingActivation: false,
    onboardingState: 'identity_pending',
    // Sensitive fields the response must NOT include:
    passwordHash: 'bcrypt$12$generated',
    mfaSecretCiphertext: null,
    mfaSecretIv: null,
    mfaSecretTag: null,
    recoveryCodeHashes: [],
    ...overrides
  };
  return {
    ...doc,
    toObject() {
      return { ...doc };
    }
  };
}

async function expectValidationError(input, fieldHint) {
  let caught;
  try {
    await userManagementService.create(input);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeDefined();
  expect(caught).toBeInstanceOf(userManagementService.ValidationError);
  expect(caught.statusCode).toBe(400);
  expect(caught.code).toBe('VALIDATION_ERROR');
  if (fieldHint) {
    expect(caught.details).toBeDefined();
    expect(caught.details.field).toBe(fieldHint);
  }
  // Validation runs before any datastore / hashing work.
  expect(mockFindOne).not.toHaveBeenCalled();
  expect(mockCreate).not.toHaveBeenCalled();
  expect(bcrypt.hash).not.toHaveBeenCalled();
}

// --- Tests -----------------------------------------------------------------

describe('UserManagementService.create', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindOne.mockResolvedValue(null);
    mockCreate.mockImplementation(async (doc) => buildPersistedUser(doc));
  });

  // ------------------------------------------------------------------------
  // Success paths
  // ------------------------------------------------------------------------
  describe('successful creation', () => {
    it('generates a 16-character [A-Za-z0-9] password when none is supplied', async () => {
      const result = await userManagementService.create({ ...VALID_INPUT });

      expect(typeof result.temporaryPassword).toBe('string');
      expect(result.temporaryPassword).toHaveLength(16);
      expect(result.temporaryPassword).toMatch(/^[A-Za-z0-9]{16}$/);

      // The same password reaches bcrypt.hash with cost 12.
      expect(bcrypt.hash).toHaveBeenCalledTimes(1);
      expect(bcrypt.hash).toHaveBeenCalledWith(result.temporaryPassword, 12);

      // The persisted document carries the hashed value, the lowercased
      // email, and `mustChangePassword=true`.
      expect(mockCreate).toHaveBeenCalledTimes(1);
      const persisted = mockCreate.mock.calls[0][0];
      expect(persisted.email).toBe('jane.doe@example.test');
      expect(persisted.role).toBe('investigator');
      expect(persisted.firstName).toBe('Jane');
      expect(persisted.lastName).toBe('Doe');
      expect(persisted.mustChangePassword).toBe(true);
      expect(persisted.passwordHash).toBe(
        `bcrypt$12$${result.temporaryPassword}`
      );

      // The returned user has the sensitive fields stripped.
      for (const field of [
        'passwordHash',
        'mfaSecretCiphertext',
        'mfaSecretIv',
        'mfaSecretTag',
        'recoveryCodeHashes'
      ]) {
        expect(result.user).not.toHaveProperty(field);
      }
      // ...but still surfaces the public profile fields.
      expect(result.user).toMatchObject({
        email: 'jane.doe@example.test',
        firstName: 'Jane',
        lastName: 'Doe',
        role: 'investigator',
        mustChangePassword: true
      });
    });

    it('generates a different password each time (probabilistic)', async () => {
      const seen = new Set();
      for (let i = 0; i < 16; i += 1) {
        // Reset the duplicate-email check between runs.
        mockFindOne.mockResolvedValue(null);
        // eslint-disable-next-line no-await-in-loop
        const { temporaryPassword } = await userManagementService.create({
          ...VALID_INPUT
        });
        seen.add(temporaryPassword);
      }
      // 16 16-char draws from a 62-char alphabet collide with probability
      // ≪ 1e-12; observing more than one distinct value is the signal we
      // are using a proper RNG and not a constant.
      expect(seen.size).toBeGreaterThan(1);
    });

    it('honours a caller-supplied temporaryPassword and does not generate one', async () => {
      const result = await userManagementService.create({
        ...VALID_INPUT,
        temporaryPassword: 'CallerSuppliedPw1!'
      });

      expect(result.temporaryPassword).toBe('CallerSuppliedPw1!');
      expect(bcrypt.hash).toHaveBeenCalledWith('CallerSuppliedPw1!', 12);

      const persisted = mockCreate.mock.calls[0][0];
      expect(persisted.passwordHash).toBe('bcrypt$12$CallerSuppliedPw1!');
      expect(persisted.mustChangePassword).toBe(true);
    });

    it('lowercases the email before lookup and persistence', async () => {
      await userManagementService.create({
        ...VALID_INPUT,
        email: 'Jane.DOE@Example.TEST'
      });

      expect(mockFindOne).toHaveBeenCalledWith({
        email: 'jane.doe@example.test'
      });
      const persisted = mockCreate.mock.calls[0][0];
      expect(persisted.email).toBe('jane.doe@example.test');
    });

    it('trims whitespace from names before persisting', async () => {
      await userManagementService.create({
        ...VALID_INPUT,
        firstName: '  Jane  ',
        lastName: '  Doe  '
      });

      const persisted = mockCreate.mock.calls[0][0];
      expect(persisted.firstName).toBe('Jane');
      expect(persisted.lastName).toBe('Doe');
    });

    it('accepts boundary-length passwords (8 and 128 characters)', async () => {
      const minPw = 'a'.repeat(8);
      const maxPw = 'b'.repeat(128);

      mockFindOne.mockResolvedValue(null);
      const r1 = await userManagementService.create({
        ...VALID_INPUT,
        temporaryPassword: minPw
      });
      expect(r1.temporaryPassword).toBe(minPw);

      mockFindOne.mockResolvedValue(null);
      const r2 = await userManagementService.create({
        ...VALID_INPUT,
        email: 'second@example.test',
        temporaryPassword: maxPw
      });
      expect(r2.temporaryPassword).toBe(maxPw);
    });
  });

  // ------------------------------------------------------------------------
  // Email validation
  // ------------------------------------------------------------------------
  describe('email validation', () => {
    it('rejects a missing email', async () => {
      await expectValidationError({ ...VALID_INPUT, email: undefined }, 'email');
    });

    it('rejects an empty email', async () => {
      await expectValidationError({ ...VALID_INPUT, email: '' }, 'email');
    });

    it('rejects a non-string email', async () => {
      await expectValidationError({ ...VALID_INPUT, email: 42 }, 'email');
    });

    it('rejects a malformed email (no @)', async () => {
      await expectValidationError({ ...VALID_INPUT, email: 'no-at' }, 'email');
    });

    it('rejects a malformed email (no host dot)', async () => {
      await expectValidationError(
        { ...VALID_INPUT, email: 'a@bcd' },
        'email'
      );
    });

    it('rejects an email longer than 254 characters', async () => {
      // 250-char local-part + '@a.bc' (5) = 255 chars total.
      const tooLong = 'a'.repeat(250) + '@a.bc';
      expect(tooLong.length).toBeGreaterThan(254);
      await expectValidationError(
        { ...VALID_INPUT, email: tooLong },
        'email'
      );
    });

    it('accepts an email of exactly 254 characters', async () => {
      // 244 + 'aaaaa' (5) + '@a.bc' (5) = 254 chars total.
      const local = 'a'.repeat(244) + 'aaaaa';
      const email = `${local}@a.bc`;
      expect(email.length).toBe(254);
      await userManagementService.create({ ...VALID_INPUT, email });
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });
  });

  // ------------------------------------------------------------------------
  // Name validation
  // ------------------------------------------------------------------------
  describe('name validation', () => {
    it('rejects a missing firstName', async () => {
      await expectValidationError(
        { ...VALID_INPUT, firstName: undefined },
        'firstName'
      );
    });

    it('rejects an empty firstName', async () => {
      await expectValidationError(
        { ...VALID_INPUT, firstName: '' },
        'firstName'
      );
    });

    it('rejects a whitespace-only firstName', async () => {
      await expectValidationError(
        { ...VALID_INPUT, firstName: '   ' },
        'firstName'
      );
    });

    it('rejects a firstName longer than 64 characters', async () => {
      await expectValidationError(
        { ...VALID_INPUT, firstName: 'a'.repeat(65) },
        'firstName'
      );
    });

    it('rejects a missing lastName', async () => {
      await expectValidationError(
        { ...VALID_INPUT, lastName: undefined },
        'lastName'
      );
    });

    it('rejects an empty lastName', async () => {
      await expectValidationError(
        { ...VALID_INPUT, lastName: '' },
        'lastName'
      );
    });

    it('rejects a lastName longer than 64 characters', async () => {
      await expectValidationError(
        { ...VALID_INPUT, lastName: 'b'.repeat(65) },
        'lastName'
      );
    });

    it('accepts boundary-length names (1 and 64 characters)', async () => {
      mockFindOne.mockResolvedValue(null);
      await userManagementService.create({
        ...VALID_INPUT,
        firstName: 'A',
        lastName: 'B'.repeat(64)
      });
      expect(mockCreate).toHaveBeenCalledTimes(1);
      const persisted = mockCreate.mock.calls[0][0];
      expect(persisted.firstName).toBe('A');
      expect(persisted.lastName).toBe('B'.repeat(64));
    });
  });

  // ------------------------------------------------------------------------
  // Role validation
  // ------------------------------------------------------------------------
  describe('role validation', () => {
    it('rejects a missing role', async () => {
      await expectValidationError(
        { ...VALID_INPUT, role: undefined },
        'role'
      );
    });

    it('rejects an unknown role', async () => {
      await expectValidationError(
        { ...VALID_INPUT, role: 'superadmin' },
        'role'
      );
    });

    it('rejects a non-string role', async () => {
      await expectValidationError({ ...VALID_INPUT, role: 1 }, 'role');
    });

    it.each(['investigator', 'reviewer', 'admin'])(
      'accepts the canonical role %s',
      async (role) => {
        mockFindOne.mockResolvedValue(null);
        await userManagementService.create({ ...VALID_INPUT, role });
        const persisted = mockCreate.mock.calls[0][0];
        expect(persisted.role).toBe(role);
      }
    );
  });

  // ------------------------------------------------------------------------
  // Temporary password validation
  // ------------------------------------------------------------------------
  describe('temporaryPassword validation', () => {
    it('rejects a password shorter than 8 characters', async () => {
      await expectValidationError(
        { ...VALID_INPUT, temporaryPassword: 'short' },
        'temporaryPassword'
      );
    });

    it('rejects a password longer than 128 characters', async () => {
      await expectValidationError(
        { ...VALID_INPUT, temporaryPassword: 'a'.repeat(129) },
        'temporaryPassword'
      );
    });

    it('rejects a non-string password (e.g. number)', async () => {
      await expectValidationError(
        { ...VALID_INPUT, temporaryPassword: 12345678 },
        'temporaryPassword'
      );
    });
  });

  // ------------------------------------------------------------------------
  // Email-uniqueness rejection
  // ------------------------------------------------------------------------
  describe('case-insensitive email uniqueness', () => {
    it('rejects a duplicate email with EmailExistsError (HTTP 409)', async () => {
      mockFindOne.mockResolvedValue({
        _id: 'existing',
        email: 'jane.doe@example.test'
      });

      let caught;
      try {
        await userManagementService.create({ ...VALID_INPUT });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeDefined();
      expect(caught).toBeInstanceOf(userManagementService.EmailExistsError);
      expect(caught.statusCode).toBe(409);
      expect(caught.code).toBe('EMAIL_EXISTS');
      expect(mockCreate).not.toHaveBeenCalled();
      expect(bcrypt.hash).not.toHaveBeenCalled();
    });

    it('treats different-case emails as duplicates (case-insensitive)', async () => {
      mockFindOne.mockImplementation(async ({ email }) => {
        // The service must lowercase BEFORE this query lands here.
        if (email === 'jane.doe@example.test') {
          return { _id: 'existing', email };
        }
        return null;
      });

      let caught;
      try {
        await userManagementService.create({
          ...VALID_INPUT,
          email: 'JANE.DOE@EXAMPLE.TEST'
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(userManagementService.EmailExistsError);
      expect(mockFindOne).toHaveBeenCalledWith({
        email: 'jane.doe@example.test'
      });
      expect(mockCreate).not.toHaveBeenCalled();
    });
  });
});
