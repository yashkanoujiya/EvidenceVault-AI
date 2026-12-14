/**
 * FileEmailTransport
 *
 * EmailTransport implementation that persists outbound messages to a
 * configurable directory on disk. Selected by the EmailTransport factory when
 * `EMAIL_TRANSPORT=file`. Useful for end-to-end and integration tests where
 * stdout output (the console transport) is awkward to assert against, and
 * where a real SMTP server is not available.
 *
 * Each call to `send()` writes exactly one JSON file under the configured
 * outbox directory (`appConfig.emailOutboxDir`). Filenames are constructed
 * from a sortable ISO-8601 timestamp plus a short random suffix so messages
 * are naturally chronologically ordered and concurrent senders cannot collide
 * on the same path.
 *
 * Implements the common EmailTransport interface:
 *   async send({ to, subject, body }) // returns void; throws on transport failure
 *
 * Requirements: 1.12
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const appConfig = require('../../config/app.config');

/**
 * Validate that the supplied message has the fields the EmailTransport
 * contract requires. Throws a TypeError on contract violations so callers
 * (and tests) get a clear failure rather than a silently-written file.
 *
 * @param {{ to: string, subject: string, body: string }} message
 */
function assertMessageShape(message) {
  if (!message || typeof message !== 'object') {
    throw new TypeError('FileEmailTransport.send: message object is required');
  }
  const { to, subject, body } = message;
  if (typeof to !== 'string' || to.length === 0) {
    throw new TypeError('FileEmailTransport.send: "to" must be a non-empty string');
  }
  if (typeof subject !== 'string') {
    throw new TypeError('FileEmailTransport.send: "subject" must be a string');
  }
  if (typeof body !== 'string') {
    throw new TypeError('FileEmailTransport.send: "body" must be a string');
  }
}

/**
 * Build a filesystem-safe filename for a message. The leading ISO-8601
 * timestamp keeps lexical and chronological ordering aligned; the trailing
 * 8-byte hex suffix prevents collisions when many messages are written in
 * the same millisecond. Colons and dots in the timestamp are replaced so
 * the filename is portable across Windows and POSIX filesystems.
 *
 * @returns {string}
 */
function buildFilename() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(8).toString('hex');
  return `${stamp}-${suffix}.json`;
}

/**
 * Resolve the configured outbox directory. Reading the value at send time
 * (rather than at module load) means tests can override
 * `appConfig.emailOutboxDir` without re-requiring the module.
 *
 * @returns {string}
 */
function getOutboxDir() {
  const dir = appConfig.emailOutboxDir;
  if (typeof dir !== 'string' || dir.trim().length === 0) {
    const error = new Error(
      'FileEmailTransport: EMAIL_OUTBOX_DIR is not configured'
    );
    error.code = 'EMAIL_OUTBOX_DIR_MISSING';
    throw error;
  }
  return dir;
}

/**
 * Persist a single message as a JSON file under the outbox directory. The
 * directory is created on demand (recursive `mkdir`) so callers do not need
 * to pre-provision it. Any filesystem error is wrapped with a stable code
 * so the caller (`PasswordRecoveryService`, etc.) can audit dispatch
 * failures without parsing platform-specific error strings.
 *
 * @param {{ to: string, subject: string, body: string }} message
 * @returns {Promise<void>}
 * @throws {Error} with `code = 'EMAIL_TRANSPORT_FAILED'` on write failure
 */
async function send(message) {
  assertMessageShape(message);

  const dir = getOutboxDir();
  const filename = buildFilename();
  const filepath = path.join(dir, filename);

  const payload = {
    to: message.to,
    subject: message.subject,
    body: message.body,
    sentAt: new Date().toISOString()
  };

  try {
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(
      filepath,
      JSON.stringify(payload, null, 2),
      { encoding: 'utf8', flag: 'wx' }
    );
  } catch (cause) {
    const error = new Error(
      `FileEmailTransport: failed to persist message to "${filepath}": ${cause.message}`
    );
    error.code = 'EMAIL_TRANSPORT_FAILED';
    error.cause = cause;
    throw error;
  }
}

module.exports = {
  send
};
