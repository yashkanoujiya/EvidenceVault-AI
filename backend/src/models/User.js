/**
 * User Model
 * Mongoose schema for platform users with role-based access control,
 * account lockout tracking, session management, MFA, admin-lifecycle,
 * and onboarding state fields.
 */

const mongoose = require('mongoose');

const ONBOARDING_STATES = [
  'identity_pending',
  'identity_complete',
  'mfa_pending',
  'mfa_complete',
  'role_pending',
  'role_complete',
  'workspace_pending',
  'workspace_complete',
  'activated'
];

const UserSchema = new mongoose.Schema({
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  passwordHash: {
    type: String,
    required: true
  },
  role: {
    type: String,
    enum: ['investigator', 'reviewer', 'admin'],
    required: true
  },
  firstName: {
    type: String,
    required: true,
    trim: true
  },
  lastName: {
    type: String,
    required: true,
    trim: true
  },

  // Optional self-service profile fields. All four are user-editable via
  // PATCH /api/auth/me. `phone` is stored as supplied (no E.164 enforcement)
  // so international numbers and extensions are preserved verbatim.
  // `avatarDataUrl` carries a data URL (e.g. `data:image/png;base64,...`)
  // capped client-side at 1 MB so the user document stays small.
  phone: {
    type: String,
    default: null,
    trim: true
  },
  dateOfBirth: {
    type: Date,
    default: null
  },
  avatarDataUrl: {
    type: String,
    default: null
  },
  bio: {
    type: String,
    default: null,
    trim: true,
    maxlength: 500
  },

  isLocked: {
    type: Boolean,
    default: false
  },
  failedAttempts: {
    type: Number,
    default: 0
  },
  lockedUntil: {
    type: Date,
    default: null
  },
  lastLogin: {
    type: Date,
    default: null
  },

  // Admin lifecycle
  isDisabled: {
    type: Boolean,
    default: false
  },
  disabledAt: {
    type: Date,
    default: null
  },
  disabledBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  mustChangePassword: {
    type: Boolean,
    default: false
  },

  // Multi-factor authentication (TOTP)
  mfaEnabled: {
    type: Boolean,
    default: false
  },
  mfaPendingActivation: {
    type: Boolean,
    default: false
  },
  mfaSecretCiphertext: {
    type: String,
    default: null
  },
  mfaSecretIv: {
    type: String,
    default: null
  },
  mfaSecretTag: {
    type: String,
    default: null
  },
  recoveryCodeHashes: {
    type: [String],
    default: []
  },

  // Onboarding workflow state
  onboardingState: {
    type: String,
    enum: ONBOARDING_STATES,
    default: 'identity_pending'
  },

  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

/**
 * Pre-save hook to update the updatedAt timestamp on every save.
 */
UserSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

/**
 * Ensure sensitive credential and MFA material is never returned in JSON
 * responses. Strips passwordHash, the encrypted MFA secret triple, and the
 * bcrypt hashes of recovery codes.
 */
UserSchema.methods.toJSON = function () {
  const obj = this.toObject();
  delete obj.passwordHash;
  delete obj.mfaSecretCiphertext;
  delete obj.mfaSecretIv;
  delete obj.mfaSecretTag;
  delete obj.recoveryCodeHashes;
  return obj;
};

module.exports = mongoose.model('User', UserSchema);
