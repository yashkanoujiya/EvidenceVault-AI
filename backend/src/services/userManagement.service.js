/**
 * UserManagementService
 *
 * Administrative CRUD over users for the auth-onboarding-completion feature.
 * Only the `admin` role may invoke the orchestration entry points exposed
 * here (RBAC enforced at the route layer); this service implements the
 * business rules behind the `/api/users` endpoint family.
 *
 * Public surface implemented in this task (9.1, 9.3):
 *
 *   async function list({ role, isDisabled, mfaEnabled, q, limit, skip })
 *     -> { users: Array<Object>, total: number, limit: number, skip: number }
 *
 *   async function create({ email, firstName, lastName, role, temporaryPassword, actorId })
 *     -> { user: Object, temporaryPassword: string }
 *       The temporary password (whether supplied or auto-generated) is
 *       returned exactly once for the admin UI to surface to the operator.
 *       `mustChangePassword` is always `true` on the created user.
 *       Email uniqueness is enforced case-insensitively (Requirement 4.16);
 *       a duplicate produces HTTP 409 `EMAIL_EXISTS`.
 *
 * Behaviour (Requirement 4.3):
 *   - `limit` defaults to 25 and is clamped to the inclusive range [1, 100];
 *     values outside that range are rejected with HTTP 400
 *     `VALIDATION_ERROR`.
 *   - `skip` defaults to 0 and must be a non-negative integer; negative
 *     values are rejected with HTTP 400 `VALIDATION_ERROR`.
 *   - `role`, when supplied, must be one of the existing role enumeration
 *     (`investigator`, `reviewer`, `admin`); other values are rejected
 *     with HTTP 400 `VALIDATION_ERROR`.
 *   - `isDisabled` and `mfaEnabled` are applied only when supplied as
 *     proper booleans. Non-boolean (and undefined) values are ignored,
 *     not rejected — this matches the "optional filters" intent of the
 *     requirement.
 *   - `q`, when a non-empty string, is treated as a case-insensitive
 *     substring against any of `email`, `firstName`, or `lastName`. Regex
 *     metacharacters in `q` are escaped so the substring match is literal
 *     and the input cannot inject a regex pattern.
 *   - Sensitive fields are stripped from results: `passwordHash`,
 *     `mfaSecretCiphertext`, `mfaSecretIv`, `mfaSecretTag`,
 *     `recoveryCodeHashes`.
 *
 * Errors are emitted as a structured `ValidationError` with `statusCode`
 * and `code` so the global `errorHandler.middleware` produces the canonical
 * envelope `{ error, code, details, timestamp, requestId }`.
 *
 * Requirements: 4.3, 4.4, 4.16
 */

'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

const User = require('../models/User');
const sessionService = require('./session.service');
const mfaService = require('./mfa.service');
const passwordRecoveryService = require('./passwordRecovery.service');

// ----- Constants -------------------------------------------------------------

/**
 * Valid role values, mirroring the User model's role enum. Kept inline so a
 * future role addition fails the test suite at the obvious place.
 */
const VALID_ROLES = Object.freeze(['investigator', 'reviewer', 'admin']);

/** Default `limit` when the caller omits the parameter (Requirement 4.3). */
const DEFAULT_LIMIT = 25;

/** Inclusive maximum for `limit` (Requirement 4.3). */
const MAX_LIMIT = 100;

/** Inclusive minimum for `limit`. Zero or negative limits are nonsensical. */
const MIN_LIMIT = 1;

/** Default `skip` when the caller omits the parameter (Requirement 4.3). */
const DEFAULT_SKIP = 0;

/** Inclusive minimum for `skip` (Requirement 4.3). */
const MIN_SKIP = 0;

/**
 * MongoDB projection string passed to `.select()`. Negated form ensures
 * sensitive credential and MFA material is never returned to the admin UI
 * regardless of any future field addition that might match a positive
 * include list.
 */
const SENSITIVE_FIELDS_PROJECTION =
  '-passwordHash -mfaSecretCiphertext -mfaSecretIv -mfaSecretTag -recoveryCodeHashes';

// ----- Constants for `create` (Requirement 4.4) -----------------------------

/** RFC 5321-compatible upper bound on email-address length. */
const EMAIL_MAX_LENGTH = 254;

/** Lower / upper bounds on first/last name length. */
const NAME_MIN_LENGTH = 1;
const NAME_MAX_LENGTH = 64;

/** Lower / upper bounds on `temporaryPassword`, when supplied. */
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

/** Length of the auto-generated temporary password when none is supplied. */
const GENERATED_PASSWORD_LENGTH = 16;

/**
 * Alphabet used for the auto-generated temporary password — `[A-Za-z0-9]`
 * exactly as Requirement 4.4 mandates. 62 characters → 5.954 bits per
 * character; a 16-character password carries ≈ 95.3 bits of entropy, well
 * above the 80-bit floor for short-lived admin onboarding credentials.
 */
const PASSWORD_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * bcrypt cost factor for the temporary password. Mirrors the value used
 * by `auth.controller.register` so a created-by-admin user is
 * indistinguishable from a self-registered user in terms of stored hash
 * cost.
 */
const PASSWORD_BCRYPT_COST = 12;

/**
 * Lightweight email-format heuristic. We deliberately keep the regex
 * simple — Requirement 4.4 demands a syntactically valid email of at most
 * 254 characters but does not specify a particular grammar, and full
 * RFC 5322 validation is hostile in practice. The check rejects empty
 * local-part, missing `@`, and missing dotted host part, which covers the
 * common-case typos the admin UI is most likely to produce.
 */
const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Fields stripped from the `User` document before it is returned by
 * `create`. Mirrors the projection used by `list` and the
 * `User.toJSON` strip-list, so the create response cannot accidentally
 * surface the freshly-hashed credential or any MFA material.
 */
