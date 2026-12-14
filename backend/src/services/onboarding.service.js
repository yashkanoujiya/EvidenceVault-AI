/**
 * OnboardingService (task 11.1)
 *
 * Implements the persistent onboarding state machine described by
 * Requirement 5.3 of the auth-onboarding-completion feature. The state
 * machine has nine ordered states; each state may only transition to the
 * single state immediately following it in the chain:
 *
 *   identity_pending → identity_complete → mfa_pending →
 *   mfa_complete    → role_pending      → role_complete →
 *   workspace_pending → workspace_complete → activated
 *
 * The `:step` URL parameter is the *destination* state (the state the
 * user wishes to transition INTO), so the API surface is symmetric with
 * the user-visible "complete the X step" action: `POST
 * /api/onboarding/state/identity_complete/complete` advances a user from
 * `identity_pending` to `identity_complete`.
 *
 * Two error classes are exported so the controller can map service
 * errors to the canonical envelope without needing `instanceof` checks
 * across module boundaries:
 *
 *   UserNotFoundError              → HTTP 404 USER_NOT_FOUND
 *   OnboardingInvalidTransitionError → HTTP 409 ONBOARDING_INVALID_TRANSITION
 *
 * Atomicity (Requirement 5.3): the state update uses
 * `User.findOneAndUpdate` with the *previous* state as part of the
 * filter. A successful match-and-update is a single conditional write,
 * so two concurrent requests cannot both observe `previous` and both
 * commit `targetStep`; whichever update lands first changes the document
 * out from under the second, and the second sees `null` and fails with
 * `ONBOARDING_INVALID_TRANSITION`. This is the classic TOCTOU defense
 * the design calls for.
 *
 * Requirements: 5.3
 */

'use strict';

const User = require('../models/User');

// ----- Constants ------------------------------------------------------------

/**
 * Adjacency map for the onboarding state machine. The keys are the
 * "previous" states and the values are the single state each may
 * transition INTO. `activated` is intentionally absent as a key — it is
 * a terminal state; any attempt to transition out of it is rejected.
 *
 * The set of valid `targetStep` values is therefore:
 *   `Object.values(ADJACENCY) ∪ { 'activated' }`
 * which collapses to: every state except `identity_pending` (the
 * default initial state, which is never a transition target).
 */
const ADJACENCY = Object.freeze({
  identity_pending: 'identity_complete',
  identity_complete: 'mfa_pending',
  mfa_pending: 'mfa_complete',
  mfa_complete: 'role_pending',
  role_pending: 'role_complete',
  role_complete: 'workspace_pending',
  workspace_pending: 'workspace_complete',
  workspace_complete: 'activated'
});

/**
 * The complete set of legal `targetStep` values: every value in the
 * adjacency map, plus the terminal `activated`. Frozen so any future
 * mutation produces a runtime error instead of a silent data drift.
 */
const VALID_TARGET_STEPS = Object.freeze(
  new Set([...Object.values(ADJACENCY), 'activated'])
);

// ----- Errors ---------------------------------------------------------------

/**
 * Structured error type emitted when the supplied `userId` does not
 * resolve to a persisted user. Carries `statusCode: 404` and
 * `code: 'USER_NOT_FOUND'` so the controller can map it to the canonical
 * envelope without an `instanceof` check.
 */
class UserNotFoundError extends Error {
  constructor(message) {
    super(message || 'User not found.');
    this.name = 'UserNotFoundError';
    this.statusCode = 404;
    this.code = 'USER_NOT_FOUND';
  }
}

/**
 * Structured error type emitted when:
 *
 *   - The supplied `targetStep` is not a known state, OR
 *   - The supplied `targetStep` is not the unique adjacent successor of
 *     the user's current `onboardingState`, OR
 *   - The TOCTOU-safe conditional update returned `null`, indicating the
 *     user's state changed between the read and the write.
 *
 * Carries `statusCode: 409` and `code: 'ONBOARDING_INVALID_TRANSITION'`.
 * The `details` field carries `{ from, to }` (when known) so the admin
 * UI can render a precise error message; the field is intentionally
 * optional because the unknown-step case has no `from` to report.
 */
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

// ----- Public API -----------------------------------------------------------

/**
 * Load the current onboarding state for a user.
 *
 * @param {string|object} userId
 * @returns {Promise<{ state: string }>}
 * @throws {UserNotFoundError} when `userId` does not resolve to a user.
 */
