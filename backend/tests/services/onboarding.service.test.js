/**
 * Unit tests for OnboardingService (task 11.1)
 *
 * Covers Requirement 5.3:
 *
 *   - getState returns the persisted onboardingState
 *   - getState throws UserNotFoundError when the user is absent
 *   - completeStep accepts every adjacent transition exactly once
 *   - completeStep rejects every non-adjacent transition with
 *     OnboardingInvalidTransitionError (HTTP 409)
 *   - completeStep rejects unknown destination states
 *   - completeStep is TOCTOU-safe: when the conditional
 *     findOneAndUpdate returns `null` the call rejects with
 *     OnboardingInvalidTransitionError
 *   - completeStep refuses to transition out of `activated` (terminal)
 *
 * The User Mongoose model is mocked end-to-end so the suite has no
 * Mongo dependency. The mock query builders mirror the chains used by
 * the service (`findById(...).select(...).lean()` and
 * `findOneAndUpdate(...).select(...).lean()`).
 */

'use strict';

// --- Mock User model with chainable query builders. ------------------------

const mockFindByIdLean = jest.fn();
const mockFindByIdSelect = jest.fn();
const mockFindById = jest.fn();

const mockFindOneAndUpdateLean = jest.fn();
const mockFindOneAndUpdateSelect = jest.fn();
const mockFindOneAndUpdate = jest.fn();

jest.mock('../../src/models/User', () => ({
  findById: (...args) => mockFindById(...args),
  findOneAndUpdate: (...args) => mockFindOneAndUpdate(...args)
}));

const onboardingService = require('../../src/services/onboarding.service');

// --- Helpers ---------------------------------------------------------------

const USER_ID = '64b00000000000000000ad11';

function setupFindById(returnValue) {
  mockFindByIdLean.mockResolvedValue(returnValue);
  mockFindByIdSelect.mockReturnValue({ lean: mockFindByIdLean });
  mockFindById.mockReturnValue({ select: mockFindByIdSelect });
}