const SENSITIVE_USER_FIELDS = Object.freeze([
  'passwordHash',
  'mfaSecretCiphertext',
  'mfaSecretIv',
  'mfaSecretTag',
  'recoveryCodeHashes'
]);

// ----- Errors ----------------------------------------------------------------

/**
 * Structured error type emitted by this service for input-validation
 * failures. The global `errorHandler.middleware` looks at `statusCode` and
 * `code` (and optional `details`) to produce the canonical envelope.
 *
 * Always carries `statusCode: 400` and `code: 'VALIDATION_ERROR'`
 * (Requirement 4.3).
 */
class ValidationError extends Error {
  /**
   * @param {string} message Human-readable explanation.
   * @param {object} [details] Optional structured details, typically
   *   `{ field, value }` so the controller can surface a precise UI hint.
   */
  constructor(message, details) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
    this.code = 'VALIDATION_ERROR';
    if (details !== undefined) this.details = details;
  }
}

/**
 * Structured error type emitted by `create` when an attempt is made to
 * create a user whose email already exists (case-insensitive). Maps to
 * HTTP 409 `EMAIL_EXISTS` per Requirement 4.16. The error is intentionally
 * coarse — we never disclose which user the email belongs to.
 */
class EmailExistsError extends Error {
  constructor(message) {
    super(message || 'A user with this email already exists.');
    this.name = 'EmailExistsError';
    this.statusCode = 409;
    this.code = 'EMAIL_EXISTS';
  }
}

/**
 * Structured error type emitted by `update` when the supplied target id
 * does not match any persisted user. Maps to HTTP 404 `USER_NOT_FOUND`
 * per Requirement 4.14. The error is intentionally coarse — we never
 * disclose whether the id was malformed or simply unknown.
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
 * Structured error type emitted by `update` when the requested change
 * would leave the platform with zero `(role: 'admin', isDisabled: false)`
 * users. Maps to HTTP 409 `LAST_ADMIN_PROTECTED` per Requirement 4.15.
 *
 * The check is performed inside a Mongo transaction (when transactions are
 * available) so a TOCTOU race between two concurrent admin demotions
 * cannot lock the platform out of its admin role.
 */
class LastAdminProtectedError extends Error {
  constructor(message) {
    super(
      message ||
        'This change would leave the platform with no enabled administrators.'
    );
    this.name = 'LastAdminProtectedError';
    this.statusCode = 409;
    this.code = 'LAST_ADMIN_PROTECTED';
  }
}

// ----- Helpers ---------------------------------------------------------------

/**
 * Escape regex metacharacters so a user-supplied substring is matched
 * literally. Without this, an input of `.*` would match every record and an
 * input of `(` would throw a `SyntaxError` from the regex engine.
 *
 * Reference: the standard MDN-recommended escape set. Kept inline so the
 * service has no dependency on a regex utility module.
 *
 * @param {string} input
 * @returns {string} regex-safe string
 */
function escapeRegex(input) {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Resolve and validate the `limit` parameter. Returns the integer to use.
 * Throws a `ValidationError` when the supplied value is non-integer,
 * non-finite, or outside `[MIN_LIMIT, MAX_LIMIT]`.
 *
 * `undefined` and `null` resolve to `DEFAULT_LIMIT`. Strings that parse
 * cleanly to integers are accepted (so `req.query.limit = '25'` works
 * without the controller having to coerce first).
 *
 * @param {*} raw
 * @returns {number}
 */
function resolveLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_LIMIT;

  const parsed =
    typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw new ValidationError(
      `limit must be an integer between ${MIN_LIMIT} and ${MAX_LIMIT}`,
      { field: 'limit', value: raw }
    );
  }
  if (parsed < MIN_LIMIT || parsed > MAX_LIMIT) {
    throw new ValidationError(
      `limit must be between ${MIN_LIMIT} and ${MAX_LIMIT}`,
      { field: 'limit', value: parsed }
    );
  }
  return parsed;
}

/**
 * Resolve and validate the `skip` parameter. Returns the integer to use.
 * Throws a `ValidationError` when the supplied value is non-integer,
 * non-finite, or negative.
 *
 * @param {*} raw
 * @returns {number}
 */
function resolveSkip(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_SKIP;

  const parsed =
    typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw new ValidationError(
      `skip must be a non-negative integer`,
      { field: 'skip', value: raw }
    );
  }
  if (parsed < MIN_SKIP) {
    throw new ValidationError(
      `skip must be greater than or equal to ${MIN_SKIP}`,
      { field: 'skip', value: parsed }
    );
  }
  return parsed;
}

/**
 * Resolve and validate the `role` filter. Returns the value to apply to the
 * Mongo filter, or `undefined` if no role filter should be applied.
 *
 * Throws a `ValidationError` when `role` is supplied but does not match the
 * existing role enumeration.
 *
 * @param {*} raw
 * @returns {string|undefined}
 */
function resolveRoleFilter(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || !VALID_ROLES.includes(raw)) {
    throw new ValidationError(
      `role must be one of: ${VALID_ROLES.join(', ')}`,
      { field: 'role', value: raw }
    );
  }
  return raw;
}

/**
 * Build the Mongo filter object from the validated parameters. Boolean
 * filters are applied only when supplied as proper booleans; `q` is
 * rendered as a case-insensitive `$or` against the three searchable fields
 * with regex metacharacters escaped.
 *
 * @param {object} params
 * @param {string|undefined} params.role
 * @param {*} params.isDisabled
 * @param {*} params.mfaEnabled
 * @param {*} params.q
 * @returns {object} Mongo filter
 */
