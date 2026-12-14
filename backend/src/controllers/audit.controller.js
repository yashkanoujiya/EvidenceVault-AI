/**
 * Audit Controller
 *
 * Read-only HTTP surface for the immutable audit-log collection. The
 * collection is append-only — every state-changing controller in the
 * application emits a row through `auditLogger.log` after its work
 * commits, so the data here is the authoritative compliance trail.
 *
 *   GET /api/audit         → listAuditLogs
 *
 * The route is mounted at `/api/audit` and is gated by `auth` plus
 * `rbac({ permissions: ['read_audit_logs'] })` upstream, which the
 * permission matrix grants to `reviewer` and `admin` only.
 *
 * Read-only — no audit emission (Requirement 5.1 reserves the chain for
 * state-changing actions).
 */

'use strict';

const mongoose = require('mongoose');
const AuditLog = require('../models/AuditLog');

/**
 * Build the canonical 500 INTERNAL_ERROR envelope. Mirrors the shape
 * produced by the global `errorHandler.middleware` for consistency.
 *
 * @param {Error} err
 * @param {object} req
 * @returns {object}
 */
function buildInternalErrorBody(err, req) {
  return {
    error: 'An internal server error occurred',
    code: 'INTERNAL_ERROR',
    timestamp: new Date().toISOString(),
    requestId: (req && req.requestId) || null,
    details:
      process.env.NODE_ENV === 'development' && err && err.message
        ? err.message
        : undefined
  };
}

/**
 * Coerce a query-string value into a Mongoose-safe ObjectId filter
 * fragment. Returns `null` when the value is missing or not a valid
 * ObjectId — the caller should silently drop the filter rather than
 * surface a 400, since this matches the existing list endpoints.
 *
 * @param {unknown} raw
 * @returns {mongoose.Types.ObjectId|null}
 */
function coerceObjectId(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (!mongoose.Types.ObjectId.isValid(raw)) return null;
  return new mongoose.Types.ObjectId(raw);
}

/**
 * Coerce a query-string value into a `Date` for range filtering. ISO
 * strings (`2025-01-01`, `2025-01-01T12:00:00Z`) and numeric millisecond
 * epochs are both accepted. Returns `null` on any failure.
 *
 * @param {unknown} raw
 * @returns {Date|null}
 */
function coerceDate(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

/**
 * Clamp `page` and `pageSize` query params to safe values. The frontend
 * uses 0-indexed pages (matching the Angular Material paginator); the
 * backend converts to a `skip` offset internally.
 *
 * @param {object} query
 * @returns {{ page: number, pageSize: number, skip: number, limit: number }}
 */
function resolvePagination(query) {
  const rawPage = parseInt(query && query.page, 10);
  const rawSize = parseInt(query && query.pageSize, 10);

  let page = Number.isFinite(rawPage) && rawPage >= 0 ? rawPage : 0;
  let pageSize = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 25;
  if (pageSize > 100) pageSize = 100;

  return {
    page,
    pageSize,
    skip: page * pageSize,
    limit: pageSize
  };
}

/**
 * GET /api/audit
 *
 * List audit-log entries with optional filters. All filters are AND-
 * composed; missing filters mean "match anything". Results are sorted
 * newest-first (`timestamp` descending, `_id` descending as the
 * deterministic tiebreaker for entries that share a millisecond).
 *
 * Query params (all optional):
 *   - actionType    string (must match the AuditLog enum)
 *   - userId        ObjectId
 *   - resourceType  one of evidence|investigation|user|report|system
 *   - resourceId    ObjectId
 *   - startDate     ISO date — inclusive lower bound on `timestamp`
 *   - endDate       ISO date — inclusive upper bound on `timestamp`
 *   - page          0-indexed page number, default 0
 *   - pageSize      page size, default 25, capped at 100
 *
 * Response: 200 {
 *   data:     [ { _id, userId, userEmail, userName, actionType, resourceType, resourceId, outcome, details, timestamp }, ... ],
 *   total:    number,
 *   page:     number,
 *   pageSize: number
 * }
 */
const listAuditLogs = async (req, res) => {
  try {
    const query = req.query || {};
    const filter = {};

    if (typeof query.actionType === 'string' && query.actionType.length > 0) {
      filter.actionType = query.actionType;
    }
    if (
      typeof query.resourceType === 'string' &&
      query.resourceType.length > 0
    ) {
      filter.resourceType = query.resourceType;
    }

    const userId = coerceObjectId(query.userId);
    if (userId) filter.userId = userId;

    const resourceId = coerceObjectId(query.resourceId);
    if (resourceId) filter.resourceId = resourceId;

    const startDate = coerceDate(query.startDate);
    const endDate = coerceDate(query.endDate);
    if (startDate || endDate) {
      filter.timestamp = {};
      if (startDate) filter.timestamp.$gte = startDate;
      if (endDate) filter.timestamp.$lte = endDate;
    }

    const { page, pageSize, skip, limit } = resolvePagination(query);

    // Run count and fetch in parallel — the count query short-circuits
    // immediately if the underlying collection is empty.
    const [total, entries] = await Promise.all([
      AuditLog.countDocuments(filter),
      AuditLog.find(filter)
        .sort({ timestamp: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .populate('userId', 'email firstName lastName')
        .lean()
    ]);

    const data = (entries || []).map(entry => {
      const operator =
        entry.userId && typeof entry.userId === 'object' ? entry.userId : null;

      const userIdStr = operator
        ? String(operator._id)
        : entry.userId
          ? String(entry.userId)
          : '';
      const userEmail = operator && operator.email ? operator.email : undefined;
      const userName = operator
        ? `${operator.firstName || ''} ${operator.lastName || ''}`.trim() ||
          undefined
        : undefined;

      return {
        _id: entry._id,
        userId: userIdStr,
        userEmail,
        userName,
        actionType: entry.actionType,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId ? String(entry.resourceId) : '',
        outcome: entry.outcome,
        details: entry.details || {},
        timestamp: entry.timestamp
      };
    });

    return res.status(200).json({
      data,
      total,
      page,
      pageSize
    });
  } catch (err) {
    return res.status(500).json(buildInternalErrorBody(err, req));
  }
};

module.exports = {
  listAuditLogs
};
