import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, tap, catchError, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface MfaChallenge {
  mfaRequired: true;
  challengeToken: string;
}

/**
 * Backwards-compatible alias kept for existing callers that imported
 * the original tokens-only response shape.
 */
export type AuthResponse = AuthTokens;

/**
 * The login endpoint may either return access + refresh tokens (no MFA)
 * or an MFA challenge that must be exchanged via {@link AuthService.mfaVerify}.
 */
export type LoginResponse = AuthTokens | MfaChallenge;

export interface RegisterResponse {
  userId: string;
}

export interface ForgotPasswordResponse {
  ok: true;
}

export interface ResetPasswordResponse {
  ok: true;
}

export interface MfaVerifyResponse extends AuthTokens {
  recoveryCodesExhausted?: boolean;
}

export interface LogoutAllResponse {
  revoked: number;
}

export interface ChangePasswordResponse {
  ok: true;
}

export interface User {
  id: string;
  email: string;
  role: 'investigator' | 'reviewer' | 'admin';
  firstName: string;
  lastName: string;
}

interface TokenPayload {
  sub: string;
  email: string;
  role: 'investigator' | 'reviewer' | 'admin';
  firstName: string;
  lastName: string;
  exp: number;
  iat: number;
}

/**
 * Type guard distinguishing the MFA-challenge variant of {@link LoginResponse}
 * from the access/refresh token variant.
 */