function buildFilter({ role, isDisabled, mfaEnabled, q }) {
  const filter = {};

  if (role !== undefined) {
    filter.role = role;
  }
  if (typeof isDisabled === 'boolean') {
    filter.isDisabled = isDisabled;
  }
  if (typeof mfaEnabled === 'boolean') {
    filter.mfaEnabled = mfaEnabled;
  }
  if (typeof q === 'string' && q.trim().length > 0) {
    const safe = escapeRegex(q.trim());
    filter.$or = [
      { email: { $regex: safe, $options: 'i' } },
      { firstName: { $regex: safe, $options: 'i' } },
      { lastName: { $regex: safe, $options: 'i' } }
    ];
  }

  return filter;
}

// ----- Public API ------------------------------------------------------------

/**
 * List users matching the supplied filters.
 *
 * Defaults (Requirement 4.3):
 *   - `limit` → 25 (capped at 100)
 *   - `skip`  → 0
 *
 * Validation errors (HTTP 400 `VALIDATION_ERROR`):
 *   - `limit` outside [1, 100]
 *   - `skip` < 0
 *   - `role` outside ['investigator', 'reviewer', 'admin']
 *   - non-integer `limit` / `skip`
 *
 * Sensitive fields stripped from each returned user document:
 *   - `passwordHash`
 *   - `mfaSecretCiphertext`
 *   - `mfaSecretIv`
 *   - `mfaSecretTag`
 *   - `recoveryCodeHashes`
 *
 * `q` performs a case-insensitive substring match against `email`,
 * `firstName`, and `lastName`. Regex metacharacters are escaped so the
 * substring matches literally.
 *
 * @param {object} params
 * @param {string} [params.role]      One of VALID_ROLES.
 * @param {boolean} [params.isDisabled]
 * @param {boolean} [params.mfaEnabled]
 * @param {string} [params.q]         Substring to match.
 * @param {number} [params.limit=25]  1..100.
 * @param {number} [params.skip=0]    >= 0.
 * @returns {Promise<{ users: object[], total: number, limit: number, skip: number }>}
 */
async function list({
  role,
  isDisabled,
  mfaEnabled,
  q,
  limit,
  skip
} = {}) {
  // Validation runs before any datastore touch so a malformed request
  // can never observe partial query work.
  const resolvedRole = resolveRoleFilter(role);
  const resolvedLimit = resolveLimit(limit);
  const resolvedSkip = resolveSkip(skip);

  const filter = buildFilter({
    role: resolvedRole,
    isDisabled,
    mfaEnabled,
    q
  });

  // Total count and page fetch run in parallel — they share the same
  // filter and have no ordering dependency.
  const [users, total] = await Promise.all([
    User.find(filter)
      .select(SENSITIVE_FIELDS_PROJECTION)
      .skip(resolvedSkip)
      .limit(resolvedLimit)
      .lean(),
    User.countDocuments(filter)
  ]);

  return {
    users,
    total,
    limit: resolvedLimit,
    skip: resolvedSkip
  };
}

// ----- `create` helpers (Requirement 4.4) ----------------------------------

/**
 * Generate a 16-character temporary password drawn from `[A-Za-z0-9]`
 * using `crypto.randomInt` for cryptographic-quality random indices.
 *
 * `crypto.randomInt(0, n)` returns a uniformly-distributed integer in
 * `[0, n)`; iterating once per character avoids the modulo bias that
 * plagues `crypto.randomBytes(...) % alphabet.length` style generators.
 *
 * @returns {string}
 */
function generateTemporaryPassword() {
  let out = '';
  for (let i = 0; i < GENERATED_PASSWORD_LENGTH; i += 1) {
    const idx = crypto.randomInt(0, PASSWORD_ALPHABET.length);
    out += PASSWORD_ALPHABET.charAt(idx);
  }
  return out;
}

/**
 * Validate the `email` input. Trims surrounding whitespace, requires a
 * non-empty string of at most `EMAIL_MAX_LENGTH` characters that matches
 * the lightweight `EMAIL_FORMAT_REGEX`. Returns the trimmed (but not
 * lowercased) value so the caller can keep the original casing for any
 * audit trail while the persisted form remains case-folded.
 *
 * @param {*} raw
 * @returns {string}
 */
function validateEmail(raw) {
  if (typeof raw !== 'string') {
    throw new ValidationError('email is required', { field: 'email', value: raw });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ValidationError('email is required', { field: 'email' });
  }
  if (trimmed.length > EMAIL_MAX_LENGTH) {
    throw new ValidationError(
      `email must be at most ${EMAIL_MAX_LENGTH} characters`,
      { field: 'email' }
    );
  }
  if (!EMAIL_FORMAT_REGEX.test(trimmed)) {
    throw new ValidationError('email is not a valid email address', {
      field: 'email'
    });
  }
  return trimmed;
}

/**
 * Validate `firstName` / `lastName`. Trims surrounding whitespace and
 * requires the resulting string length to fall within
 * `[NAME_MIN_LENGTH, NAME_MAX_LENGTH]`.
 *
 * @param {*} raw
 * @param {'firstName'|'lastName'} field
 * @returns {string}
 */
function validateName(raw, field) {
  if (typeof raw !== 'string') {
    throw new ValidationError(`${field} is required`, { field, value: raw });
  }
  const trimmed = raw.trim();
  if (trimmed.length < NAME_MIN_LENGTH || trimmed.length > NAME_MAX_LENGTH) {
    throw new ValidationError(
      `${field} must be between ${NAME_MIN_LENGTH} and ${NAME_MAX_LENGTH} characters`,
      { field }
    );
  }
  return trimmed;
}

/**
 * Validate the `role` input. Requires the value to be one of
 * `VALID_ROLES`. Differs from the `list` filter in that `role` is
 * mandatory here.
 *
 * @param {*} raw
 * @returns {string}
 */
function validateRole(raw) {
  if (typeof raw !== 'string' || !VALID_ROLES.includes(raw)) {
    throw new ValidationError(
      `role must be one of: ${VALID_ROLES.join(', ')}`,
      { field: 'role', value: raw }
    );
  }
  return raw;
}

