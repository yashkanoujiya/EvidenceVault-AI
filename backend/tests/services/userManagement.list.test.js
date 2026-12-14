/**
 * Unit tests for UserManagementService.list (task 9.1)
 *
 * Covers Requirement 4.3:
 *   - Defaults (limit=25, skip=0)
 *   - Custom limit / skip
 *   - Validation errors for out-of-range / non-integer limit and skip,
 *     and for an invalid role value
 *   - Filter combinations: role, isDisabled, mfaEnabled
 *   - Substring `q` matching against email | firstName | lastName, with
 *     regex metacharacter escaping
 *   - Sensitive-fields projection on `find`
 *
 * The User Mongoose model is mocked so the test does not need a live Mongo
 * instance, mirroring the project's existing service test conventions.
 */

'use strict';

// --- Mock User model with a chainable query builder. ------------------------
//
// `find(filter)` returns an object with `.select().skip().limit().lean()`;
// the tests inspect the mock to confirm both the filter and the projection.

const mockSelect = jest.fn();
const mockSkip = jest.fn();
const mockLimit = jest.fn();
const mockLean = jest.fn();
const mockFind = jest.fn();
const mockCountDocuments = jest.fn();

jest.mock('../../src/models/User', () => ({
  find: (...args) => mockFind(...args),
  countDocuments: (...args) => mockCountDocuments(...args)
}));

const userManagementService = require('../../src/services/userManagement.service');
const User = require('../../src/models/User');

// Helper that wires up the chainable query builder so `find()` resolves to
// `usersFromDb` with the expected `.lean()` final call.
function setupChain(usersFromDb) {
  mockLean.mockResolvedValue(usersFromDb);
  mockLimit.mockReturnValue({ lean: mockLean });
  mockSkip.mockReturnValue({ limit: mockLimit });
  mockSelect.mockReturnValue({ skip: mockSkip });
  mockFind.mockReturnValue({ select: mockSelect });
}

