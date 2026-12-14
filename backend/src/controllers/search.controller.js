/**
 * Search Controller — GET /api/search
 *
 * Validates the request synchronously (Requirements 3.5–3.7) and delegates to
 * search.service. All errors flow through the global error envelope by
 * throwing an Error with statusCode + code, never by hand-crafting response
 * bodies.
 */

const searchService = require('../services/search.service');

const VALID_TYPES = ['evidence', 'investigation', 'report', 'audit_log'];
const DEFAULT_TYPES = [...VALID_TYPES];

function badRequest(message, details = null) {
  const err = new Error(message);
  err.statusCode = 400;
  err.code = 'INVALID_QUERY';
  if (details) err.details = details;
  return err;
}

function parseTypes(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_TYPES;
  const parts = String(raw)
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (parts.length === 0) throw badRequest('types parameter is malformed');
  const seen = new Set();
  for (const p of parts) {
    if (!VALID_TYPES.includes(p)) {
      throw badRequest(`Unknown type "${p}"`, { allowed: VALID_TYPES });
    }
    if (seen.has(p)) throw badRequest('types parameter contains duplicates');
    seen.add(p);
  }
  return parts;
}

function parseLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return 10;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 50) {
    throw badRequest('limit must be an integer between 1 and 50');
  }
  return n;
}

async function searchHandler(req, res, next) {
  try {
    const rawQ = req.query.q;
    if (typeof rawQ !== 'string') {
      throw badRequest('q query parameter is required');
    }
    const trimmed = rawQ.trim();
    if (trimmed.length < 2 || trimmed.length > 200) {
      throw badRequest('q must be between 2 and 200 characters after trimming');
    }
    const limit = parseLimit(req.query.limit);
    const types = parseTypes(req.query.types);

    const { results, totals } = await searchService.search({
      user: req.user,
      q: trimmed,
      limit,
      types
    });

    res.status(200).json({ results, totals });
  } catch (err) {
    next(err);
  }
}

module.exports = { search: searchHandler };