/**
 * Validate a supplied `temporaryPassword`. When the caller omits the
 * field (undefined / null / empty string) this helper returns `null`
 * to signal that a random password should be generated. When supplied,
 * the value must be a string of length in `[PASSWORD_MIN_LENGTH,
 * PASSWORD_MAX_LENGTH]`.
 *
 * @param {*} raw
 * @returns {string|null}
 */
function validateTemporaryPassword(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new ValidationError(
      `temporaryPassword must be a string between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters`,
      { field: 'temporaryPassword' }
    );
  }
  if (raw.length < PASSWORD_MIN_LENGTH || raw.length > PASSWORD_MAX_LENGTH) {
    throw new ValidationError(
      `temporaryPassword must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters`,
      { field: 'temporaryPassword' }
    );
  }
  return raw;
}

/**
 * Strip sensitive credential / MFA material from a User document before
 * returning it to the admin UI. Accepts either a Mongoose document or a
 * plain object; returns a plain object suitable for JSON serialization.
 *
 * @param {object} user
 * @returns {object}
 */
function stripSensitiveFields(user) {
  // Mongoose doc → plain object via toObject; otherwise shallow-clone.
  const plain =
    user && typeof user.toObject === 'function'
      ? user.toObject()
      : { ...user };
  for (const field of SENSITIVE_USER_FIELDS) {
    delete plain[field];
  }
  return plain;
}

/**
 * Create a new user via the admin onboarding flow.
 *
 * Validation (Requirement 4.4):
 *   - `email`             string, ≤ 254 chars, matches `EMAIL_FORMAT_REGEX`
 *   - `firstName`         string, trimmed length in [1, 64]
 *   - `lastName`          string, trimmed length in [1, 64]
 *   - `role`              one of `VALID_ROLES`
 *   - `temporaryPassword` optional string of length in [8, 128]
 *
 * Behaviour:
 *   - When `temporaryPassword` is omitted, a 16-character password is
 *     generated from `[A-Za-z0-9]` using `crypto.randomInt`.
 *   - Email uniqueness is checked case-insensitively (Requirement 4.16);
 *     a duplicate yields HTTP 409 `EMAIL_EXISTS`.
 *   - The created user always has `mustChangePassword=true` so the first
 *     login forces a credential rotation.
 *   - The response includes the temporary password exactly once. The
 *     caller (the controller) is responsible for surfacing it to the
 *     admin UI a single time.
 *
 * @param {object} params
 * @param {string} params.email
 * @param {string} params.firstName
 * @param {string} params.lastName
 * @param {string} params.role
 * @param {string} [params.temporaryPassword]
 * @param {string} [params.actorId] Reserved for audit-bound usage by the
 *   `withAudit` wrapper at the controller layer; unused here so the
 *   service stays free of audit-chain side effects.
 * @returns {Promise<{ user: object, temporaryPassword: string }>}
 */
// eslint-disable-next-line no-unused-vars
async function create({ email, firstName, lastName, role, temporaryPassword, actorId } = {}) {
  // 1-4. Validate every input before any datastore touch so a malformed
  //      request can never observe partial work or leak existence by
  //      timing.
  const validatedEmail = validateEmail(email);
  const validatedFirstName = validateName(firstName, 'firstName');
  const validatedLastName = validateName(lastName, 'lastName');
  const validatedRole = validateRole(role);
  const suppliedPassword = validateTemporaryPassword(temporaryPassword);
  const finalPassword =
    suppliedPassword !== null ? suppliedPassword : generateTemporaryPassword();

  const lowercasedEmail = validatedEmail.toLowerCase();

  // 5. Case-insensitive uniqueness check (Requirement 4.16). Because the
  //    User schema lowercases on write, a single equality check against
  //    the lowercased email is sufficient.
  const existing = await User.findOne({ email: lowercasedEmail });
  if (existing) {
    throw new EmailExistsError();
  }

  // 6. Hash the temporary password with the same cost factor used by
  //    self-registration so admin-created and self-registered users
  //    are indistinguishable at the storage layer.
  const passwordHash = await bcrypt.hash(finalPassword, PASSWORD_BCRYPT_COST);

  // 7. Persist the user. `mustChangePassword=true` is mandatory per
  //    Requirement 4.4; explicit assignment guards against any future
  //    schema-level default change.
  const created = await User.create({
    email: lowercasedEmail,
    passwordHash,
    role: validatedRole,
    firstName: validatedFirstName,
    lastName: validatedLastName,
    mustChangePassword: true
  });

  // 8-9. Return a stripped record alongside the temporary password
  //      exactly once.
  return {
    user: stripSensitiveFields(created),
    temporaryPassword: finalPassword
  };
}

// ----- `update` helpers (task 9.6, Requirements 4.5, 4.6, 4.15) -------------

/**
 * Test whether the supplied error is the standalone-Mongo "transactions
 * unsupported" class. Mirrors the matching helper in
 * `passwordRecovery.service.redeem` so the fallback semantics are
 * consistent across the two services.
 *
 * Standalone Mongo (single-node, no replica set) cannot open multi-document
 * transactions; the driver surfaces this either as a thrown `MongoError`
 * with `codeName: 'IllegalOperation'` / `'NoSuchTransaction'`, or as a
 * plain Error whose message contains one of the two well-known strings.
 *
 * @param {*} err
 * @returns {boolean}
 */
function isUnsupportedTransactionError(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  if (/Transaction numbers are only allowed on a replica set/i.test(msg)) {
    return true;
  }
  if (/Transactions are not supported/i.test(msg)) {
    return true;
  }
  if (
    err.codeName === 'IllegalOperation' ||
    err.codeName === 'NoSuchTransaction'
  ) {
    return true;
  }
  return false;
}