export function isMfaChallenge(response: LoginResponse): response is MfaChallenge {
  return (response as MfaChallenge).mfaRequired === true;
}

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private readonly apiUrl = `${environment.apiBaseUrl}/auth`;
  private readonly ACCESS_TOKEN_KEY = 'ev_access_token';
  private readonly REFRESH_TOKEN_KEY = 'ev_refresh_token';

  private currentUserSubject = new BehaviorSubject<User | null>(this.getUserFromToken());
  public currentUser$ = this.currentUserSubject.asObservable();

  private isRefreshing = false;

  /**
   * In-memory only — never persisted. Holds the most recent MFA challenge
   * token returned from /auth/login so the MFA challenge component can
   * read it without exposing it through query params or local storage.
   */
  private pendingMfaChallengeToken: string | null = null;

  constructor(private http: HttpClient) {}

  login(credentials: LoginRequest): Observable<LoginResponse> {
    return this.http.post<LoginResponse>(`${this.apiUrl}/login`, credentials).pipe(
      tap(response => {
        if (isMfaChallenge(response)) {
          this.pendingMfaChallengeToken = response.challengeToken;
        } else {
          this.pendingMfaChallengeToken = null;
          this.storeTokens(response.accessToken, response.refreshToken);
          this.currentUserSubject.next(this.getUserFromToken());
        }
      })
    );
  }

  register(data: RegisterRequest): Observable<RegisterResponse> {
    return this.http.post<RegisterResponse>(`${this.apiUrl}/register`, data);
  }

  logout(): Observable<{ success: boolean }> {
    return this.http.post<{ success: boolean }>(`${this.apiUrl}/logout`, {}).pipe(
      tap(() => this.clearSession()),
      catchError(err => {
        this.clearSession();
        return throwError(() => err);
      })
    );
  }

  /**
   * Revokes every active refresh-token jti for the current user.
   * Server returns the count of newly revoked sessions.
   */
  logoutAll(): Observable<LogoutAllResponse> {
    return this.http.post<LogoutAllResponse>(`${this.apiUrl}/logout-all`, {}).pipe(
      tap(() => this.clearSession()),
      catchError(err => {
        this.clearSession();
        return throwError(() => err);
      })
    );
  }

  refreshToken(): Observable<{ accessToken: string }> {
    const refreshToken = this.getRefreshToken();
    if (!refreshToken) {
      return throwError(() => new Error('No refresh token available'));
    }

    this.isRefreshing = true;
    return this.http.post<{ accessToken: string }>(`${this.apiUrl}/refresh`, { refreshToken }).pipe(
      tap(response => {
        localStorage.setItem(this.ACCESS_TOKEN_KEY, response.accessToken);
        this.currentUserSubject.next(this.getUserFromToken());
        this.isRefreshing = false;
      }),
      catchError(err => {
        this.isRefreshing = false;
        this.clearSession();
        return throwError(() => err);
      })
    );
  }

  /**
   * Initiates the password-recovery flow. The backend always responds 202
   * with a fixed-shape body regardless of whether the email matches a user.
   */
  forgotPassword(email: string): Observable<ForgotPasswordResponse> {
    return this.http.post<ForgotPasswordResponse>(`${this.apiUrl}/forgot-password`, { email });
  }

  /**
   * Consumes a single-use recovery token and sets a new password.
   * On success the server revokes all sessions for the user; the caller
   * must therefore re-authenticate.
   */
  resetPassword(token: string, newPassword: string): Observable<ResetPasswordResponse> {
    return this.http.post<ResetPasswordResponse>(`${this.apiUrl}/reset-password`, {
      token,
      newPassword
    });
  }

  /**
   * Exchanges a 5-minute MFA challenge token plus a 6-digit TOTP or recovery
   * code for access + refresh tokens following the existing login response shape.
   */
  mfaVerify(challengeToken: string, code: string): Observable<MfaVerifyResponse> {
    return this.http
      .post<MfaVerifyResponse>(`${this.apiUrl}/mfa/verify`, { challengeToken, code })
      .pipe(
        tap(response => {
          this.pendingMfaChallengeToken = null;
          this.storeTokens(response.accessToken, response.refreshToken);
          this.currentUserSubject.next(this.getUserFromToken());
        })
      );
  }

  /**
   * Verifies the user's current password and updates it to {@code newPassword}.
   * On success the server clears {@code mustChangePassword} on the user record.
   */
  changePassword(currentPassword: string, newPassword: string): Observable<ChangePasswordResponse> {
    return this.http.post<ChangePasswordResponse>(`${this.apiUrl}/change-password`, {
      currentPassword,
      newPassword
    });
  }

  /**
   * Returns the in-memory MFA challenge token captured from the most recent
   * login that required MFA, or null if no challenge is pending.
   */
  getPendingMfaChallengeToken(): string | null {
    return this.pendingMfaChallengeToken;
  }

  /**
   * Clears the in-memory MFA challenge token. Call this when the challenge
   * has been abandoned (e.g. user navigates away from the MFA challenge page).
   */
  clearPendingMfaChallengeToken(): void {
    this.pendingMfaChallengeToken = null;
  }

  /**
   * Applies access + refresh tokens obtained from an external endpoint
   * (e.g. `MfaApiService.verify`) to the local session: persists them
   * to local storage, decodes the user payload, and clears any pending
   * MFA challenge token.
   *
   * Components that perform an MFA exchange directly through
   * {@link MfaApiService} call this helper to sync the AuthService cache,
   * mirroring the side effects that `AuthService.login` and
   * `AuthService.mfaVerify` apply internally.
   */
  applyAuthTokens(tokens: AuthTokens): void {
    this.pendingMfaChallengeToken = null;
    this.storeTokens(tokens.accessToken, tokens.refreshToken);
    this.currentUserSubject.next(this.getUserFromToken());
  }

  /**
   * Clears the in-memory user, the in-memory MFA challenge token, and the
   * persisted access + refresh tokens without making any network call.
   *
   * Used by the auth interceptor on unrecoverable 401s (revoked refresh
   * token, ACCOUNT_DISABLED) where the server has already invalidated the
   * session and a logout HTTP call would be redundant or guaranteed to fail.
   */
  clearLocalSession(): void {
    this.clearSession();
  }

  getAccessToken(): string | null {
    return localStorage.getItem(this.ACCESS_TOKEN_KEY);
  }

  getRefreshToken(): string | null {
    return localStorage.getItem(this.REFRESH_TOKEN_KEY);
  }

  isAuthenticated(): boolean {
    const token = this.getAccessToken();
    if (!token) return false;
    return !this.isTokenExpired(token);
  }

  isTokenExpired(token: string): boolean {
    const payload = this.decodeToken(token);
    if (!payload) return true;
    const now = Math.floor(Date.now() / 1000);
    return payload.exp < now;
  }

  hasRole(role: string | string[]): boolean {
    const user = this.currentUserSubject.value;
    if (!user) return false;
    const roles = Array.isArray(role) ? role : [role];
    return roles.includes(user.role);
  }

  getCurrentUser(): User | null {
    return this.currentUserSubject.value;
  }

  getIsRefreshing(): boolean {
    return this.isRefreshing;
  }

  private storeTokens(accessToken: string, refreshToken: string): void {
    localStorage.setItem(this.ACCESS_TOKEN_KEY, accessToken);
    localStorage.setItem(this.REFRESH_TOKEN_KEY, refreshToken);
  }

  private clearSession(): void {
    localStorage.removeItem(this.ACCESS_TOKEN_KEY);
    localStorage.removeItem(this.REFRESH_TOKEN_KEY);
    this.currentUserSubject.next(null);
    this.pendingMfaChallengeToken = null;
  }

  private getUserFromToken(): User | null {
    const token = this.getAccessToken();
    if (!token) return null;

    const payload = this.decodeToken(token);
    if (!payload) return null;

    return {
      id: payload.sub,
      email: payload.email,
      role: payload.role,
      firstName: payload.firstName,
      lastName: payload.lastName
    };
  }

  private decodeToken(token: string): TokenPayload | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const payload = JSON.parse(atob(parts[1]));
      return payload as TokenPayload;
    } catch {
      return null;
    }
  }
}
