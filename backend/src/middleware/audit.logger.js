/**
 * AuditLogger Service
 * 
 * Append-only audit logging service that records every action with:
 * - Actor identity (userId)
 * - UTC timestamp with millisecond precision
 * - Action type
 * - Resource identifier
 * - Outcome status (success/failure)
 * - Previous entry hash for tamper-evident chain
 * 
 * This service is strictly append-only: no update or delete operations are exposed.
 * Each entry includes a SHA-256 hash of the previous entry to form a tamper-evident chain.
 * 
 * Requirements: 7.3, 7.5
 */

const AuditLog = require('../models/AuditLog');
const { computeHash } = require('../utils/hash.service');

/**
 * Compute the hash of an audit log entry for chain linking.
 * Serializes the entry's key fields into a deterministic string and hashes it.
 * @param {Object} entry - The audit log entry document
 * @returns {string} SHA-256 hex hash of the entry
 */
function computeEntryHash(entry) {
  const content = JSON.stringify({
    userId: entry.userId ? entry.userId.toString() : null,
    actionType: entry.actionType,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId ? entry.resourceId.toString() : null,
    outcome: entry.outcome,
    timestamp: entry.timestamp.toISOString(),
    details: entry.details || {}
  });

  return computeHash(Buffer.from(content, 'utf8'));
}

/**
 * Retrieve the hash of the most recent audit log entry.
 * Returns a genesis hash if no entries exist yet.
 * @param {object} [session] - Optional Mongoose session for transactional reads.
 * @returns {Promise<string>} The SHA-256 hash of the last entry, or genesis hash
 */
async function getLastEntryHash(session) {
  let query = AuditLog.findOne();
  if (session) {
    query = query.session(session);
  }
  const lastEntry = await query.sort({ timestamp: -1, _id: -1 }).lean();

  if (!lastEntry) {
    // Genesis hash for the first entry in the chain
    return computeHash(Buffer.from('GENESIS', 'utf8'));
  }

  return computeEntryHash(lastEntry);
}

/**
 * Log an action to the immutable audit trail.
 * Creates an append-only entry with tamper-evident hash chaining.
 *
 * Optionally accepts a Mongoose session so the audit append participates in
 * the same transaction as the originating mutation. Aborting the session
 * therefore rolls back both the action and the audit entry, satisfying
 * Requirement 5.9 (no client-observable state change without an audit entry).
 *
 * @param {Object} params - The audit log parameters
 * @param {string} params.userId - The actor's user ID (ObjectId string)
 * @param {string} params.actionType - The type of action performed
 * @param {string} params.resourceType - The type of resource affected
 * @param {string|null} [params.resourceId] - The ID of the affected resource
 * @param {string} params.outcome - The outcome: 'success' or 'failure'
 * @param {Object} [params.details] - Additional details about the action
 * @param {Object} [params.session] - Optional Mongoose session for transactional appends
 * @returns {Promise<Object>} The created audit log entry
 * @throws {Error} If required parameters are missing or invalid
 */
async function log({
  userId,
  actionType,
  resourceType,
  resourceId = null,
  outcome,
  details = {},
  session = null
}) {
  if (!userId) {
    throw new Error('userId is required for audit logging');
  }
  if (!actionType) {
    throw new Error('actionType is required for audit logging');
  }
  if (!resourceType) {
    throw new Error('resourceType is required for audit logging');
  }
  if (!outcome) {
    throw new Error('outcome is required for audit logging');
  }

  // Get the hash of the previous entry for chain integrity (read inside the
  // same session when one is supplied so the chain head is consistent).
  const previousEntryHash = await getLastEntryHash(session);

  const doc = {
    userId,
    actionType,
    resourceType,
    resourceId,
    outcome,
    details: {
      ...details,
      previousEntryHash
    },
    timestamp: new Date()
  };

  // `Model.create` accepts an options object as the second argument when the
  // first argument is a single document. Pass `{ session }` only when we have
  // one — preserving the original two-arg behaviour (and existing test mocks)
  // for non-transactional callers.
  const entry = session
    ? await AuditLog.create([doc], { session }).then(arr => arr[0])
    : await AuditLog.create(doc);

  return entry;
}

