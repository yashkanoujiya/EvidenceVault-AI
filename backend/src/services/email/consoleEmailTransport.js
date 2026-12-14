/**
 * ConsoleEmailTransport
 *
 * Development-friendly EmailTransport implementation that writes outbound
 * messages to stdout as a labelled `[EMAIL OUT]` block. Selected by the
 * EmailTransport factory when `EMAIL_TRANSPORT=console` (the default).
 *
 * Implements the common EmailTransport interface:
 *   async send({ to, subject, body })
 *
 * Requirements: 1.12, 5.6, 5.10
 */

const SEPARATOR = '='.repeat(40);

/**
 * Validate that the supplied message has the fields the EmailTransport
 * contract requires. Throws a TypeError on contract violations so callers
 * (and tests) get a clear failure rather than silent stdout output.
 *
 * @param {{ to: string, subject: string, body: string }} message
 */
function assertMessageShape(message) {
  if (!message || typeof message !== 'object') {
    throw new TypeError('ConsoleEmailTransport.send: message object is required');
  }
  const { to, subject, body } = message;
  if (typeof to !== 'string' || to.length === 0) {
    throw new TypeError('ConsoleEmailTransport.send: "to" must be a non-empty string');
  }
  if (typeof subject !== 'string') {
    throw new TypeError('ConsoleEmailTransport.send: "subject" must be a string');
  }
  if (typeof body !== 'string') {
    throw new TypeError('ConsoleEmailTransport.send: "body" must be a string');
  }
}

/**
 * Write a labelled `[EMAIL OUT]` block describing the message to stdout.
 *
 * The block is intentionally human-readable and stable: a fixed `[EMAIL OUT]`
 * header followed by `to`, `subject`, and `body` lines, bracketed by separator
 * lines so it stands out in mixed log streams during local development.
 *
 * Resolves once the data has been handed to the underlying stream. Never
 * throws on transport-side issues other than the contract violations above —
 * console output is best-effort by definition.
 *
 * @param {{ to: string, subject: string, body: string }} message
 * @returns {Promise<void>}
 */
async function send(message) {
  assertMessageShape(message);

  const { to, subject, body } = message;

  const lines = [
    SEPARATOR,
    '[EMAIL OUT]',
    `to: ${to}`,
    `subject: ${subject}`,
    'body:',
    body,
    SEPARATOR
  ];

  // Single write so concurrent senders cannot interleave their blocks.
  process.stdout.write(lines.join('\n') + '\n');
}

module.exports = {
  send
};
