/**
 * Application Configuration
 * General application settings.
 *
 * The exported `validate()` function MUST be invoked at process startup
 * (see `server.js`) before the HTTP server begins accepting connections.
 * It enforces the auth-onboarding-completion startup invariants:
 *   - EMAIL_TRANSPORT ∈ {console, file, smtp} (Requirements 1.12, 5.10)
 *   - JWT_MFA_CHALLENGE_SECRET is present and non-empty (Requirement 5.10 / design)
 *   - ENCRYPTION_KEY is present and non-empty (Requirement 5.10 / design)
 * On failure `validate()` throws an Error; the caller is responsible for
 * exiting the process with a non-zero status code.
 */

const ALLOWED_EMAIL_TRANSPORTS = ['console', 'file', 'smtp'];

function isPresent(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function parseIntWithDefault(raw, fallback) {
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseRoleList(raw) {
  if (!isPresent(raw)) return [];
  return raw
    .split(',')
    .map(role => role.trim())
    .filter(role => role.length > 0);
}

function normalizeEmailTransport(raw) {
  // Requirement 1.12: defaults to `console` when the key is absent or empty.
  if (!isPresent(raw)) return 'console';
  return raw.trim();
}

const appConfig = {
  // Existing
  port: parseInt(process.env.PORT, 10) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:4200',
  jwtSecret: process.env.JWT_SECRET || 'change-this-secret-in-production',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '15m',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || 'change-this-refresh-secret-in-production',
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
  uploadMaxSize: parseInt(process.env.UPLOAD_MAX_SIZE, 10) || 524288000, // 500 MB
  storagePath: process.env.STORAGE_PATH || './storage/evidence',
  encryptionKey: process.env.ENCRYPTION_KEY || '',

  // Auth-onboarding-completion: email transport
  emailTransport: normalizeEmailTransport(process.env.EMAIL_TRANSPORT),
  emailOutboxDir: process.env.EMAIL_OUTBOX_DIR || './tmp/email',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: parseIntWithDefault(process.env.SMTP_PORT, 587),
  smtpUser: process.env.SMTP_USER || '',
  smtpPassword: process.env.SMTP_PASSWORD || '',
  smtpFrom: process.env.SMTP_FROM || 'no-reply@evidencevault.local',

  // Auth-onboarding-completion: MFA
  jwtMfaChallengeSecret: process.env.JWT_MFA_CHALLENGE_SECRET || '',
  mfaRequiredRoles: parseRoleList(process.env.MFA_REQUIRED_ROLES),

  // Auth-onboarding-completion: password recovery / sessions / idle
  passwordResetTokenTtlSeconds: parseIntWithDefault(
    process.env.PASSWORD_RESET_TOKEN_TTL_SECONDS,
    900
  ),
  recoveryCodeCount: parseIntWithDefault(process.env.RECOVERY_CODE_COUNT, 10),
  sessionRevocationPruneIntervalHours: parseIntWithDefault(
    process.env.SESSION_REVOCATION_PRUNE_INTERVAL_HOURS,
    6
  ),
  idleWarningBeforeLogoutSeconds: parseIntWithDefault(
    process.env.IDLE_WARNING_BEFORE_LOGOUT_SECONDS,
    60
  ),

  // Interactive-header-controls: session info reported by GET /api/session/info
  serverNodeId:
    process.env.SERVER_NODE_ID ||
    (() => {
      try {
        return require('os').hostname() || 'unknown-node';
      } catch (_e) {
        return 'unknown-node';
      }
    })(),
  encryptionMode: process.env.ENCRYPTION_MODE || 'AES-256',
  encryptionDetails:
    process.env.ENCRYPTION_DETAILS ||
    'AES-256-GCM, key rotation every 24 hours, FIPS 140-2 compliant'
};

/**
 * Validate startup-required configuration. Throws an Error describing the
 * first violation encountered. Caller (server.js) is responsible for
 * exiting the process with a non-zero status code on failure.
 *
 * @param {object} [config=appConfig] - Configuration object to validate.
 * @throws {Error} when validation fails.
 */
function validate(config = appConfig) {
  // EMAIL_TRANSPORT must be one of the allowed values. An absent/empty
  // EMAIL_TRANSPORT environment variable was already normalised to 'console'
  // above; an explicitly invalid value flows through unchanged so we can
  // reject it here.
  if (!ALLOWED_EMAIL_TRANSPORTS.includes(config.emailTransport)) {
    throw new Error(
      `Invalid EMAIL_TRANSPORT "${config.emailTransport}". ` +
      `Allowed values: ${ALLOWED_EMAIL_TRANSPORTS.join(', ')}.`
    );
  }

  // JWT_MFA_CHALLENGE_SECRET is required for issuing/verifying MFA challenge
  // tokens. There is no safe default — refusing to start is correct.
  if (!isPresent(config.jwtMfaChallengeSecret)) {
    throw new Error(
      'JWT_MFA_CHALLENGE_SECRET is required but was not set or is empty.'
    );
  }

  // ENCRYPTION_KEY is required for AES-256-GCM evidence and TOTP-secret
  // encryption.
  if (!isPresent(config.encryptionKey)) {
    throw new Error(
      'ENCRYPTION_KEY is required but was not set or is empty.'
    );
  }
}

module.exports = appConfig;
module.exports.validate = validate;
module.exports.ALLOWED_EMAIL_TRANSPORTS = ALLOWED_EMAIL_TRANSPORTS;
