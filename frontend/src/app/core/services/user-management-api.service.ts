import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';

export type UserRole = 'investigator' | 'reviewer' | 'admin';

export interface ManagedUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: UserRole;
  isDisabled: boolean;
  disabledAt: string | null;
  disabledBy: string | null;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  lastLogin?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserListFilters {
  /** Filter by role; must match the role enumeration used by the backend. */
  role?: UserRole;
  /** Filter by disabled state. */
  isDisabled?: boolean;
  /** Filter by MFA-enabled state. */
  mfaEnabled?: boolean;
  /** Substring match against email / firstName / lastName. */
  q?: string;
  /** Default 25, max 100. */
  limit?: number;
  /** Default 0, min 0. */
  skip?: number;
}

export interface UserListResponse {
  users: ManagedUser[];
  total: number;
  limit: number;
  skip: number;
}

export interface CreateUserPayload {
  email: string;
  firstName: string;
  lastName: string;
  role: UserRole;
  /** Optional. If omitted, the server generates a 16-character random password. */
  temporaryPassword?: string;
}

export interface CreateUserResponse {
  user: ManagedUser;
  /** The temporary password — returned exactly once on creation. */
  temporaryPassword: string;
}

export interface UpdateUserPayload {
  firstName?: string;
  lastName?: string;
  role?: UserRole;
  isDisabled?: boolean;
}

export interface UpdateUserResponse {
  user: ManagedUser;
}

export interface ResetMfaResponse {
  ok: true;
}

export interface ForcePasswordResetResponse {
  ok: true;
}

export interface TerminateSessionsResponse {
  revoked: number;
}

/**
 * Wrapper around the admin user-management endpoints under `/users/*`.
 * All endpoints require the caller to have the `manage_users` permission;
 * non-admin callers receive HTTP 403 `FORBIDDEN`.
 */
@Injectable({
  providedIn: 'root'
})
export class UserManagementApiService {
  private readonly apiUrl = `${environment.apiBaseUrl}/users`;

  constructor(private http: HttpClient) {}

  /**
   * Lists users with optional filters and pagination. Sensitive fields
   * (password hashes, MFA secret material, recovery code hashes) are
   * stripped server-side.
   */
  list(filters: UserListFilters = {}): Observable<UserListResponse> {
    let params = new HttpParams();
    if (filters.role !== undefined) {
      params = params.set('role', filters.role);
    }
    if (filters.isDisabled !== undefined) {
      params = params.set('isDisabled', String(filters.isDisabled));
    }
    if (filters.mfaEnabled !== undefined) {
      params = params.set('mfaEnabled', String(filters.mfaEnabled));
    }
    if (filters.q !== undefined && filters.q !== '') {
      params = params.set('q', filters.q);
    }
    if (filters.limit !== undefined) {
      params = params.set('limit', String(filters.limit));
    }
    if (filters.skip !== undefined) {
      params = params.set('skip', String(filters.skip));
    }
    return this.http.get<UserListResponse>(this.apiUrl, { params });
  }

  /**
   * Creates a new user. The server always sets `mustChangePassword=true`
   * on the created record. The temporary password is returned exactly once.
   */
  create(payload: CreateUserPayload): Observable<CreateUserResponse> {
    return this.http.post<CreateUserResponse>(this.apiUrl, payload);
  }

  /**
   * Applies a partial update. When `isDisabled` transitions from false to
   * true, the server additionally revokes every refresh-token jti for the
   * target user with reason `admin_disable`.
   */
  update(id: string, patch: UpdateUserPayload): Observable<UpdateUserResponse> {
    return this.http.patch<UpdateUserResponse>(`${this.apiUrl}/${id}`, patch);
  }

  /**
   * Convenience wrapper around {@link update} that disables a user. Equivalent
   * to `update(id, { isDisabled: true })`.
   */
  disable(id: string): Observable<UpdateUserResponse> {
    return this.update(id, { isDisabled: true });
  }

  /**
   * Convenience wrapper around {@link update} that re-enables a user.
   * Equivalent to `update(id, { isDisabled: false })`.
   */
  enable(id: string): Observable<UpdateUserResponse> {
    return this.update(id, { isDisabled: false });
  }

  /**
   * Clears the target user's MFA enrollment and revokes all of their sessions
   * with reason `mfa_reset`. Returns 404 `USER_NOT_FOUND` for unknown ids.
   */
  resetMfa(id: string): Observable<ResetMfaResponse> {
    return this.http.post<ResetMfaResponse>(`${this.apiUrl}/${id}/mfa/reset`, {});
  }

  /**
   * Forces the target user to change their password on next login. The
   * server invalidates any prior recovery tokens, issues a new one, emails
   * it through the configured EmailTransport, and revokes all sessions
   * for the target user with reason `password_reset`.
   */
  forcePasswordReset(id: string): Observable<ForcePasswordResetResponse> {
    return this.http.post<ForcePasswordResetResponse>(
      `${this.apiUrl}/${id}/force-password-reset`,
      {}
    );
  }

  /**
   * Revokes every active refresh-token jti for the target user with reason
   * `admin_force_logout`. Returns the count of newly revoked sessions.
   */
  terminateSessions(id: string): Observable<TerminateSessionsResponse> {
    return this.http.post<TerminateSessionsResponse>(
      `${this.apiUrl}/${id}/sessions/terminate`,
      {}
    );
  }
}
