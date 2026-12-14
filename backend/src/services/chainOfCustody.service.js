/**
 * ChainOfCustodyService
 *
 * Manages the tamper-evident chain of custody for evidence items.
 * Each entry links to the previous via a SHA-256 hash, forming an
 * immutable, verifiable chain that records every action performed
 * on an evidence item.
 *
 * Requirements: 3.4, 3.5
 */

const crypto = require('crypto');
const ChainOfCustody = require('../models/ChainOfCustody');

/**
 * Compute the SHA-256 hash of a chain-of-custody entry's content.
 * The hash covers the essential fields that form the entry's identity.
 *
 * @param {object} entry - A chain-of-custody entry document
 * @returns {string} SHA-256 hex hash of the entry content
 */
function computeEntryHash(entry) {
  const content = JSON.stringify({
    evidenceId: entry.evidenceId.toString(),
    action: entry.action,
    actorId: entry.actorId.toString(),
    timestamp: entry.timestamp.toISOString(),
    details: entry.details,
    previousEntryHash: entry.previousEntryHash
  });

  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Add a new entry to the chain of custody for an evidence item.
 * Computes the SHA-256 hash of the previous entry (if any) and
 * creates a new linked entry in the chain.
 *
 * @param {string} evidenceId - The evidence item's ID
 * @param {string} action - The action performed (must be a valid enum value)
 * @param {string} actorId - The ID of the user performing the action
 * @param {object} [details={}] - Additional details about the action
 * @returns {Promise<object>} The created chain-of-custody entry
 */
async function addEntry(evidenceId, action, actorId, details = {}) {
  // Find the most recent entry for this evidence to compute its hash
  const previousEntry = await ChainOfCustody.findOne({ evidenceId })
    .sort({ timestamp: -1 })
    .exec();

  let previousEntryHash;

  if (previousEntry) {
    // Compute SHA-256 hash of the previous entry
    previousEntryHash = computeEntryHash(previousEntry);
  } else {
    // Genesis entry - no previous entry, use a zero hash
    previousEntryHash = crypto.createHash('sha256').update('genesis').digest('hex');
  }

  const entry = await ChainOfCustody.create({
    evidenceId,
    action,
    actorId,
    timestamp: new Date(),
    details,
    previousEntryHash
  });

  return entry;
}

/**
 * Retrieve the full chain of custody for an evidence item,
 * ordered chronologically from earliest to latest.
 *
 * @param {string} evidenceId - The evidence item's ID
 * @returns {Promise<object[]>} Array of chain-of-custody entries in chronological order
 */
async function getChain(evidenceId) {
  const chain = await ChainOfCustody.find({ evidenceId })
    .sort({ timestamp: 1 })
    .exec();

  return chain;
}

/**
 * Verify the integrity of the chain of custody for an evidence item.
 * Validates that each entry's previousEntryHash matches the SHA-256
 * hash of the prior entry, ensuring the chain has not been tampered with.
 *
 * @param {string} evidenceId - The evidence item's ID
 * @returns {Promise<object>} Verification result with valid flag and details
 * @returns {boolean} result.valid - Whether the chain integrity is intact
 * @returns {number} result.entriesVerified - Number of entries checked
 * @returns {object|null} result.brokenAt - Details of the first broken link, or null if valid
 */
async function verifyChain(evidenceId) {
  const chain = await getChain(evidenceId);

  if (chain.length === 0) {
    return { valid: true, entriesVerified: 0, brokenAt: null };
  }

  // Verify the genesis entry has the expected genesis hash
  const expectedGenesisHash = crypto.createHash('sha256').update('genesis').digest('hex');
  if (chain[0].previousEntryHash !== expectedGenesisHash) {
    return {
      valid: false,
      entriesVerified: 0,
      brokenAt: {
        index: 0,
        entryId: chain[0]._id,
        expected: expectedGenesisHash,
        actual: chain[0].previousEntryHash,
        reason: 'Genesis entry has invalid previousEntryHash'
      }
    };
  }

  // Verify each subsequent entry links correctly to the previous
  for (let i = 1; i < chain.length; i++) {
    const previousEntry = chain[i - 1];
    const currentEntry = chain[i];

    const expectedHash = computeEntryHash(previousEntry);

    if (currentEntry.previousEntryHash !== expectedHash) {
      return {
        valid: false,
        entriesVerified: i,
        brokenAt: {
          index: i,
          entryId: currentEntry._id,
          expected: expectedHash,
          actual: currentEntry.previousEntryHash,
          reason: 'previousEntryHash does not match hash of prior entry'
        }
      };
    }
  }

  return { valid: true, entriesVerified: chain.length, brokenAt: null };
}

module.exports = {
  addEntry,
  getChain,
  verifyChain,
  // Exported for testing
  computeEntryHash
};
