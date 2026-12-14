import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, map } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface MfaEnrollResponse {
  /**
   * `otpauth://` URI suitable for rendering as a QR code in an authenticator app.
   * Format: `otpauth://totp/EvidenceVault:<email>?secret=<base32>&issuer=EvidenceVault&algorithm=SHA1&digits=6&period=30`
   */
  provisioningUri: string;
  /** Base32-encoded TOTP secret. Shown to users who cannot scan the QR code. */
  secretBase32: string;
  /** Exactly 10 single-use recovery codes. Returned exactly once at enrollment. */
  recoveryCodes: string[];
}

export interface MfaActivateResponse {
  mfaEnabled: true;
}

export interface MfaVerifyResponse {
  accessToken: string;
  refreshToken: string;
  recoveryCodesExhausted?: boolean;
}

export interface MfaDisableResponse {
  ok: true;
}

/**
 * Thin wrapper around the MFA endpoints under `/auth/mfa/*`.
 *
 * `verify` is duplicated here as a convenience for components that operate
 * purely on the MFA challenge surface (e.g. mfa-challenge component); the
 * higher-level `AuthService.mfaVerify` additionally stores the resulting
 * tokens. Callers that want session state to be updated should prefer
 * `AuthService.mfaVerify`.
 */
@Injectable({
  providedIn: 'root'
})
export class MfaApiService {
  private readonly apiUrl = `${environment.apiBaseUrl}/auth/mfa`;

  constructor(private http: HttpClient) {}

  /**
   * Begins MFA enrollment. The server generates a fresh TOTP secret and
   * 10 recovery codes, persists them in pending state, and returns the
   * provisioning URI plus the recovery codes exactly once.
   *
   * Returns 409 `MFA_ALREADY_ENROLLED` if the user already has MFA enabled.
   */
  enroll(): Observable<MfaEnrollResponse> {
    return this.http.post<{ otpauthUri: string; secretBase32: string; recoveryCodes: string[] }>(
      `${this.apiUrl}/enroll`, {}
    ).pipe(
      map(res => ({
        provisioningUri: res.otpauthUri,
        secretBase32: res.secretBase32,
        recoveryCodes: res.recoveryCodes
      }))
    );
  }

  /**
   * Activates a pending MFA enrollment by verifying a TOTP code generated
   * from the secret returned by {@link enroll}.
   *
   * Returns 400 `MFA_CODE_INVALID` for an incorrect code or 409 `MFA_NOT_PENDING`
   * if the user is not in pending-activation state.
   */
  activate(code: string): Observable<MfaActivateResponse> {
    return this.http.post<MfaActivateResponse>(`${this.apiUrl}/activate`, { code });
  }

  /**
   * Exchanges a 5-minute MFA challenge token plus a TOTP or recovery code
   * for access + refresh tokens.
   *
   * Returns 401 `MFA_CHALLENGE_FAILED` for any verification failure.
   */
  verify(challengeToken: string, code: string): Observable<MfaVerifyResponse> {
    return this.http.post<MfaVerifyResponse>(`${this.apiUrl}/verify`, {
      challengeToken,
      code
    });
  }

  /**
   * Disables MFA for the authenticated user after re-verifying a TOTP or
   * recovery code. On success the server revokes all sessions for the user.
   *
   * Returns 401 `MFA_CHALLENGE_FAILED` for an invalid code or 403
   * `MFA_ENROLLMENT_REQUIRED` if the user's role mandates MFA.
   */
  disable(code: string): Observable<MfaDisableResponse> {
    return this.http.post<MfaDisableResponse>(`${this.apiUrl}/disable`, { code });
  }
}