/**
 * Validate the patch object supplied to `update`. Returns a normalised
 * patch containing only the fields that were supplied (and validated);
 * fields absent from the input are absent from the output. The patch is
 * applied "subset only" per Requirement 4.5 — fields not present in the
 * patch are not touched.
 *
 * Validation rules (Requirements 4.5, 4.4):
 *   - `firstName` / `lastName` → trimmed to [1, 64] characters via
 *     `validateName`.
 *   - `role` → must be one of `VALID_ROLES` via `validateRole`.
 *   - `isDisabled` → must be a proper boolean. Strings, numbers, and
 *     null all fail with `VALIDATION_ERROR { field: 'isDisabled' }`.
 *
 * Any other key in the input patch is silently ignored. The admin UI
 * controls the patch shape so this is safer than rejecting unknown keys
 * (which would create a forwards-compatibility headache when the User
 * schema later grows).
 *
 * @param {object} patch
 * @returns {{ firstName?: string, lastName?: string, role?: string, isDisabled?: boolean }}
 */
function validateUpdatePatch(patch) {
  const result = {};
  if (patch === null || patch === undefined) return result;
  if (typeof patch !== 'object') {
    throw new ValidationError('patch must be an object', { field: 'patch' });
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'firstName')) {
    result.firstName = validateName(patch.firstName, 'firstName');
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'lastName')) {
    result.lastName = validateName(patch.lastName, 'lastName');
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'role')) {
    result.role = validateRole(patch.role);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'isDisabled')) {
    if (typeof patch.isDisabled !== 'boolean') {
      throw new ValidationError('isDisabled must be a boolean', {
        field: 'isDisabled',
        value: patch.isDisabled
      });
    }
    result.isDisabled = patch.isDisabled;
  }

  return result;
}

/**
 * Compute the "actual patch" — the subset of `validatedPatch` whose
 * supplied values differ from `currentUser`'s values. Per Requirement 4.5
 * an equal-value supply is a no-op for that field; in particular, an
 * `isDisabled` value that matches the current state must NOT modify
 * `disabledAt` or `disabledBy` (Requirement 4.5) and must NOT trigger a
 * session revocation (Requirement 4.6).
 *
 * @param {object} validatedPatch
 * @param {object} currentUser
 * @returns {{ firstName?: string, lastName?: string, role?: string, isDisabled?: boolean }}
 */
function computeActualPatch(validatedPatch, currentUser) {
  const out = {};
  for (const key of ['firstName', 'lastName', 'role', 'isDisabled']) {
    if (Object.prototype.hasOwnProperty.call(validatedPatch, key)) {
      if (validatedPatch[key] !== currentUser[key]) {
        out[key] = validatedPatch[key];
      }
    }
  }
  return out;
}

/**
 * Determine the disabled-state transition implied by `actualPatch`. Returns:
 *   - `'disable'` when `isDisabled` transitions `false → true`
 *   - `'enable'` when `isDisabled` transitions `true → false`
 *   - `null` when `isDisabled` is not part of the actual patch (either
 *     absent from the patch entirely or supplied with the same value as
 *     the current state).
 *
 * @param {object} actualPatch
 * @param {object} currentUser
 * @returns {'disable'|'enable'|null}
 */
function computeDisableTransition(actualPatch, currentUser) {
  if (!Object.prototype.hasOwnProperty.call(actualPatch, 'isDisabled')) {
    return null;
  }
  if (actualPatch.isDisabled === true && currentUser.isDisabled === false) {
    return 'disable';
  }
  if (actualPatch.isDisabled === false && currentUser.isDisabled === true) {
    return 'enable';
  }
  // computeActualPatch already filtered out equal-value supplies, so this
  // branch is unreachable in practice; defensively return null.
  return null;
}

/**
 * Build the Mongo `$set` document applied by `update`. Combines the
 * differing subset of `firstName | lastName | role | isDisabled` with the
 * `disabledAt | disabledBy` transitions implied by a `false → true` or
 * `true → false` shift on `isDisabled` (Requirement 4.5).
 *
 * - `disable`  →  `disabledAt = now`, `disabledBy = actorId`
 * - `enable`   →  `disabledAt = null`, `disabledBy = null`
 * - `null`     →  no transition fields touched
 *
 * @param {object} actualPatch
 * @param {'disable'|'enable'|null} disableTransition
 * @param {string|object|null} actorId
 * @returns {object}
 */
function buildUpdateSet(actualPatch, disableTransition, actorId) {
  const set = { ...actualPatch };

  if (disableTransition === 'disable') {
    set.disabledAt = new Date();
    set.disabledBy = actorId || null;
  } else if (disableTransition === 'enable') {
    set.disabledAt = null;
    set.disabledBy = null;
  }

  // Always bump updatedAt so the admin UI's "last modified" surface
  // reflects the change. The User schema's pre-save hook does this for
  // `.save()` writes, but findOneAndUpdate / updateOne bypass that hook.
  set.updatedAt = new Date();

  return set;
}

/**
 * Determine whether the proposed change would demote or disable the
 * current user *if* the current user is the platform's only enabled
 * admin. The actual count check happens in `update` once we know the
 * answer here is `true` — this helper just decides whether the
 * countDocuments call is necessary at all (saves a round-trip in the
 * common case where the patch leaves admin-status alone).
 *
 * Per Requirement 4.15 the protected condition is: current user has
 * `(role: 'admin', isDisabled: false)` AND the change would either
 *   - set `role !== 'admin'`, or
 *   - set `isDisabled === true`.
 *
 * @param {object} actualPatch
 * @param {object} currentUser
 * @returns {boolean}
 */
function changeCouldDropLastAdmin(actualPatch, currentUser) {
  if (currentUser.role !== 'admin' || currentUser.isDisabled !== false) {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(actualPatch, 'role') &&
    actualPatch.role !== 'admin'
  ) {
    return true;
  }
  if (
    Object.prototype.hasOwnProperty.call(actualPatch, 'isDisabled') &&
    actualPatch.isDisabled === true
  ) {
    return true;
  }
  return false;
}

