import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface ForgotPasswordResponse {
  ok: true;
}

export interface ResetPasswordResponse {
  ok: true;
}

/**
 * Thin wrapper around the password-recovery endpoints. These endpoints are
 * also exposed through {@link AuthService} for legacy callers; this service
 * gives feature components a single-purpose dependency without dragging in
 * the rest of the auth surface.
 */
@Injectable({
  providedIn: 'root'
})
export class PasswordRecoveryApiService {
  private readonly apiUrl = `${environment.apiBaseUrl}/auth`;

  constructor(private http: HttpClient) {}

  /**
   * Requests a password-recovery email. The backend always responds 202 with
   * a fixed-shape body — the response does not reveal whether the email
   * matched an account, was a disabled user, or had no match at all.
   */
  forgot(email: string): Observable<ForgotPasswordResponse> {
    return this.http.post<ForgotPasswordResponse>(`${this.apiUrl}/forgot-password`, { email });
  }

  /**
   * Consumes a single-use recovery token and sets a new password. The token
   * is rejected with 400 `RESET_TOKEN_INVALID` if it has been consumed,
   * expired, or does not match a stored token hash.
   */
  reset(token: string, newPassword: string): Observable<ResetPasswordResponse> {
    return this.http.post<ResetPasswordResponse>(`${this.apiUrl}/reset-password`, {
      token,
      newPassword
    });
  }
}