describe('UserManagementService.list', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setupChain([]);
    mockCountDocuments.mockResolvedValue(0);
  });

  // ---------------------------------------------------------------------------
  // Defaults
  // ---------------------------------------------------------------------------
  describe('defaults', () => {
    it('uses limit=25, skip=0 and an empty filter when no parameters are supplied', async () => {
      const sampleUsers = [
        { _id: 'u1', email: 'a@example.test', role: 'investigator' }
      ];
      setupChain(sampleUsers);
      mockCountDocuments.mockResolvedValue(1);

      const result = await userManagementService.list();

      expect(mockFind).toHaveBeenCalledWith({});
      expect(mockSelect).toHaveBeenCalledWith(
        '-passwordHash -mfaSecretCiphertext -mfaSecretIv -mfaSecretTag -recoveryCodeHashes'
      );
      expect(mockSkip).toHaveBeenCalledWith(0);
      expect(mockLimit).toHaveBeenCalledWith(25);
      expect(mockCountDocuments).toHaveBeenCalledWith({});

      expect(result).toEqual({
        users: sampleUsers,
        total: 1,
        limit: 25,
        skip: 0
      });
    });

    it('also defaults when callers pass explicit undefined / null / empty-string values', async () => {
      await userManagementService.list({
        role: undefined,
        isDisabled: undefined,
        mfaEnabled: undefined,
        q: '',
        limit: null,
        skip: ''
      });

      expect(mockFind).toHaveBeenCalledWith({});
      expect(mockSkip).toHaveBeenCalledWith(0);
      expect(mockLimit).toHaveBeenCalledWith(25);
    });
  });

  // ---------------------------------------------------------------------------
  // Custom limit / skip
  // ---------------------------------------------------------------------------
  describe('custom pagination', () => {
    it('honours custom limit and skip integer values', async () => {
      await userManagementService.list({ limit: 10, skip: 50 });

      expect(mockSkip).toHaveBeenCalledWith(50);
      expect(mockLimit).toHaveBeenCalledWith(10);
    });

    it('accepts string-numeric limit/skip (as Express query params arrive)', async () => {
      await userManagementService.list({ limit: '40', skip: '20' });

      expect(mockSkip).toHaveBeenCalledWith(20);
      expect(mockLimit).toHaveBeenCalledWith(40);
    });

    it('accepts the boundary values limit=1, limit=100, skip=0', async () => {
      await userManagementService.list({ limit: 1, skip: 0 });
      expect(mockLimit).toHaveBeenCalledWith(1);

      await userManagementService.list({ limit: 100, skip: 0 });
      expect(mockLimit).toHaveBeenCalledWith(100);
    });
  });

  // ---------------------------------------------------------------------------
  // Validation
  // ---------------------------------------------------------------------------
  describe('validation', () => {
    async function expectValidationError(params, fieldHint) {
      let caught;
      try {
        await userManagementService.list(params);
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
      // No DB call should have been made — validation runs before any
      // datastore touch.
      expect(mockFind).not.toHaveBeenCalled();
      expect(mockCountDocuments).not.toHaveBeenCalled();
    }

    it('rejects limit > 100', async () => {
      await expectValidationError({ limit: 101 }, 'limit');
    });

    it('rejects limit < 1', async () => {
      await expectValidationError({ limit: 0 }, 'limit');
    });

    it('rejects negative limit', async () => {
      await expectValidationError({ limit: -5 }, 'limit');
    });

    it('rejects non-integer limit', async () => {
      await expectValidationError({ limit: 'abc' }, 'limit');
    });

    it('rejects negative skip', async () => {
      await expectValidationError({ skip: -1 }, 'skip');
    });

    it('rejects non-integer skip', async () => {
      await expectValidationError({ skip: 'oops' }, 'skip');
    });

    it('rejects role outside the existing enumeration', async () => {
      await expectValidationError({ role: 'superadmin' }, 'role');
    });

    it('rejects role of wrong type', async () => {
      await expectValidationError({ role: 42 }, 'role');
    });
  });

  // ---------------------------------------------------------------------------
  // Filters
  // ---------------------------------------------------------------------------
  describe('role filter', () => {
    it.each(['investigator', 'reviewer', 'admin'])(
      'applies role=%s to the Mongo filter',
      async role => {
        await userManagementService.list({ role });
        expect(mockFind).toHaveBeenCalledWith({ role });
        expect(mockCountDocuments).toHaveBeenCalledWith({ role });
      }
    );
  });

  describe('isDisabled filter', () => {
    it('applies isDisabled=true to the filter', async () => {
      await userManagementService.list({ isDisabled: true });
      expect(mockFind).toHaveBeenCalledWith({ isDisabled: true });
      expect(mockCountDocuments).toHaveBeenCalledWith({ isDisabled: true });
    });

    it('applies isDisabled=false to the filter', async () => {
      await userManagementService.list({ isDisabled: false });
      expect(mockFind).toHaveBeenCalledWith({ isDisabled: false });
    });

    it('omits isDisabled when supplied as a non-boolean (e.g. string)', async () => {
      await userManagementService.list({ isDisabled: 'true' });
      // Non-boolean values are intentionally ignored, not coerced — the
      // controller is responsible for parsing query strings into booleans.
      expect(mockFind).toHaveBeenCalledWith({});
    });
  });

  describe('mfaEnabled filter', () => {
    it('applies mfaEnabled=true to the filter', async () => {
      await userManagementService.list({ mfaEnabled: true });
      expect(mockFind).toHaveBeenCalledWith({ mfaEnabled: true });
    });

    it('applies mfaEnabled=false to the filter', async () => {
      await userManagementService.list({ mfaEnabled: false });
      expect(mockFind).toHaveBeenCalledWith({ mfaEnabled: false });
    });

    it('omits mfaEnabled when supplied as a non-boolean', async () => {
      await userManagementService.list({ mfaEnabled: 1 });
      expect(mockFind).toHaveBeenCalledWith({});
    });
  });

  // ---------------------------------------------------------------------------
  // Substring search (`q`)
  // ---------------------------------------------------------------------------
  describe('q substring search', () => {
    it('builds a case-insensitive $or against email, firstName, and lastName', async () => {
      await userManagementService.list({ q: 'smith' });

      expect(mockFind).toHaveBeenCalledTimes(1);
      const filter = mockFind.mock.calls[0][0];
      expect(filter.$or).toEqual([
        { email: { $regex: 'smith', $options: 'i' } },
        { firstName: { $regex: 'smith', $options: 'i' } },
        { lastName: { $regex: 'smith', $options: 'i' } }
      ]);
    });

    it('escapes regex metacharacters so q is matched literally', async () => {
      await userManagementService.list({ q: 'a.b*c+(d)' });

      const filter = mockFind.mock.calls[0][0];
      // Each metacharacter from the standard escape set is preceded by a
      // backslash. Node string literal: `\\.` represents the two-char
      // sequence backslash-dot.
      expect(filter.$or[0].email.$regex).toBe('a\\.b\\*c\\+\\(d\\)');
      expect(filter.$or[1].firstName.$regex).toBe('a\\.b\\*c\\+\\(d\\)');
      expect(filter.$or[2].lastName.$regex).toBe('a\\.b\\*c\\+\\(d\\)');
    });

    it('trims surrounding whitespace and ignores all-whitespace values', async () => {
      await userManagementService.list({ q: '   ' });
      expect(mockFind).toHaveBeenCalledWith({});

      jest.clearAllMocks();
      setupChain([]);
      mockCountDocuments.mockResolvedValue(0);

      await userManagementService.list({ q: '   smith   ' });
      const filter = mockFind.mock.calls[0][0];
      expect(filter.$or[0].email.$regex).toBe('smith');
    });

    it('combines q with role / isDisabled / mfaEnabled into a single filter', async () => {
      await userManagementService.list({
        role: 'admin',
        isDisabled: false,
        mfaEnabled: true,
        q: 'jane'
      });

      const filter = mockFind.mock.calls[0][0];
      expect(filter.role).toBe('admin');
      expect(filter.isDisabled).toBe(false);
      expect(filter.mfaEnabled).toBe(true);
      expect(filter.$or).toHaveLength(3);
      // The countDocuments call MUST share the exact same filter so `total`
      // reflects the same population the page is drawn from.
      expect(mockCountDocuments).toHaveBeenCalledWith(filter);
    });
  });

  // ---------------------------------------------------------------------------
  // Sensitive-fields projection
  // ---------------------------------------------------------------------------
  describe('sensitive fields projection', () => {
    it('strips passwordHash, MFA secret triple, and recoveryCodeHashes from results', async () => {
      await userManagementService.list();
      const projection = mockSelect.mock.calls[0][0];

      expect(projection).toContain('-passwordHash');
      expect(projection).toContain('-mfaSecretCiphertext');
      expect(projection).toContain('-mfaSecretIv');
      expect(projection).toContain('-mfaSecretTag');
      expect(projection).toContain('-recoveryCodeHashes');
    });
  });

  // ---------------------------------------------------------------------------
  // Result shape
  // ---------------------------------------------------------------------------
  describe('result shape', () => {
    it('returns { users, total, limit, skip } reflecting the resolved values', async () => {
      const dbUsers = [
        { _id: 'u1', email: 'a@example.test', role: 'investigator' },
        { _id: 'u2', email: 'b@example.test', role: 'admin' }
      ];
      setupChain(dbUsers);
      mockCountDocuments.mockResolvedValue(57);

      const result = await userManagementService.list({ limit: 10, skip: 30 });

      expect(result).toEqual({
        users: dbUsers,
        total: 57,
        limit: 10,
        skip: 30
      });
    });
  });
});