// ----- Public API: update ---------------------------------------------------

/**
 * Apply an admin-driven partial update to a user document.
 *
 * Behaviour (Requirements 4.5, 4.6, 4.15):
 *   - Only `firstName`, `lastName`, `role`, and `isDisabled` may be patched.
 *     Fields absent from the patch are not touched.
 *   - Validation runs before any datastore touch. Invalid values raise
 *     `ValidationError` (HTTP 400 `VALIDATION_ERROR`).
 *   - A missing `targetId` or a non-existent target user raises
 *     `UserNotFoundError` (HTTP 404 `USER_NOT_FOUND`).
 *   - Equal-value supplies are no-ops for the affected field, including
 *     the `isDisabled` no-op which must NOT touch `disabledAt`,
 *     `disabledBy`, or session revocations (Requirements 4.5, 4.6).
 *   - On `isDisabled` `false → true`: persist `disabledAt = now`,
 *     `disabledBy = actorId`, then post-commit revoke every refresh-token
 *     `jti` belonging to the target user with reason `admin_disable`.
 *   - On `isDisabled` `true → false`: clear `disabledAt` and `disabledBy`;
 *     no session revocation.
 *   - The LAST_ADMIN_PROTECTED check (Requirement 4.15) runs inside a
 *     Mongo transaction together with the write so a TOCTOU race between
 *     two concurrent admin demotions cannot lock the platform out.
 *     Standalone Mongo (no replica set) falls back to the same logical
 *     sequence without a transaction; the `(role:'admin', isDisabled:false)`
 *     count is still re-checked immediately before the write.
 *
 * Failure modes:
 *   - `ValidationError`           → HTTP 400 `VALIDATION_ERROR`
 *   - `UserNotFoundError`         → HTTP 404 `USER_NOT_FOUND`
 *   - `LastAdminProtectedError`   → HTTP 409 `LAST_ADMIN_PROTECTED`
 *
 * @param {string|object} targetId  Mongo `_id` of the user to update.
 * @param {object} patch           Subset of `firstName | lastName | role | isDisabled`.
 * @param {string|object} [actorId] Identifier of the admin performing the
 *   update. Persisted as `disabledBy` on a `false → true` transition.
 * @returns {Promise<{ user: object, disableTransition: 'disable'|'enable'|null }>}
 */
async function update(targetId, patch, actorId) {
  // 1. Reject missing/empty targetId before any datastore touch. Per
  //    Requirement 4.14 this must surface as USER_NOT_FOUND, not a
  //    ValidationError, so the admin UI's error handling is uniform with
  //    the case where the id is well-formed but unknown.
  if (
    targetId === undefined ||
    targetId === null ||
    (typeof targetId === 'string' && targetId.trim() === '')
  ) {
    throw new UserNotFoundError();
  }

  // 2. Validate the patch shape. Validation runs before any datastore
  //    touch so a malformed request never observes partial work or leaks
  //    user existence by side effect.
  const validatedPatch = validateUpdatePatch(patch || {});

  // 3. Load the current user. We need its current values to compute the
  //    "actual" patch (equal-value no-op semantics) and to decide whether
  //    the last-admin invariant might be violated.
  const currentUser = await User.findById(targetId);
  if (!currentUser) {
    throw new UserNotFoundError();
  }

  // 4. Compute the differing subset and the disable-transition direction.
  const actualPatch = computeActualPatch(validatedPatch, currentUser);
  const disableTransition = computeDisableTransition(actualPatch, currentUser);

  // 5. Short-circuit when the patch is a complete no-op. No DB write, no
  //    session revocation, return the current user as-is. This keeps the
  //    admin UI's "Save" button safe to mash.
  if (Object.keys(actualPatch).length === 0) {
    return {
      user: stripSensitiveFields(currentUser),
      disableTransition: null
    };
  }

  // 6. Compute whether the LAST_ADMIN_PROTECTED check is even relevant.
  //    Most patches leave admin-status alone and can skip the count.
  const needsLastAdminCheck = changeCouldDropLastAdmin(actualPatch, currentUser);

  // 7. Apply the change inside a transaction when transactions are
  //    available; otherwise fall back to the same logical sequence
  //    without one. Either way the `(role:'admin', isDisabled:false)`
  //    count is re-read immediately before the write so a parallel
  //    demotion cannot leave the platform admin-less.
  let session = null;
  let useTransaction = true;
  let updatedUser = null;

  try {
    session = await mongoose.startSession();
  } catch (sessionErr) {
    if (isUnsupportedTransactionError(sessionErr)) {
      session = null;
      useTransaction = false;
    } else {
      throw sessionErr;
    }
  }

  const performUpdate = async (txnSession) => {
    if (needsLastAdminCheck) {
      const remainingAdmins = await User.countDocuments(
        {
          role: 'admin',
          isDisabled: false,
          _id: { $ne: currentUser._id }
        },
        txnSession ? { session: txnSession } : undefined
      );
      if (remainingAdmins === 0) {
        throw new LastAdminProtectedError();
      }
    }

    const updateSet = buildUpdateSet(actualPatch, disableTransition, actorId);

    // Use findOneAndUpdate so we can return the post-write document in a
    // single round-trip. `new: true` returns the updated user; bypassing
    // validators is acceptable because every write we issue here was
    // validated above.
    const opts = { new: true };
    if (txnSession) opts.session = txnSession;

    updatedUser = await User.findOneAndUpdate(
      { _id: currentUser._id },
      { $set: updateSet },
      opts
    );

    if (!updatedUser) {
      // Lost a race with a delete between findById and findOneAndUpdate.
      throw new UserNotFoundError();
    }
  };

  try {
    if (useTransaction && session) {
      try {
        await session.withTransaction(async () => {
          await performUpdate(session);
        });
      } catch (txErr) {
        if (isUnsupportedTransactionError(txErr)) {
          // Standalone Mongo: retry without a transaction. The error class
          // we re-throw on the inner path (LastAdminProtectedError,
          // UserNotFoundError, ValidationError) is preserved by withTransaction
          // and only the unsupported-transaction class falls through here.
          useTransaction = false;
        } else {
          throw txErr;
        }
      }
    }

    if (!useTransaction) {
      await performUpdate(null);
    }
  } finally {
    if (session) {
      try {
        await session.endSession();
      } catch (_endErr) {
        /* nothing useful we can do here */
      }
    }
  }

  // 8. Post-commit: revoke all sessions on a `false → true` transition
  //    (Requirement 4.6). The revocation is intentionally outside the
  //    transaction because SessionRevocation writes are idempotent and
  //    the user is already disabled at this point — any concurrent
  //    refresh attempt would be rejected by the auth middleware before
  //    the revocation lands. A revocation failure here does not roll
  //    back the user update; the auth middleware's `isDisabled` check
  //    is the load-bearing gate.
  if (disableTransition === 'disable') {
    await sessionService.revokeAllForUser({
      userId: targetId,
      reason: 'admin_disable'
    });
  }

  return {
    user: stripSensitiveFields(updatedUser),
    disableTransition
  };
}

