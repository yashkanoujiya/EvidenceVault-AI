/**
 * Unit tests for withAudit (audit-atomicity wrapper).
 *
 * Covers Requirement 5.9:
 *   - Transactional path: `fn` runs inside a Mongo session, the audit append
 *     runs in the same session, and an audit-append failure aborts the
 *     transaction and surfaces AUDIT_WRITE_FAILED (HTTP 500).
 *   - Compensating fallback ("log-then-write-then-finalize"): when transactions
 *     are unavailable the wrapper runs `fn`, appends the audit entry, and on
 *     audit-append failure invokes the caller-supplied `compensate` callback
 *     before surfacing AUDIT_WRITE_FAILED.
 */

jest.mock('mongoose', () => {
  const startSession = jest.fn();
  return {
    __esModule: true,
    default: { startSession },
    startSession
  };
});

jest.mock('../../src/middleware/audit.logger', () => ({
  log: jest.fn()
}));

const mongoose = require('mongoose');
const auditLogger = require('../../src/middleware/audit.logger');
const withAudit = require('../../src/services/withAudit');
const { AuditWriteFailedError } = require('../../src/services/withAudit');

/**
 * Build a fake Mongoose session whose withTransaction simply runs the
 * supplied callback once, recording success/abort outcome on the returned
 * tracker so assertions can observe it.
 */
function makeSuccessfulSession() {
  const tracker = {
    started: false,
    committed: false,
    aborted: false,
    ended: false,
    callbackInvocations: 0
  };
  const session = {
    async withTransaction(cb) {
      tracker.started = true;
      tracker.callbackInvocations += 1;
      try {
        await cb();
        tracker.committed = true;
      } catch (err) {
        tracker.aborted = true;
        throw err;
      }
    },
    async endSession() {
      tracker.ended = true;
    }
  };
  return { session, tracker };
}

const baseAction = {
  userId: '64b000000000000000000001',
  actionType: 'password_reset_completed',
  resourceType: 'user',
  resourceId: '64b000000000000000000002'
};

describe('withAudit — transactional path', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    withAudit._resetTransactionSupport();
  });

  it('runs fn inside the session and appends the audit entry inside the same session', async () => {
    const { session, tracker } = makeSuccessfulSession();
    mongoose.startSession.mockResolvedValue(session);
    auditLogger.log.mockResolvedValue({});

    const fn = jest.fn(async ({ session: s }) => {
      expect(s).toBe(session);
      return { tokenId: 'tok-1' };
    });

    const result = await withAudit(baseAction, fn);

    expect(result).toEqual({ tokenId: 'tok-1' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: baseAction.userId,
        actionType: 'password_reset_completed',
        resourceType: 'user',
        resourceId: baseAction.resourceId,
        outcome: 'success',
        session
      })
    );
    expect(tracker.committed).toBe(true);
    expect(tracker.aborted).toBe(false);
    expect(tracker.ended).toBe(true);
  });

  it('aborts the transaction and surfaces AUDIT_WRITE_FAILED when the audit append fails', async () => {
    const { session, tracker } = makeSuccessfulSession();
    mongoose.startSession.mockResolvedValue(session);
    const auditErr = new Error('audit insert failed');
    auditLogger.log.mockRejectedValue(auditErr);

    const fn = jest.fn(async () => ({ tokenId: 'tok-2' }));

    await expect(withAudit(baseAction, fn)).rejects.toMatchObject({
      name: 'AuditWriteFailedError',
      code: 'AUDIT_WRITE_FAILED',
      statusCode: 500
    });

    expect(fn).toHaveBeenCalledTimes(1);
    expect(tracker.aborted).toBe(true);
    expect(tracker.committed).toBe(false);
    expect(tracker.ended).toBe(true);
  });

  it('propagates fn failures and aborts the transaction without appending audit', async () => {
    const { session, tracker } = makeSuccessfulSession();
    mongoose.startSession.mockResolvedValue(session);

    const fnErr = new Error('domain validation failed');
    fnErr.statusCode = 400;
    fnErr.code = 'VALIDATION_ERROR';

    const fn = jest.fn(async () => {
      throw fnErr;
    });

    await expect(withAudit(baseAction, fn)).rejects.toBe(fnErr);
    expect(auditLogger.log).not.toHaveBeenCalled();
    expect(tracker.aborted).toBe(true);
    expect(tracker.committed).toBe(false);
    expect(tracker.ended).toBe(true);
  });
});

