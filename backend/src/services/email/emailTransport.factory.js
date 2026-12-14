/**
 * EmailTransport Factory
 *
 * Selects and constructs the configured EmailTransport implementation based
 * on the `EMAIL_TRANSPORT` environment variable. All transport implementations
 * expose the same interface:
 *
 *   async send({ to, subject, body }) // returns void; throws on transport failure
 *
 * Permitted values for `EMAIL_TRANSPORT`:
 *   - `console` (default when absent or empty) — ConsoleEmailTransport
 *   - `file`                                   — FileEmailTransport (task 2.2)
 *   - `smtp`                                   — SmtpEmailTransport (task 2.2)
 *
 * Any other value raises `INVALID_EMAIL_TRANSPORT`. Startup-time validation
 * lives in `app.config.js` (task 1.6); this factory throws so the validator
 * (or any caller) can fail fast with a clear message.
 *
 * The selected transport is cached so repeated `getEmailTransport()` calls
 * return the same instance for the lifetime of the process. `resetEmailTransport()`
 * is exposed for tests that need to re-evaluate the environment.
 *
 * Requirements: 1.12, 5.6, 5.10
 */

const ALLOWED_TRANSPORTS = Object.freeze(['console', 'file', 'smtp']);
const DEFAULT_TRANSPORT = 'console';

let cachedTransport = null;
let cachedTransportName = null;

/**
 * Resolve the configured transport name from the environment, applying the
 * default when absent or empty and normalising case/whitespace.
 *
 * @returns {string} one of the values in ALLOWED_TRANSPORTS
 * @throws {Error} when EMAIL_TRANSPORT is set to an unrecognised value
 */
function resolveTransportName() {
  const raw = process.env.EMAIL_TRANSPORT;
  const normalised = (raw == null ? '' : String(raw)).trim().toLowerCase();
  const name = normalised === '' ? DEFAULT_TRANSPORT : normalised;

  if (!ALLOWED_TRANSPORTS.includes(name)) {
    const error = new Error(
      `INVALID_EMAIL_TRANSPORT: EMAIL_TRANSPORT="${raw}" is not one of ${ALLOWED_TRANSPORTS.join(', ')}`
    );
    error.code = 'INVALID_EMAIL_TRANSPORT';
    throw error;
  }

  return name;
}

/**
 * Construct a transport instance by name. Each transport module is required
 * lazily so that an environment using only `console` does not need the `file`
 * or `smtp` modules to be present at load time. Task 2.2 introduces those
 * modules without requiring any change in this factory.
 *
 * @param {string} name one of ALLOWED_TRANSPORTS
 * @returns {{ send: (message: { to: string, subject: string, body: string }) => Promise<void> }}
 */
function createTransport(name) {
  switch (name) {
    case 'console':
      return require('./consoleEmailTransport');
    case 'file':
      // Implemented in task 2.2 — `fileEmailTransport.js`
      return require('./fileEmailTransport');
    case 'smtp':
      // Implemented in task 2.2 — `smtpEmailTransport.js`
      return require('./smtpEmailTransport');
    default: {
      const error = new Error(
        `INVALID_EMAIL_TRANSPORT: unknown transport "${name}"`
      );
      error.code = 'INVALID_EMAIL_TRANSPORT';
      throw error;
    }
  }
}

/**
 * Return the configured EmailTransport. Memoised on first call. Subsequent
 * calls return the same instance regardless of changes to `process.env`;
 * use `resetEmailTransport()` to force re-evaluation (primarily for tests).
 *
 * @returns {{ send: (message: { to: string, subject: string, body: string }) => Promise<void> }}
 */
function getEmailTransport() {
  if (cachedTransport !== null) {
    return cachedTransport;
  }
  const name = resolveTransportName();
  cachedTransport = createTransport(name);
  cachedTransportName = name;
  return cachedTransport;
}

/**
 * Drop the memoised transport. The next call to `getEmailTransport()` will
 * re-read `EMAIL_TRANSPORT` and construct a fresh instance.
 */
function resetEmailTransport() {
  cachedTransport = null;
  cachedTransportName = null;
}

/**
 * Return the name of the currently cached transport, or `null` if no
 * transport has been resolved yet. Useful for diagnostics and tests.
 *
 * @returns {string | null}
 */
function getCurrentTransportName() {
  return cachedTransportName;
}

module.exports = {
  ALLOWED_TRANSPORTS,
  DEFAULT_TRANSPORT,
  getEmailTransport,
  createTransport,
  resolveTransportName,
  resetEmailTransport,
  getCurrentTransportName
};
