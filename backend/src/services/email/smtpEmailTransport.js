/**
 * SmtpEmailTransport
 *
 * Production-grade EmailTransport implementation built on top of `nodemailer`.
 * Selected by the EmailTransport factory when `EMAIL_TRANSPORT=smtp`. Uses
 * a TLS-only configuration: every connection either negotiates TLS via
 * STARTTLS (port 587) or performs implicit TLS at connection time (port 465).
 * Plain-text SMTP is never permitted regardless of configuration, in line
 * with Requirement 1.13.
 *
 * Failures are surfaced by throwing so that callers (most notably the
 * PasswordRecoveryService and admin force-password-reset orchestration) can
 * record `password_reset_requested` audit entries with `outcome: failure`
 * while still returning HTTP 202 to the client per Requirement 1.13.
 *
 * Implements the common EmailTransport interface:
 *   async send({ to, subject, body }) // returns void; throws on transport failure
 *
 * Requirements: 1.12, 1.13
 */

const appConfig = require('../../config/app.config');

// Ports that perform implicit TLS at connection time. All other ports
// (most commonly 587) negotiate TLS via STARTTLS, which `nodemailer` enables
// when `secure: false` and `requireTLS: true` are set together.
const IMPLICIT_TLS_PORTS = new Set([465]);

let cachedTransporter = null;
let cachedTransporterFingerprint = null;

/**
 * Validate that the supplied message has the fields the EmailTransport
 * contract requires. Throws a TypeError on contract violations so callers
 * (and tests) get a clear failure before any network I/O is attempted.
 *
 * @param {{ to: string, subject: string, body: string }} message
 */
function assertMessageShape(message) {
  if (!message || typeof message !== 'object') {
    throw new TypeError('SmtpEmailTransport.send: message object is required');
  }
  const { to, subject, body } = message;
  if (typeof to !== 'string' || to.length === 0) {
    throw new TypeError('SmtpEmailTransport.send: "to" must be a non-empty string');
  }
  if (typeof subject !== 'string') {
    throw new TypeError('SmtpEmailTransport.send: "subject" must be a string');
  }
  if (typeof body !== 'string') {
    throw new TypeError('SmtpEmailTransport.send: "body" must be a string');
  }
}

/**
 * Read SMTP-relevant settings from `appConfig` and assert that the minimum
 * required values are present. Returning a structured object (rather than
 * passing `appConfig` directly to `nodemailer`) keeps this transport
 * decoupled from the configuration shape and makes testing straightforward.
 *
 * @returns {{ host: string, port: number, user: string, password: string, from: string, secure: boolean }}
 */
function readSmtpConfig() {
  const host = appConfig.smtpHost;
  const port = appConfig.smtpPort;
  const user = appConfig.smtpUser;
  const password = appConfig.smtpPassword;
  const from = appConfig.smtpFrom;

  if (typeof host !== 'string' || host.trim().length === 0) {
    const error = new Error('SmtpEmailTransport: SMTP_HOST is required');
    error.code = 'SMTP_CONFIG_MISSING';
    throw error;
  }
  if (!Number.isFinite(port) || port <= 0) {
    const error = new Error('SmtpEmailTransport: SMTP_PORT must be a positive integer');
    error.code = 'SMTP_CONFIG_MISSING';
    throw error;
  }
  if (typeof from !== 'string' || from.trim().length === 0) {
    const error = new Error('SmtpEmailTransport: SMTP_FROM is required');
    error.code = 'SMTP_CONFIG_MISSING';
    throw error;
  }

  return {
    host: host.trim(),
    port,
    user: user || '',
    password: password || '',
    from: from.trim(),
    secure: IMPLICIT_TLS_PORTS.has(port)
  };
}

/**
 * Lazily require `nodemailer`. Doing so at send time (rather than at module
 * load) keeps the dependency cost off the critical path for environments
 * that never use SMTP (development uses `console`, integration tests use
 * `file`). The require is wrapped so a missing dependency yields a clear
 * configuration error rather than a stack-trace-only `MODULE_NOT_FOUND`.
 *
 * @returns {object} the `nodemailer` module
 */