async function getState(userId) {
  // Project only the field we need so the response cannot accidentally
  // leak credential or MFA material if the caller forgets to strip it.
  const user = await User.findById(userId).select('onboardingState').lean();
  if (!user) {
    throw new UserNotFoundError();
  }
  return { state: user.onboardingState };
}

/**
 * Advance a user's onboarding state to `targetStep` if and only if
 * `targetStep` is the unique adjacent successor of the user's current
 * state.
 *
 * Behaviour (Requirement 5.3):
 *
 *   1. `targetStep` must be a known state. If not, the call rejects
 *      with `OnboardingInvalidTransitionError` carrying the supplied
 *      value in `details.to` for diagnostic purposes. Validating BEFORE
 *      the user lookup keeps the failure mode constant for unknown-step
 *      requests regardless of whether the user exists.
 *
 *   2. The user is loaded; if absent, `UserNotFoundError` is thrown.
 *
 *   3. The adjacency map is consulted: `ADJACENCY[user.onboardingState]`
 *      must equal `targetStep`. If not, `OnboardingInvalidTransitionError`
 *      is thrown without any datastore mutation. This branch covers two
 *      cases simultaneously — non-adjacent transitions AND the
 *      `activated` terminal state (because `ADJACENCY.activated` is
 *      `undefined`, every transition out of `activated` fails here).
 *
 *   4. The state is updated via a conditional `findOneAndUpdate`. The
 *      filter requires `_id` AND `onboardingState === previous`; if the
 *      row's state has shifted between step 2 and this step, the update
 *      matches zero documents and `findOneAndUpdate` returns `null`. We
 *      treat that as `OnboardingInvalidTransitionError` because the
 *      caller's view of the world is stale (TOCTOU defense).
 *
 * The conditional update is atomic: a successful return guarantees the
 * persisted state is now `targetStep`. Two concurrent callers attempting
 * the same valid transition will race; the loser sees `null` and is
 * rejected with `ONBOARDING_INVALID_TRANSITION` rather than silently
 * applying the same transition twice.
 *
 * @param {string|object} userId
 * @param {string} targetStep
 * @returns {Promise<{ state: string }>}
 * @throws {UserNotFoundError}
 * @throws {OnboardingInvalidTransitionError}
 */
async function completeStep(userId, targetStep) {
  // 1. Reject unknown destination states up front. Note that
  //    `identity_pending` is intentionally NOT a valid destination — no
  //    transition lands the user there, it is only the default initial
  //    state.
  if (typeof targetStep !== 'string' || !VALID_TARGET_STEPS.has(targetStep)) {
    throw new OnboardingInvalidTransitionError(
      'Unknown onboarding state.',
      { to: targetStep }
    );
  }

  // 2. Load current state.
  const user = await User.findById(userId).select('onboardingState').lean();
  if (!user) {
    throw new UserNotFoundError();
  }

  const previous = user.onboardingState;

  // 3. Adjacency check. `ADJACENCY[previous]` is `undefined` for the
  //    terminal `activated` state and for any persisted state outside
  //    the enum (which schema-level validation should already prevent
  //    — defensive check).
  if (ADJACENCY[previous] !== targetStep) {
    throw new OnboardingInvalidTransitionError(
      'Onboarding state transition is not adjacent.',
      { from: previous, to: targetStep }
    );
  }

  // 4. Conditional update — atomic compare-and-set on `onboardingState`.
  //    Returning the post-update document keeps the response shape
  //    consistent with `getState` and avoids a follow-up read.
  const updated = await User.findOneAndUpdate(
    { _id: userId, onboardingState: previous },
    { $set: { onboardingState: targetStep, updatedAt: new Date() } },
    { new: true }
  )
    .select('onboardingState')
    .lean();

  if (!updated) {
    // The document either disappeared (deleted between read and write)
    // or its state shifted — both are TOCTOU failures from the caller's
    // perspective. Per the design, we treat this as
    // ONBOARDING_INVALID_TRANSITION so the wire surface is uniform and
    // we do not leak the difference between "user vanished" and "state
    // raced" to a public client.
    throw new OnboardingInvalidTransitionError(
      'Onboarding state changed concurrently; please retry.',
      { from: previous, to: targetStep }
    );
  }

  return { state: updated.onboardingState };
}

// ----- Exports --------------------------------------------------------------

module.exports = {
  getState,
  completeStep,
  ADJACENCY,
  VALID_TARGET_STEPS,
  UserNotFoundError,
  OnboardingInvalidTransitionError
};
