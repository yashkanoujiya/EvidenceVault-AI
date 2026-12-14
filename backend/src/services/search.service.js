/**
 * Search Service
 *
 * Backs GET /api/search by fanning out across Evidence, Investigation, Report,
 * and AuditLog collections with role-aware predicates composed directly into
 * the Mongo query (so unauthorized matches are never loaded into memory or
 * counted in `total` — Requirement 3.11).
 *
 * Text matching is a case-insensitive substring search built from
 * `escapeRegex(q)` so any input is safe (Requirement 3.5/property P4).
 */

const Evidence = require('../models/Evidence');
const Investigation = require('../models/Investigation');
const AuditLog = require('../models/AuditLog');
const { hasPermission } = require('../middleware/rbac.middleware');

/**
 * Escape every regex-meta character in `s` so it can be used as a literal
 * substring inside `new RegExp(..., 'i')` without throwing.
 *
 * @param {string} s
 * @returns {string}
 */
function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build the role-aware investigation filter the user is authorized to read:
 *   - admin sees every investigation
 *   - everyone else sees investigations they created or are a team member of
 *
 * @param {object} user - { userId, role }
 * @returns {object} mongo filter
 */
function buildInvestigationAccessFilter(user) {
  if (user.role === 'admin') return {};
  return { $or: [{ createdBy: user.userId }, { teamMembers: user.userId }] };
}

/**
 * Search one Searchable_Entity group. Returns at most `limit` items plus the
 * pre-truncation `total`.
 *
 * @param {string} type
 * @param {RegExp} regex
 * @param {object} user
 * @param {number} limit
 * @returns {Promise<{ items: Array<object>, total: number }>}
 */
async function searchOneType(type, regex, user, limit) {
  switch (type) {
    case 'investigation': {
      const accessFilter = buildInvestigationAccessFilter(user);
      const textFilter = { $or: [{ title: regex }, { description: regex }] };
      // Combine access and text filters with $and to avoid $or key collision
      const filter = Object.keys(accessFilter).length > 0
        ? { $and: [accessFilter, textFilter] }
        : textFilter;
      const [items, total] = await Promise.all([
        Investigation.find(filter)
          .sort({ updatedAt: -1 })
          .limit(limit)
          .lean(),
        Investigation.countDocuments(filter)
      ]);
      return {
        items: items.map(d => ({
          id: String(d._id),
          type: 'investigation',
          title: d.title,
          subtitle: `Case · ${d.status || 'open'}`,
          route: `/investigations/${d._id}`
        })),
        total
      };
    }

    case 'evidence': {
      // Evidence is scoped to investigations the user can read. Resolve the
      // accessible investigation ids first, then filter evidence by them.
      const accessibleInvestigations = await Investigation.find(
        buildInvestigationAccessFilter(user),
        { _id: 1 }
      ).lean();
      const ids = accessibleInvestigations.map(i => i._id);
      if (ids.length === 0) return { items: [], total: 0 };
      const filter = {
        investigationId: { $in: ids },
        $or: [{ originalFilename: regex }, { category: regex }]
      };
      const [items, total] = await Promise.all([
        Evidence.find(filter).sort({ uploadedAt: -1 }).limit(limit).lean(),
        Evidence.countDocuments(filter)
      ]);
      return {
        items: items.map(d => ({
          id: String(d._id),
          type: 'evidence',
          title: d.originalFilename,
          subtitle: `${d.category} · ${d.status}`,
          route: `/evidence/${d._id}`
        })),
        total
      };
    }

    case 'report': {
      // Reports are derived from evidence the user can see plus the read_reports
      // / view_verification permission set used by /api/reports.
      if (
        !hasPermission(user.role, 'read_reports') &&
        !hasPermission(user.role, 'view_verification')
      ) {
        return { items: [], total: 0 };
      }
      const accessibleInvestigations = await Investigation.find(
        buildInvestigationAccessFilter(user),
        { _id: 1 }
      ).lean();
      const ids = accessibleInvestigations.map(i => i._id);
      if (ids.length === 0) return { items: [], total: 0 };
      const filter = {
        investigationId: { $in: ids },
        originalFilename: regex
      };
      const [items, total] = await Promise.all([
        Evidence.find(filter).sort({ uploadedAt: -1 }).limit(limit).lean(),
        Evidence.countDocuments(filter)
      ]);
      return {
        items: items.map(d => ({
          id: String(d._id),
          type: 'report',
          title: `Report · ${d.originalFilename}`,
          subtitle: `Evidence ${String(d._id).slice(-6)}`,
          route: `/reports/${d._id}`
        })),
        total
      };
    }

    case 'audit_log': {
      if (!hasPermission(user.role, 'view_audit')) {
        return { items: [], total: 0 };
      }
      const filter = { actionType: regex };
      const [items, total] = await Promise.all([
        AuditLog.find(filter).sort({ timestamp: -1 }).limit(limit).lean(),
        AuditLog.countDocuments(filter)
      ]);
      return {
        items: items.map(d => ({
          id: String(d._id),
          type: 'audit_log',
          title: d.actionType,
          subtitle: `${d.resourceType} · ${d.outcome}`,
          route: `/audit?id=${d._id}`
        })),
        total
      };
    }

    default:
      return { items: [], total: 0 };
  }
}

/**
 * Run the cross-entity search.
 *
 * @param {object} args
 * @param {object} args.user - { userId, role }
 * @param {string} args.q
 * @param {number} args.limit
 * @param {string[]} args.types - subset of {evidence, investigation, report, audit_log}
 * @returns {Promise<{ results: object, totals: object }>}
 */
async function search({ user, q, limit, types }) {
  const escaped = escapeRegex(q.trim());
  const regex = new RegExp(escaped, 'i');

  const groupResults = await Promise.all(
    types.map(t => searchOneType(t, regex, user, limit).then(r => [t, r]))
  );

  const results = {};
  const totals = {};
  for (const [t, r] of groupResults) {
    if (r.items.length > 0) results[t] = r.items;
    totals[t] = r.total;
  }
  return { results, totals };
}

module.exports = { search, escapeRegex };