// ----- Public API: adminResetMfa / adminTerminateSessions (task 9.9) --------

/**
 * Reset MFA for the target user via the admin path.
 *
 * Behaviour (Requirements 2.10, 4.14):
 *
 *   - When `targetId` is missing/empty/null, throw `UserNotFoundError`
 *     before any datastore touch. The defensive guard mirrors `update`
 *     and the `mfaService.adminReset` flow so a missing id surfaces as
 *     `USER_NOT_FOUND` rather than a 500.
 *   - Otherwise delegate the field clear and session revocation to
 *     `mfaService.adminReset(targetId, actorId)`. That service:
 *       * Atomically clears `mfaEnabled`, `mfaPendingActivation`, the
 *         encrypted secret triple, and `recoveryCodeHashes`.
 *       * Calls `sessionService.revokeAllForUser` with reason
 *         `mfa_reset` (Requirement 2.10).
 *       * Throws `UserNotFoundError` (HTTP 404) when the target does
 *         not exist; no state changes in that case.
 *   - Audit emission for `mfa_reset` (Requirement 2.12) is the
 *     controller's responsibility, applied via `withAudit` at the
 *     `/api/users/:id/mfa/reset` route boundary. This service does NOT
 *     write to the AuditLog directly.
 *
 * @param {string|object} targetId  Target user id whose MFA is reset.
 * @param {string|object} actorId   Acting admin's user id (audited by
 *                                   the controller via `withAudit`).
 * @returns {Promise<{ userId: string }>}
 * @throws {UserNotFoundError} 404 — `targetId` is missing or the user
 *                                   does not exist.
 */
async function adminResetMfa(targetId, actorId) {
  if (
    targetId === undefined ||
    targetId === null ||
    (typeof targetId === 'string' && targetId.trim() === '')
  ) {
    throw new UserNotFoundError();
  }

  const result = await mfaService.adminReset(targetId, actorId);
  return { userId: result.userId };
}

/**
 * Force-terminate every refresh-token session for the target user.
 *
 * Behaviour (Requirements 3.12, 4.14):
 *
 *   1. When `targetId` is missing/empty/null, throw `UserNotFoundError`
 *      before any datastore touch.
 *   2. Verify the target exists via `User.exists({ _id: targetId })`.
 *      A missing target → `UserNotFoundError` (HTTP 404 `USER_NOT_FOUND`)
 *      with no state changes.
 *   3. Call `sessionService.revokeAllForUser({ userId: targetId, reason:
 *      'admin_force_logout' })`. The service inserts one persistent
 *      `SessionRevocation` record per known refresh-token `jti` (or a
 *      sentinel blanket revocation when the in-memory registry is empty)
 *      and returns `{ revoked: n }`.
 *   4. Return `{ userId: targetId, revoked: n }`. The controller surfaces
 *      `{ revoked: n }` to the admin UI per Requirement 3.12.
 *
 * Audit emission for `admin_force_logout` (Requirements 3.12, 4.12) is
 * the controller's responsibility, applied via `withAudit` at the
 * `/api/users/:id/sessions/terminate` route boundary. This service does
 * NOT write to the AuditLog directly.
 *
 * @param {string|object} targetId Target user id whose sessions are
 *                                  being terminated.
 * @param {string|object} actorId  Acting admin's user id (audited by
 *                                  the controller via `withAudit`).
 * @returns {Promise<{ userId: string|object, revoked: number }>}
 * @throws {UserNotFoundError} 404 — `targetId` is missing or the user
 *                                   does not exist.
 */
// eslint-disable-next-line no-unused-vars
async function adminTerminateSessions(targetId, actorId) {
  if (
    targetId === undefined ||
    targetId === null ||
    (typeof targetId === 'string' && targetId.trim() === '')
  ) {
    throw new UserNotFoundError();
  }

  // `User.exists` returns `{ _id }` when matched and `null` otherwise.
  // A missing target must not result in any session revocation —
  // Requirement 4.14 is explicit that a non-matching id leaves session
  // state untouched.
  const exists = await User.exists({ _id: targetId });
  if (!exists) {
    throw new UserNotFoundError();
  }

  const result = await sessionService.revokeAllForUser({
    userId: targetId,
    reason: 'admin_force_logout'
  });

  return {
    userId: targetId,
    revoked: result && typeof result.revoked === 'number' ? result.revoked : 0
  };
}

// ----- Public API: adminForcePasswordReset (task 9.10) ----------------------