/**
 * Query audit log entries with optional filters.
 * Read-only access to the audit trail.
 * 
 * @param {Object} [filters] - Optional query filters
 * @param {string} [filters.userId] - Filter by actor
 * @param {string} [filters.actionType] - Filter by action type
 * @param {string} [filters.resourceType] - Filter by resource type
 * @param {string} [filters.resourceId] - Filter by resource ID
 * @param {Date} [filters.startDate] - Filter entries from this date
 * @param {Date} [filters.endDate] - Filter entries until this date
 * @param {number} [filters.limit] - Maximum number of entries to return (default: 100)
 * @param {number} [filters.skip] - Number of entries to skip for pagination (default: 0)
 * @returns {Promise<Array>} Array of audit log entries
 */
async function query(filters = {}) {
  const queryObj = {};

  if (filters.userId) {
    queryObj.userId = filters.userId;
  }
  if (filters.actionType) {
    queryObj.actionType = filters.actionType;
  }
  if (filters.resourceType) {
    queryObj.resourceType = filters.resourceType;
  }
  if (filters.resourceId) {
    queryObj.resourceId = filters.resourceId;
  }
  if (filters.startDate || filters.endDate) {
    queryObj.timestamp = {};
    if (filters.startDate) {
      queryObj.timestamp.$gte = filters.startDate;
    }
    if (filters.endDate) {
      queryObj.timestamp.$lte = filters.endDate;
    }
  }

  const limit = filters.limit || 100;
  const skip = filters.skip || 0;

  return AuditLog.find(queryObj)
    .sort({ timestamp: -1, _id: -1 })
    .skip(skip)
    .limit(limit)
    .lean();
}

/**
 * Verify the integrity of the audit log chain.
 * Checks that each entry's previousEntryHash matches the hash of the preceding entry.
 * 
 * @param {number} [limit] - Number of recent entries to verify (default: all)
 * @returns {Promise<Object>} Verification result with status and details
 */
async function verifyChain(limit) {
  const queryOptions = AuditLog.find().sort({ timestamp: 1, _id: 1 });

  if (limit) {
    // Get the most recent N entries, but sorted chronologically for verification
    const totalCount = await AuditLog.countDocuments();
    const skip = Math.max(0, totalCount - limit);
    queryOptions.skip(skip);
  }

  const entries = await queryOptions.lean();

  if (entries.length === 0) {
    return { valid: true, entriesChecked: 0, message: 'No entries to verify' };
  }

  // Verify the first entry has the genesis hash
  const genesisHash = computeHash(Buffer.from('GENESIS', 'utf8'));
  const firstEntryPrevHash = entries[0].details && entries[0].details.previousEntryHash;

  if (firstEntryPrevHash && firstEntryPrevHash !== genesisHash) {
    // Only flag if there are no entries before this one
    const earlierEntry = await AuditLog.findOne({
      $or: [
        { timestamp: { $lt: entries[0].timestamp } },
        { timestamp: entries[0].timestamp, _id: { $lt: entries[0]._id } }
      ]
    }).lean();

    if (!earlierEntry && firstEntryPrevHash !== genesisHash) {
      return {
        valid: false,
        entriesChecked: 1,
        brokenAt: entries[0]._id,
        message: 'First entry does not reference genesis hash'
      };
    }
  }

  // Verify chain continuity for subsequent entries
  for (let i = 1; i < entries.length; i++) {
    const previousEntry = entries[i - 1];
    const currentEntry = entries[i];
    const expectedHash = computeEntryHash(previousEntry);
    const actualPrevHash = currentEntry.details && currentEntry.details.previousEntryHash;

    if (actualPrevHash !== expectedHash) {
      return {
        valid: false,
        entriesChecked: i + 1,
        brokenAt: currentEntry._id,
        message: `Chain broken at entry ${currentEntry._id}: expected previousEntryHash ${expectedHash}, got ${actualPrevHash}`
      };
    }
  }

  return {
    valid: true,
    entriesChecked: entries.length,
    message: 'Audit log chain integrity verified'
  };
}

// Export only append and read operations — no update or delete
module.exports = {
  log,
  query,
  verifyChain,
  computeEntryHash
};
