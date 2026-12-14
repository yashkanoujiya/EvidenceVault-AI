/**
 * Investigation Service
 * Business logic for investigation lifecycle management including
 * CRUD operations, team membership, and evidence association.
 *
 * Requirements: 4.4
 */

const Investigation = require('../models/Investigation');
const Evidence = require('../models/Evidence');
const User = require('../models/User');

/**
 * Create a new investigation.
 * @param {Object} data - Investigation data
 * @param {string} data.title - Investigation title (required)
 * @param {string} [data.description] - Investigation description
 * @param {string} userId - ID of the user creating the investigation
 * @returns {Promise<Object>} The created investigation document
 * @throws {Error} If title is missing or creation fails
 */
async function createInvestigation(data, userId) {
  if (!data.title || !data.title.trim()) {
    const error = new Error('Title is required');
    error.code = 'VALIDATION_ERROR';
    throw error;
  }

  const investigation = await Investigation.create({
    title: data.title.trim(),
    description: data.description || '',
    status: 'open',
    createdBy: userId,
    teamMembers: [userId] // Creator is automatically a team member
  });

  return investigation.populate('createdBy', 'email firstName lastName');
}

/**
 * List investigations filtered by team membership.
 * Admins can see all investigations; other users see only those they belong to.
 * @param {string} userId - The requesting user's ID
 * @param {string} userRole - The requesting user's role
 * @param {Object} [options] - Query options
 * @param {string} [options.status] - Filter by status
 * @param {number} [options.limit] - Max results (default: 50)
 * @param {number} [options.skip] - Pagination offset (default: 0)
 * @returns {Promise<Object>} Object with investigations array and total count
 */
async function listInvestigations(userId, userRole, options = {}) {
  const query = {};

  // Admins see all investigations; others see only their team's
  if (userRole !== 'admin') {
    query.teamMembers = userId;
  }

  // Filter by status if provided
  if (options.status) {
    query.status = options.status;
  }

  // Exclude archived investigations by default unless explicitly requested
  if (!options.status) {
    query.status = { $ne: 'archived' };
  }

  const limit = options.limit || 50;
  const skip = options.skip || 0;

  const [investigations, total] = await Promise.all([
    Investigation.find(query)
      .populate('createdBy', 'email firstName lastName')
      .populate('teamMembers', 'email firstName lastName')
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Investigation.countDocuments(query)
  ]);

  return { investigations, total };
}

/**
 * Get a single investigation by ID with associated evidence.
 * @param {string} investigationId - The investigation ID
 * @param {string} userId - The requesting user's ID
 * @param {string} userRole - The requesting user's role
 * @returns {Promise<Object>} Investigation with evidence array
 * @throws {Error} If not found or user lacks access
 */
async function getInvestigationById(investigationId, userId, userRole) {
  const investigation = await Investigation.findById(investigationId)
    .populate('createdBy', 'email firstName lastName')
    .populate('teamMembers', 'email firstName lastName');

  if (!investigation) {
    const error = new Error('Investigation not found');
    error.code = 'NOT_FOUND';
    throw error;
  }

  // Check access: admins can access any; others must be team members
  if (userRole !== 'admin') {
    const isMember = investigation.teamMembers.some(
      member => member._id.toString() === userId.toString()
    );
    if (!isMember) {
      const error = new Error('Access denied');
      error.code = 'FORBIDDEN';
      throw error;
    }
  }

  // Fetch associated evidence
  const evidence = await Evidence.find({ investigationId })
    .populate('uploadedBy', 'email firstName lastName')
    .sort({ uploadedAt: -1 })
    .lean();

  return {
    investigation: investigation.toObject(),
    evidence
  };
}

/**
 * Update an investigation's details or status.
 * @param {string} investigationId - The investigation ID
 * @param {Object} updates - Fields to update (title, description, status)
 * @param {string} userId - The requesting user's ID
 * @param {string} userRole - The requesting user's role
 * @returns {Promise<Object>} The updated investigation
 * @throws {Error} If not found, user lacks access, or validation fails
 */
async function updateInvestigation(investigationId, updates, userId, userRole) {
  const investigation = await Investigation.findById(investigationId);

  if (!investigation) {
    const error = new Error('Investigation not found');
    error.code = 'NOT_FOUND';
    throw error;
  }

  // Check access: admins can update any; others must be team members
  if (userRole !== 'admin') {
    const isMember = investigation.teamMembers.some(
      member => member.toString() === userId.toString()
    );
    if (!isMember) {
      const error = new Error('Access denied');
      error.code = 'FORBIDDEN';
      throw error;
    }
  }

  // Apply allowed updates
  const allowedFields = ['title', 'description', 'status'];
  for (const field of allowedFields) {
    if (updates[field] !== undefined) {
      if (field === 'title' && (!updates.title || !updates.title.trim())) {
        const error = new Error('Title cannot be empty');
        error.code = 'VALIDATION_ERROR';
        throw error;
      }
      investigation[field] = field === 'title' ? updates[field].trim() : updates[field];
    }
  }

  await investigation.save();

  return investigation.populate([
    { path: 'createdBy', select: 'email firstName lastName' },
    { path: 'teamMembers', select: 'email firstName lastName' }
  ]);
}