/**
 * Force a password reset on the target user via the admin path.
 *
 * Behaviour (Requirements 4.9, 4.12):
 *
 *   1. When `targetId` is missing/empty/null, throw `UserNotFoundError`
 *      before any datastore touch. The defensive guard keeps the wire
 *      shape identical to the case where the id is well-formed but
 *      unknown (Requirement 4.14 contract reused by 4.9), so the admin
 *      UI's error handling is uniform.
 *   2. Load the target via `User.findById(targetId)`. A missing target
 *      → `UserNotFoundError` (HTTP 404 `USER_NOT_FOUND`) with no state
 *      changes. Loading the user (rather than only checking existence)
 *      is required so the dispatch step can pass the email to
 *      `passwordRecoveryService.requestRecovery`.
 *   3. Set `mustChangePassword = true` on the target (Requirement 4.9).
 *      We use `User.updateOne` with an explicit `$set` so any unrelated
 *      fields the admin UI might be holding stale copies of are not
 *      clobbered, and so the User schema's pre-save hook (which only
 *      fires on `.save()`) cannot mask the write.
 *   4. Call `passwordRecoveryService.invalidateAllForUser(targetId)` to
 *      mark every prior unconsumed RecoveryToken as consumed
 *      (Requirement 4.9). This MUST run before the next step so a
 *      stale token sitting in the target's mailbox cannot be redeemed
 *      after the admin action.
 *   5. Issue a fresh RecoveryToken via
 *      `passwordRecoveryService.requestRecovery({ email, requestStartedAt })`.
 *      That service is the single source of truth for token persistence
 *      and email dispatch through the configured `EmailTransport`
 *      (Requirements 1.2, 1.4, 1.12). `requestStartedAt = Date.now()` is
 *      passed for symmetry with the public forgot-password flow even
 *      though the admin path does not need the constant-floor latency
 *      pad — the controller's audit record is what matters here.
 *   6. Call `sessionService.revokeAllForUser({ userId: targetId, reason:
 *      'password_reset' })` so every refresh-token `jti` belonging to
 *      the target is revoked persistently (Requirement 4.9). Reason
 *      `password_reset` matches the SessionRevocation enum and the
 *      cascading-revocation property in Requirement 1.6.
 *   7. Return `{ userId: targetId }`. The controller is responsible for
 *      emitting the single `force_password_reset` audit entry inside
 *      `withAudit` per Requirement 4.12; this service does NOT write
 *      to the AuditLog directly.
 *
 * Effect ordering: the four side effects (mustChangePassword set, prior
 * tokens invalidated, new token + email dispatched, sessions revoked)
 * run sequentially in the order above. Per the design (Audit-bound
 * atomicity), the orchestration runs inside `withAudit` at the
 * controller layer; a failure of any individual step propagates and is
 * recorded as `outcome: failure` against the same `force_password_reset`
 * audit entry.
 *
 * @param {string|object} targetId Target user id whose password is
 *                                  being force-reset.
 * @param {string|object} actorId  Acting admin's user id (audited by
 *                                  the controller via `withAudit`).
 * @returns {Promise<{ userId: string|object }>}
 * @throws {UserNotFoundError} 404 — `targetId` is missing or the user
 *                                   does not exist.
 */
// eslint-disable-next-line no-unused-vars
async function adminForcePasswordReset(targetId, actorId) {
  // 1. Reject missing/empty targetId before any datastore touch. Per
  //    Requirement 4.14 (and 4.9's "if the target user does not exist"
  //    branch) this surfaces as USER_NOT_FOUND with no state changes.
  if (
    targetId === undefined ||
    targetId === null ||
    (typeof targetId === 'string' && targetId.trim() === '')
  ) {
    throw new UserNotFoundError();
  }

  // 2. Load the target. We need the email address for the recovery-
  //    email dispatch in step 5.
  const user = await User.findById(targetId);
  if (!user) {
    throw new UserNotFoundError();
  }

  // 3. Set mustChangePassword=true on the target. Use updateOne so any
  //    unrelated fields are not touched and so the schema's pre-save
  //    hook (which only fires on .save()) cannot mask the write.
  await User.updateOne(
    { _id: targetId },
    { $set: { mustChangePassword: true, updatedAt: new Date() } }
  );

  // 4. Mark every prior unconsumed RecoveryToken as consumed BEFORE
  //    issuing a fresh one, so a stale token in the target's mailbox
  //    cannot be redeemed after the admin action.
  await passwordRecoveryService.invalidateAllForUser(targetId);

  // 5. Issue a new RecoveryToken and dispatch the recovery email. The
  //    PasswordRecoveryService is the single source of truth for
  //    token persistence + email dispatch through the configured
  //    EmailTransport.
  await passwordRecoveryService.requestRecovery({
    email: user.email,
    requestStartedAt: Date.now()
  });

  // 6. Revoke every refresh-token jti belonging to the target user
  //    with reason 'password_reset'. Mirrors the cascading-revocation
  //    semantics of the user-driven password-reset flow (Requirement
  //    1.6).
  await sessionService.revokeAllForUser({
    userId: targetId,
    reason: 'password_reset'
  });

  return { userId: targetId };
}

module.exports = {
  list,
  create,
  update,
  adminResetMfa,
  adminTerminateSessions,
  adminForcePasswordReset,
  // Exposed for test introspection and for the upcoming `users.controller`
  // wiring that needs to perform `instanceof` checks on validation failures.
  ValidationError,
  EmailExistsError,
  UserNotFoundError,
  LastAdminProtectedError,
  // Exposed for tests that want to assert defaults / bounds without
  // duplicating magic numbers.
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MIN_LIMIT,
  DEFAULT_SKIP,
  MIN_SKIP,
  VALID_ROLES,
  EMAIL_MAX_LENGTH,
  NAME_MIN_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  GENERATED_PASSWORD_LENGTH,
  PASSWORD_ALPHABET,
  SENSITIVE_USER_FIELDS
};
