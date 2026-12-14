/**
 * Unit tests for `onboarding.controller.js` (task 11.1).
 *
 * Covers the two handlers wired by `onboarding.routes.js`:
 *
 *   getOnboardingState        — pure delegation to onboardingService.getState
 *   completeOnboardingStep    — pure delegation to onboardingService.completeStep
 *
 * Mapped error envelopes:
 *
 *   OnboardingInvalidTransitionError → 409 ONBOARDING_INVALID_TRANSITION
 *   UserNotFoundError                → 404 USER_NOT_FOUND
 *   anything else                    → 500 INTERNAL_ERROR
 *
 * The service layer is mocked end-to-end so this suite has no Mongo
 * dependency. The mock factory mirrors the structured-error classes
 * exposed by the real service so the controller's `statusCode` + `code`
 * matchers succeed across the module boundary.
 *
 * Validates: Requirements 5.3
 */

'use strict';

// --- Mocks ----------------------------------------------------------------

jest.mock('../../src/services/onboarding.service', () => {
  class UserNotFoundError extends Error {
    constructor(message) {
      super(message || 'User not found.');
      this.name = 'UserNotFoundError';
      this.statusCode = 404;
      this.code = 'USER_NOT_FOUND';
    }
  }
  class OnboardingInvalidTransitionError extends Error {
    constructor(message, details) {
      super(
        message ||
          'The requested onboarding state transition is not permitted.'
      );
      this.name = 'OnboardingInvalidTransitionError';
      this.statusCode = 409;
      this.code = 'ONBOARDING_INVALID_TRANSITION';
      if (details !== undefined) this.details = details;
    }
  }

  return {
    getState: jest.fn(),
    completeStep: jest.fn(),
    UserNotFoundError,
    OnboardingInvalidTransitionError
  };
});

const onboardingController = require('../../src/controllers/onboarding.controller');
const onboardingService = require('../../src/services/onboarding.service');

// --- Helpers --------------------------------------------------------------

const USER_ID = '64b00000000000000000ad11';

function buildRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis()
  };
}

function buildReq({ params = {}, body = {}, query = {} } = {}) {
  return {
    params,
    body,
    query,
    user: { userId: USER_ID, role: 'investigator', email: 'inv@example.com' },
    requestId: 'req-1'
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// getOnboardingState
// ---------------------------------------------------------------------------

describe('OnboardingController.getOnboardingState', () => {
  it('responds 200 with the current state from the service', async () => {
    onboardingService.getState.mockResolvedValue({ state: 'mfa_pending' });

    const req = buildReq();
    const res = buildRes();

    await onboardingController.getOnboardingState(req, res);

    expect(onboardingService.getState).toHaveBeenCalledWith(USER_ID);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ state: 'mfa_pending' });
  });

  it('maps UserNotFoundError to 404 USER_NOT_FOUND', async () => {
    onboardingService.getState.mockRejectedValue(
      new onboardingService.UserNotFoundError()
    );

    const req = buildReq();
    const res = buildRes();

    await onboardingController.getOnboardingState(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USER_NOT_FOUND' })
    );
  });

  it('falls through to 500 INTERNAL_ERROR for unexpected errors', async () => {
    onboardingService.getState.mockRejectedValue(new Error('boom'));

    const req = buildReq();
    const res = buildRes();

    await onboardingController.getOnboardingState(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INTERNAL_ERROR' })
    );
  });
});

// ---------------------------------------------------------------------------
// completeOnboardingStep
// ---------------------------------------------------------------------------

describe('OnboardingController.completeOnboardingStep', () => {
  it('responds 200 with the new state on a successful adjacent transition', async () => {
    onboardingService.completeStep.mockResolvedValue({
      state: 'identity_complete'
    });

    const req = buildReq({ params: { step: 'identity_complete' } });
    const res = buildRes();

    await onboardingController.completeOnboardingStep(req, res);

    expect(onboardingService.completeStep).toHaveBeenCalledWith(
      USER_ID,
      'identity_complete'
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ state: 'identity_complete' });
  });

  it('maps OnboardingInvalidTransitionError to 409 with details', async () => {
    onboardingService.completeStep.mockRejectedValue(
      new onboardingService.OnboardingInvalidTransitionError(
        'Onboarding state transition is not adjacent.',
        { from: 'identity_pending', to: 'workspace_complete' }
      )
    );

    const req = buildReq({ params: { step: 'workspace_complete' } });
    const res = buildRes();

    await onboardingController.completeOnboardingStep(req, res);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'ONBOARDING_INVALID_TRANSITION',
        details: { from: 'identity_pending', to: 'workspace_complete' }
      })
    );
  });

  it('maps OnboardingInvalidTransitionError without details correctly', async () => {
    onboardingService.completeStep.mockRejectedValue(
      new onboardingService.OnboardingInvalidTransitionError()
    );

    const req = buildReq({ params: { step: 'identity_complete' } });
    const res = buildRes();

    await onboardingController.completeOnboardingStep(req, res);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ONBOARDING_INVALID_TRANSITION' })
    );
  });

  it('maps UserNotFoundError to 404 USER_NOT_FOUND', async () => {
    onboardingService.completeStep.mockRejectedValue(
      new onboardingService.UserNotFoundError()
    );

    const req = buildReq({ params: { step: 'identity_complete' } });
    const res = buildRes();

    await onboardingController.completeOnboardingStep(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USER_NOT_FOUND' })
    );
  });

  it('falls through to 500 INTERNAL_ERROR for unexpected errors', async () => {
    onboardingService.completeStep.mockRejectedValue(new Error('boom'));

    const req = buildReq({ params: { step: 'identity_complete' } });
    const res = buildRes();

    await onboardingController.completeOnboardingStep(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'INTERNAL_ERROR' })
    );
  });

  it('passes the :step URL parameter through verbatim to the service', async () => {
    onboardingService.completeStep.mockResolvedValue({ state: 'activated' });

    const req = buildReq({ params: { step: 'activated' } });
    const res = buildRes();

    await onboardingController.completeOnboardingStep(req, res);

    expect(onboardingService.completeStep).toHaveBeenCalledWith(
      USER_ID,
      'activated'
    );
  });
});