describe('withAudit — compensating fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    withAudit._resetTransactionSupport();
  });

  it('falls back to compensating mode when transactions are unsupported', async () => {
    // Simulate the standalone-Mongo error class so the wrapper detects the
    // unsupported-transaction case and pins itself to the fallback.
    const unsupportedErr = new Error(
      'Transaction numbers are only allowed on a replica set member or mongos'
    );
    const session = {
      async withTransaction() {
        throw unsupportedErr;
      },
      async endSession() {}
    };
    mongoose.startSession.mockResolvedValue(session);
    auditLogger.log.mockResolvedValue({});

    const fn = jest.fn(async ({ session: s }) => {
      // In the fallback path the session is null so callers can branch on it.
      expect(s).toBeNull();
      return { tokenId: 'tok-3' };
    });

    const result = await withAudit(baseAction, fn);

    expect(result).toEqual({ tokenId: 'tok-3' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledTimes(1);
    expect(auditLogger.log).toHaveBeenCalledWith(
      expect.not.objectContaining({ session: expect.anything() })
    );
  });

  it('invokes compensate and surfaces AUDIT_WRITE_FAILED when audit append fails in fallback mode', async () => {
    auditLogger.log
      .mockRejectedValueOnce(new Error('audit insert failed')) // primary append
      .mockResolvedValueOnce({}); // best-effort failure marker

    const fn = jest.fn(async () => ({ tokenId: 'tok-4' }));
    const compensate = jest.fn(async () => undefined);

    await expect(
      withAudit(baseAction, fn, { useTransaction: false, compensate })
    ).rejects.toMatchObject({
      name: 'AuditWriteFailedError',
      code: 'AUDIT_WRITE_FAILED',
      statusCode: 500
    });

    expect(fn).toHaveBeenCalledTimes(1);
    expect(compensate).toHaveBeenCalledWith(
      { tokenId: 'tok-4' },
      expect.any(Error)
    );
    // Two audit attempts: the failed primary, then the best-effort failure
    // marker emitted by the wrapper.
    expect(auditLogger.log).toHaveBeenCalledTimes(2);
    expect(auditLogger.log).toHaveBeenLastCalledWith(
      expect.objectContaining({
        outcome: 'failure',
        details: expect.objectContaining({
          failureReason: 'audit_write_failed'
        })
      })
    );
  });

  it('still throws AUDIT_WRITE_FAILED when no compensate is supplied (caller accepts the risk)', async () => {
    auditLogger.log
      .mockRejectedValueOnce(new Error('audit insert failed'))
      .mockResolvedValueOnce({});

    const fn = jest.fn(async () => ({ tokenId: 'tok-5' }));

    await expect(
      withAudit(baseAction, fn, { useTransaction: false })
    ).rejects.toMatchObject({ code: 'AUDIT_WRITE_FAILED', statusCode: 500 });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('withAudit — argument validation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    withAudit._resetTransactionSupport();
  });

  it.each([
    ['userId', { actionType: 'a', resourceType: 'user' }],
    ['actionType', { userId: 'u', resourceType: 'user' }],
    ['resourceType', { userId: 'u', actionType: 'a' }]
  ])('rejects when action.%s is missing', async (_field, action) => {
    await expect(withAudit(action, async () => undefined)).rejects.toThrow(
      /withAudit:/
    );
  });

  it('rejects when fn is not a function', async () => {
    await expect(
      withAudit({ userId: 'u', actionType: 'a', resourceType: 'user' }, 'nope')
    ).rejects.toThrow(/withAudit/);
  });
});
