import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';

/**
 * Wire shape returned by `GET /api/auth/me` and `PATCH /api/auth/me`.
 * Sensitive credential and MFA material is stripped server-side via the
 * User schema's `toJSON` method.
 */
export interface UserProfile {
  _id: string;
  email: string;
  role: 'investigator' | 'reviewer' | 'admin';
  firstName: string;
  lastName: string;
  phone?: string | null;
  dateOfBirth?: string | null;
  avatarDataUrl?: string | null;
  bio?: string | null;
  mfaEnabled: boolean;
  isDisabled: boolean;
  lastLogin?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Patch body for `PATCH /api/auth/me`. Every field is optional; only the
 * keys actually present are applied. Pass `null` to clear an optional field
 * (e.g. removing an avatar or wiping the date of birth).
 */
export interface ProfilePatch {
  firstName?: string;
  lastName?: string;
  phone?: string | null;
  dateOfBirth?: string | null;
  avatarDataUrl?: string | null;
  bio?: string | null;
}

interface ProfileEnvelope {
  user: UserProfile;
}

/**
 * Self-service profile API. Backed by `/api/auth/me`. Email and role are
 * intentionally NOT editable here — both go through admin paths.
 */
@Injectable({ providedIn: 'root' })
export class ProfileService {
  private readonly api = inject(ApiService);

  /** Fetch the currently-authenticated user's full profile. */
  getMe(): Observable<UserProfile> {
    return this.api
      .get<ProfileEnvelope>('/auth/me')
      .pipe(map(response => response.user));
  }

  /** Apply a partial update to the current user's profile. */
  updateMe(patch: ProfilePatch): Observable<UserProfile> {
    return this.api
      .patch<ProfileEnvelope>('/auth/me', patch)
      .pipe(map(response => response.user));
  }
}
