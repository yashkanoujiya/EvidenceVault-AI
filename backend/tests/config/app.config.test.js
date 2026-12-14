/**
 * Unit tests for app.config.js
 *
 * Covers:
 *   - Default values and environment-variable parsing for the auth-onboarding
 *     -completion configuration keys.
 *   - validate() startup invariants for EMAIL_TRANSPORT, JWT_MFA_CHALLENGE_SECRET,
 *     and ENCRYPTION_KEY (Requirements 1.12, 5.10).
 */

const PRESERVED_ENV = [
  'EMAIL_TRANSPORT',
  'EMAIL_OUTBOX_DIR',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'SMTP_FROM',
  'JWT_MFA_CHALLENGE_SECRET',
  'MFA_REQUIRED_ROLES',
  'PASSWORD_RESET_TOKEN_TTL_SECONDS',
  'RECOVERY_CODE_COUNT',
  'SESSION_REVOCATION_PRUNE_INTERVAL_HOURS',
  'IDLE_WARNING_BEFORE_LOGOUT_SECONDS',
  'ENCRYPTION_KEY'
];

function snapshotEnv() {
  const snapshot = {};
  PRESERVED_ENV.forEach(key => {
    snapshot[key] = process.env[key];
  });
  return snapshot;
}

function restoreEnv(snapshot) {
  PRESERVED_ENV.forEach(key => {
    if (snapshot[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = snapshot[key];
    }
  });
}

function clearEnv() {
  PRESERVED_ENV.forEach(key => {
    delete process.env[key];
  });
}

function loadConfig() {
  jest.resetModules();
  return require('../../src/config/app.config');
}

describe('app.config', () => {
  let envSnapshot;

  beforeEach(() => {
    envSnapshot = snapshotEnv();
  });

  afterEach(() => {
    restoreEnv(envSnapshot);
    jest.resetModules();
  });

  describe('default values', () => {
    it('defaults EMAIL_TRANSPORT to "console" when unset', () => {
      clearEnv();
      const config = loadConfig();
      expect(config.emailTransport).toBe('console');
    });

    it('defaults EMAIL_TRANSPORT to "console" when empty string', () => {
      clearEnv();
      process.env.EMAIL_TRANSPORT = '';
      const config = loadConfig();
      expect(config.emailTransport).toBe('console');
    });

    it('defaults EMAIL_TRANSPORT to "console" when whitespace-only', () => {
      clearEnv();
      process.env.EMAIL_TRANSPORT = '   ';
      const config = loadConfig();
      expect(config.emailTransport).toBe('console');
    });

    it('uses defaults for numeric/string keys when unset', () => {
      clearEnv();
      const config = loadConfig();
      expect(config.emailOutboxDir).toBe('./tmp/email');
      expect(config.smtpHost).toBe('');
      expect(config.smtpPort).toBe(587);
      expect(config.smtpUser).toBe('');
      expect(config.smtpPassword).toBe('');
      expect(config.smtpFrom).toBe('no-reply@evidencevault.local');
      expect(config.mfaRequiredRoles).toEqual([]);
      expect(config.passwordResetTokenTtlSeconds).toBe(900);
      expect(config.recoveryCodeCount).toBe(10);
      expect(config.sessionRevocationPruneIntervalHours).toBe(6);
      expect(config.idleWarningBeforeLogoutSeconds).toBe(60);
    });
  });

  describe('environment-variable overrides', () => {
    it('parses EMAIL_TRANSPORT, SMTP_*, EMAIL_OUTBOX_DIR overrides', () => {
      clearEnv();
      process.env.EMAIL_TRANSPORT = 'smtp';
      process.env.EMAIL_OUTBOX_DIR = '/var/tmp/mail';
      process.env.SMTP_HOST = 'smtp.example.com';
      process.env.SMTP_PORT = '2525';
      process.env.SMTP_USER = 'mailer';
      process.env.SMTP_PASSWORD = 's3cret';
      process.env.SMTP_FROM = 'noreply@example.com';

      const config = loadConfig();
      expect(config.emailTransport).toBe('smtp');
      expect(config.emailOutboxDir).toBe('/var/tmp/mail');
      expect(config.smtpHost).toBe('smtp.example.com');
      expect(config.smtpPort).toBe(2525);
      expect(config.smtpUser).toBe('mailer');
      expect(config.smtpPassword).toBe('s3cret');
      expect(config.smtpFrom).toBe('noreply@example.com');
    });

    it('parses MFA_REQUIRED_ROLES as a trimmed comma-separated list', () => {
      clearEnv();
      process.env.MFA_REQUIRED_ROLES = 'admin, investigator , ';
      const config = loadConfig();
      expect(config.mfaRequiredRoles).toEqual(['admin', 'investigator']);
    });

    it('returns an empty array for an empty MFA_REQUIRED_ROLES', () => {
      clearEnv();
      process.env.MFA_REQUIRED_ROLES = '';
      const config = loadConfig();
      expect(config.mfaRequiredRoles).toEqual([]);
    });

    it('parses numeric overrides for TTL/count/interval/idle keys', () => {
      clearEnv();
      process.env.PASSWORD_RESET_TOKEN_TTL_SECONDS = '600';
      process.env.RECOVERY_CODE_COUNT = '12';
      process.env.SESSION_REVOCATION_PRUNE_INTERVAL_HOURS = '12';
      process.env.IDLE_WARNING_BEFORE_LOGOUT_SECONDS = '90';

      const config = loadConfig();
      expect(config.passwordResetTokenTtlSeconds).toBe(600);
      expect(config.recoveryCodeCount).toBe(12);
      expect(config.sessionRevocationPruneIntervalHours).toBe(12);
      expect(config.idleWarningBeforeLogoutSeconds).toBe(90);
    });

    it('falls back to defaults when numeric values are non-numeric', () => {
      clearEnv();
      process.env.PASSWORD_RESET_TOKEN_TTL_SECONDS = 'not-a-number';
      process.env.RECOVERY_CODE_COUNT = '';
      const config = loadConfig();
      expect(config.passwordResetTokenTtlSeconds).toBe(900);
      expect(config.recoveryCodeCount).toBe(10);
    });
  });

  describe('validate()', () => {
    it('passes when EMAIL_TRANSPORT, JWT_MFA_CHALLENGE_SECRET, and ENCRYPTION_KEY are all valid', () => {
      clearEnv();
      process.env.EMAIL_TRANSPORT = 'console';
      process.env.JWT_MFA_CHALLENGE_SECRET = 'a-secret';
      process.env.ENCRYPTION_KEY = 'a-key';
      const config = loadConfig();
      expect(() => config.validate()).not.toThrow();
    });

    it.each(['console', 'file', 'smtp'])(
      'accepts EMAIL_TRANSPORT="%s"',
      (transport) => {
        clearEnv();
        process.env.EMAIL_TRANSPORT = transport;
        process.env.JWT_MFA_CHALLENGE_SECRET = 'a-secret';
        process.env.ENCRYPTION_KEY = 'a-key';
        const config = loadConfig();
        expect(() => config.validate()).not.toThrow();
      }
    );

    it('rejects an invalid EMAIL_TRANSPORT', () => {
      clearEnv();
      process.env.EMAIL_TRANSPORT = 'sendgrid';
      process.env.JWT_MFA_CHALLENGE_SECRET = 'a-secret';
      process.env.ENCRYPTION_KEY = 'a-key';
      const config = loadConfig();
      expect(() => config.validate()).toThrow(/Invalid EMAIL_TRANSPORT "sendgrid"/);
    });

    it('rejects when JWT_MFA_CHALLENGE_SECRET is missing', () => {
      clearEnv();
      process.env.EMAIL_TRANSPORT = 'console';
      process.env.ENCRYPTION_KEY = 'a-key';
      const config = loadConfig();
      expect(() => config.validate()).toThrow(/JWT_MFA_CHALLENGE_SECRET is required/);
    });

    it('rejects when JWT_MFA_CHALLENGE_SECRET is empty/whitespace', () => {
      clearEnv();
      process.env.EMAIL_TRANSPORT = 'console';
      process.env.JWT_MFA_CHALLENGE_SECRET = '   ';
      process.env.ENCRYPTION_KEY = 'a-key';
      const config = loadConfig();
      expect(() => config.validate()).toThrow(/JWT_MFA_CHALLENGE_SECRET is required/);
    });

    it('rejects when ENCRYPTION_KEY is missing', () => {
      clearEnv();
      process.env.EMAIL_TRANSPORT = 'console';
      process.env.JWT_MFA_CHALLENGE_SECRET = 'a-secret';
      const config = loadConfig();
      expect(() => config.validate()).toThrow(/ENCRYPTION_KEY is required/);
    });

    it('rejects when ENCRYPTION_KEY is empty/whitespace', () => {
      clearEnv();
      process.env.EMAIL_TRANSPORT = 'console';
      process.env.JWT_MFA_CHALLENGE_SECRET = 'a-secret';
      process.env.ENCRYPTION_KEY = '';
      const config = loadConfig();
      expect(() => config.validate()).toThrow(/ENCRYPTION_KEY is required/);
    });

    it('exposes ALLOWED_EMAIL_TRANSPORTS', () => {
      const config = loadConfig();
      expect(config.ALLOWED_EMAIL_TRANSPORTS).toEqual(['console', 'file', 'smtp']);
    });
  });
});