function loadNodemailer() {
  try {
    // eslint-disable-next-line global-require
    return require('nodemailer');
  } catch (cause) {
    const error = new Error(
      'SmtpEmailTransport: the "nodemailer" package is required when EMAIL_TRANSPORT=smtp'
    );
    error.code = 'SMTP_DEPENDENCY_MISSING';
    error.cause = cause;
    throw error;
  }
}

/**
 * Construct (and cache) a `nodemailer` transporter for the current
 * configuration. The transporter is recreated whenever the relevant config
 * values change, so tests that override `appConfig.smtp*` between cases do
 * not accidentally reuse a stale connection pool.
 *
 * @returns {{ sendMail: Function, options: object, fromAddress: string }}
 */
function getTransporter() {
  const config = readSmtpConfig();
  const fingerprint = JSON.stringify({
    host: config.host,
    port: config.port,
    user: config.user,
    secure: config.secure
  });

  if (cachedTransporter && cachedTransporterFingerprint === fingerprint) {
    return cachedTransporter;
  }

  const nodemailer = loadNodemailer();

  // TLS-only configuration:
  //   - `secure: true` for implicit-TLS ports (e.g. 465)
  //   - `secure: false` + `requireTLS: true` for STARTTLS ports (e.g. 587)
  // `tls.minVersion` floors the negotiated protocol at TLS 1.2, blocking the
  // long-deprecated SSLv3/TLS 1.0/1.1 fallbacks that some servers still offer.
  //
  // `SMTP_TLS_REJECT_UNAUTHORIZED=false` opt-out:
  //   In environments where corporate/antivirus HTTPS interception or a
  //   self-signed CA chain blocks Gmail's certificate validation, setting
  //   this env var to `false` bypasses the strict chain verification so the
  //   handshake completes. This is intended for development and demo
  //   environments only — production deployments should ship with the
  //   corporate CA bundle installed via `NODE_EXTRA_CA_CERTS` instead. The
  //   flag remains TRUE by default; only an explicit opt-out disables it.
  const rejectUnauthorized =
    String(process.env.SMTP_TLS_REJECT_UNAUTHORIZED || '').toLowerCase() !==
    'false';

  const transporterOptions = {
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: !config.secure,
    auth: config.user ? { user: config.user, pass: config.password } : undefined,
    tls: {
      minVersion: 'TLSv1.2',
      rejectUnauthorized
    }
  };

  const transporter = nodemailer.createTransport(transporterOptions);

  cachedTransporter = {
    sendMail: transporter.sendMail.bind(transporter),
    options: transporterOptions,
    fromAddress: config.from
  };
  cachedTransporterFingerprint = fingerprint;

  return cachedTransporter;
}

/**
 * Drop the memoised transporter so the next `send` call rebuilds it from
 * the current `appConfig` values. Primarily for tests; harmless to call in
 * production.
 */
function resetTransporter() {
  cachedTransporter = null;
  cachedTransporterFingerprint = null;
}

/**
 * Transmit a message via the configured SMTP server. The message is sent as
 * a plain-text body (matching the `EmailTransport` interface, which carries
 * a single `body` string). The `from` address comes from `SMTP_FROM`.
 *
 * On any transport-side failure — connection refused, TLS handshake error,
 * authentication rejection, or non-2xx SMTP response — this function
 * re-throws with a stable `code = 'EMAIL_TRANSPORT_FAILED'` so callers can
 * audit the failure consistently.
 *
 * @param {{ to: string, subject: string, body: string }} message
 * @returns {Promise<void>}
 * @throws {Error} with `code = 'EMAIL_TRANSPORT_FAILED'` on transport failure
 */
async function send(message) {
  assertMessageShape(message);

  const transporter = getTransporter();

  try {
    await transporter.sendMail({
      from: transporter.fromAddress,
      to: message.to,
      subject: message.subject,
      text: message.body
    });
  } catch (cause) {
    const error = new Error(
      `SmtpEmailTransport: failed to dispatch message to "${message.to}": ${cause.message}`
    );
    error.code = 'EMAIL_TRANSPORT_FAILED';
    error.cause = cause;
    throw error;
  }
}

module.exports = {
  send,
  // Exposed for tests: lets the suite reset the cached transporter between
  // cases without resorting to module-cache surgery.
  resetTransporter
};