function setupFindOneAndUpdate(returnValue) {
  mockFindOneAndUpdateLean.mockResolvedValue(returnValue);
  mockFindOneAndUpdateSelect.mockReturnValue({
    lean: mockFindOneAndUpdateLean
  });
  mockFindOneAndUpdate.mockReturnValue({
    select: mockFindOneAndUpdateSelect
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// ADJACENCY constant
// ---------------------------------------------------------------------------

describe('OnboardingService.ADJACENCY', () => {
  it('matches the design adjacency graph exactly', () => {
    expect(onboardingService.ADJACENCY).toEqual({
      identity_pending: 'identity_complete',
      identity_complete: 'mfa_pending',
      mfa_pending: 'mfa_complete',
      mfa_complete: 'role_pending',
      role_pending: 'role_complete',
      role_complete: 'workspace_pending',
      workspace_pending: 'workspace_complete',
      workspace_complete: 'activated'
    });
  });

  it('treats `activated` as terminal — no outgoing edge', () => {
    expect(onboardingService.ADJACENCY.activated).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// getState
// ---------------------------------------------------------------------------

describe('OnboardingService.getState', () => {
  it('returns the persisted onboardingState for an existing user', async () => {
    setupFindById({ onboardingState: 'mfa_pending' });

    const result = await onboardingService.getState(USER_ID);

    expect(result).toEqual({ state: 'mfa_pending' });
    expect(mockFindById).toHaveBeenCalledWith(USER_ID);
    expect(mockFindByIdSelect).toHaveBeenCalledWith('onboardingState');
  });

  it('throws UserNotFoundError when the user does not exist', async () => {
    setupFindById(null);

    let caught;
    try {
      await onboardingService.getState(USER_ID);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(onboardingService.UserNotFoundError);
    expect(caught.statusCode).toBe(404);
    expect(caught.code).toBe('USER_NOT_FOUND');
  });
});

// ---------------------------------------------------------------------------
// completeStep — happy-path adjacency
// ---------------------------------------------------------------------------

describe('OnboardingService.completeStep — adjacent transitions', () => {
  const ORDERED = [
    ['identity_pending', 'identity_complete'],
    ['identity_complete', 'mfa_pending'],
    ['mfa_pending', 'mfa_complete'],
    ['mfa_complete', 'role_pending'],
    ['role_pending', 'role_complete'],
    ['role_complete', 'workspace_pending'],
    ['workspace_pending', 'workspace_complete'],
    ['workspace_complete', 'activated']
  ];

  it.each(ORDERED)(
    'transitions %s → %s via a TOCTOU-safe conditional update',
    async (from, to) => {
      setupFindById({ onboardingState: from });
      setupFindOneAndUpdate({ onboardingState: to });

      const result = await onboardingService.completeStep(USER_ID, to);

      expect(result).toEqual({ state: to });

      // The filter MUST include `_id` AND the previous state. This is
      // the conditional-write contract that defends against TOCTOU
      // races between concurrent callers.
      expect(mockFindOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, options] = mockFindOneAndUpdate.mock.calls[0];
      expect(filter).toMatchObject({
        _id: USER_ID,
        onboardingState: from
      });
      expect(update.$set.onboardingState).toBe(to);
      expect(options).toEqual({ new: true });
    }
  );
});

// ---------------------------------------------------------------------------
// completeStep — non-adjacent transitions
// ---------------------------------------------------------------------------

describe('OnboardingService.completeStep — non-adjacent transitions', () => {
  /**
   * Generate a thorough set of non-adjacent (from, to) pairs from the
   * full Cartesian product of valid persisted states × valid target
   * states, minus the eight legal edges. Each such pair MUST reject
   * with ONBOARDING_INVALID_TRANSITION.
   */
  const ALL_STATES = [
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
  const VALID_TARGETS = ALL_STATES.filter((s) => s !== 'identity_pending');
  const ADJ = onboardingService.ADJACENCY;

  const NON_ADJACENT_PAIRS = [];
  for (const from of ALL_STATES) {
    for (const to of VALID_TARGETS) {
      if (ADJ[from] !== to) {
        NON_ADJACENT_PAIRS.push([from, to]);
      }
    }
  }

  it.each(NON_ADJACENT_PAIRS)(
    'rejects %s → %s with ONBOARDING_INVALID_TRANSITION',
    async (from, to) => {
      setupFindById({ onboardingState: from });

      let caught;
      try {
        await onboardingService.completeStep(USER_ID, to);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(
        onboardingService.OnboardingInvalidTransitionError
      );
      expect(caught.statusCode).toBe(409);
      expect(caught.code).toBe('ONBOARDING_INVALID_TRANSITION');

      // No conditional update should fire when the adjacency check
      // fails up front — the persisted state is unchanged.
      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
    }
  );

  it('refuses to transition out of the terminal `activated` state', async () => {
    setupFindById({ onboardingState: 'activated' });

    let caught;
    try {
      await onboardingService.completeStep(USER_ID, 'activated');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(
      onboardingService.OnboardingInvalidTransitionError
    );
    expect(caught.code).toBe('ONBOARDING_INVALID_TRANSITION');
    expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// completeStep — unknown / malformed targetStep
// ---------------------------------------------------------------------------

describe('OnboardingService.completeStep — unknown targetStep', () => {
  it.each([
    'not_a_state',
    'IDENTITY_COMPLETE', // case sensitivity
    '',
    'identity_pending' // pending states are NEVER valid destinations
  ])(
    'rejects unknown / invalid step %p without touching the database',
    async (targetStep) => {
      let caught;
      try {
        await onboardingService.completeStep(USER_ID, targetStep);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(
        onboardingService.OnboardingInvalidTransitionError
      );
      expect(caught.code).toBe('ONBOARDING_INVALID_TRANSITION');

      // Validation runs BEFORE the user lookup so an unknown step never
      // reaches the datastore.
      expect(mockFindById).not.toHaveBeenCalled();
      expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
    }
  );

  it.each([null, undefined, 42, {}])(
    'rejects non-string targetStep %p',
    async (targetStep) => {
      let caught;
      try {
        await onboardingService.completeStep(USER_ID, targetStep);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(
        onboardingService.OnboardingInvalidTransitionError
      );
      expect(mockFindById).not.toHaveBeenCalled();
    }
  );
});

// ---------------------------------------------------------------------------
// completeStep — user not found
// ---------------------------------------------------------------------------

describe('OnboardingService.completeStep — user not found', () => {
  it('throws UserNotFoundError when the userId does not resolve', async () => {
    setupFindById(null);

    let caught;
    try {
      await onboardingService.completeStep(USER_ID, 'identity_complete');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(onboardingService.UserNotFoundError);
    expect(caught.statusCode).toBe(404);
    expect(caught.code).toBe('USER_NOT_FOUND');
    expect(mockFindOneAndUpdate).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// completeStep — TOCTOU defense via conditional update
// ---------------------------------------------------------------------------

describe('OnboardingService.completeStep — TOCTOU defense', () => {
  it('rejects when findOneAndUpdate returns null (state raced)', async () => {
    // The user's state was `identity_pending` at read time, so the
    // adjacency check passes, but a concurrent caller has already
    // advanced the row past `identity_pending` by the time the
    // conditional write fires. The filter `{ onboardingState: 'identity_pending' }`
    // matches zero documents and `findOneAndUpdate` returns null.
    setupFindById({ onboardingState: 'identity_pending' });
    setupFindOneAndUpdate(null);

    let caught;
    try {
      await onboardingService.completeStep(USER_ID, 'identity_complete');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(
      onboardingService.OnboardingInvalidTransitionError
    );
    expect(caught.statusCode).toBe(409);
    expect(caught.code).toBe('ONBOARDING_INVALID_TRANSITION');

    // The conditional write WAS attempted — proving the service
    // relies on the database to enforce the invariant rather than
    // trusting the read-time snapshot.
    expect(mockFindOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter] = mockFindOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({
      _id: USER_ID,
      onboardingState: 'identity_pending'
    });
  });
});