/**
 * Archive an investigation (admin only).
 * Sets status to 'archived' rather than deleting.
 * @param {string} investigationId - The investigation ID
 * @returns {Promise<Object>} The archived investigation
 * @throws {Error} If not found
 */
async function archiveInvestigation(investigationId) {
  const investigation = await Investigation.findById(investigationId);

  if (!investigation) {
    const error = new Error('Investigation not found');
    error.code = 'NOT_FOUND';
    throw error;
  }

  investigation.status = 'archived';
  await investigation.save();

  return investigation;
}

/**
 * Assign a team member to an investigation.
 * @param {string} investigationId - The investigation ID
 * @param {string} targetUserId - The user ID to add to the team
 * @param {string} requestingUserId - The user making the request
 * @param {string} requestingUserRole - The role of the requesting user
 * @returns {Promise<Object>} The updated investigation
 * @throws {Error} If investigation or user not found, or access denied
 */
async function assignTeamMember(investigationId, targetUserId, requestingUserId, requestingUserRole) {
  const investigation = await Investigation.findById(investigationId);

  if (!investigation) {
    const error = new Error('Investigation not found');
    error.code = 'NOT_FOUND';
    throw error;
  }

  // Check access: admins or the investigation creator can assign team members
  if (requestingUserRole !== 'admin') {
    const isMember = investigation.teamMembers.some(
      member => member.toString() === requestingUserId.toString()
    );
    if (!isMember) {
      const error = new Error('Access denied');
      error.code = 'FORBIDDEN';
      throw error;
    }
  }

  // Verify the target user exists
  const targetUser = await User.findById(targetUserId);
  if (!targetUser) {
    const error = new Error('User not found');
    error.code = 'NOT_FOUND';
    throw error;
  }

  // Check if user is already a team member
  const alreadyMember = investigation.teamMembers.some(
    member => member.toString() === targetUserId.toString()
  );

  if (alreadyMember) {
    const error = new Error('User is already a team member');
    error.code = 'CONFLICT';
    throw error;
  }

  // Add user to team
  investigation.teamMembers.push(targetUserId);
  await investigation.save();

  return investigation.populate([
    { path: 'createdBy', select: 'email firstName lastName' },
    { path: 'teamMembers', select: 'email firstName lastName' }
  ]);
}

/**
 * Remove a team member from an investigation.
 * The investigation creator cannot be removed (they remain implicit owner).
 * @param {string} investigationId - The investigation ID
 * @param {string} targetUserId - The user ID to remove from the team
 * @param {string} requestingUserId - The user making the request
 * @param {string} requestingUserRole - The role of the requesting user
 * @returns {Promise<Object>} The updated investigation
 * @throws {Error} If investigation/user not found, access denied, or
 *                 attempting to remove the investigation creator.
 */
async function removeTeamMember(investigationId, targetUserId, requestingUserId, requestingUserRole) {
  const investigation = await Investigation.findById(investigationId);

  if (!investigation) {
    const error = new Error('Investigation not found');
    error.code = 'NOT_FOUND';
    throw error;
  }

  // Check access: admins or current team members can manage membership.
  if (requestingUserRole !== 'admin') {
    const isMember = investigation.teamMembers.some(
      member => member.toString() === requestingUserId.toString()
    );
    if (!isMember) {
      const error = new Error('Access denied');
      error.code = 'FORBIDDEN';
      throw error;
    }
  }

  // Refuse to remove the investigation creator — they are the implicit owner
  // and removal would orphan the investigation.
  if (investigation.createdBy.toString() === targetUserId.toString()) {
    const error = new Error('Cannot remove the investigation creator from the team');
    error.code = 'CONFLICT';
    throw error;
  }

  const beforeCount = investigation.teamMembers.length;
  investigation.teamMembers = investigation.teamMembers.filter(
    member => member.toString() !== targetUserId.toString()
  );

  if (investigation.teamMembers.length === beforeCount) {
    const error = new Error('User is not a team member of this investigation');
    error.code = 'NOT_FOUND';
    throw error;
  }

  await investigation.save();

  return investigation.populate([
    { path: 'createdBy', select: 'email firstName lastName' },
    { path: 'teamMembers', select: 'email firstName lastName' }
  ]);
}

module.exports = {
  createInvestigation,
  listInvestigations,
  getInvestigationById,
  updateInvestigation,
  archiveInvestigation,
  assignTeamMember,
  removeTeamMember
};
