import {
  AfterViewInit,
  Component,
  ElementRef,
  OnInit,
  QueryList,
  ViewChildren,
  inject,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { AuthService } from '../../../core/services/auth.service';
import { MfaApiService } from '../../../core/services/mfa-api.service';

/**
 * Modes for the post-login MFA challenge view.
 *
 * `totp`     — six-digit one-time code entry (default)
 * `recovery` — single 10-character recovery code field, used when the user
 *              has lost access to their authenticator device
 *
 * Requirement 2.5 mandates that both code types are accepted by
 * `/auth/mfa/verify`; the backend tries TOTP first, then bcrypt-compares
 * against stored recovery-code hashes. The frontend just routes the input
 * to the same endpoint.
 */
type ChallengeMode = 'totp' | 'recovery';

/**
 * Length constraints sourced from the design document.
 *
 * - 6 digits for TOTP (Requirement 2.1: `digits=6`)
 * - 10 characters for recovery codes (Glossary: RecoveryCode is 10 chars)
 */
const TOTP_LENGTH = 6;
const RECOVERY_CODE_LENGTH = 10;

/**
 * Backend error codes consulted by the verify-error switch. Centralised so
 * the branch logic stays explicit rather than depending on magic strings
 * scattered across the file.
 */
const MFA_INVALID_CODE = 'MFA_INVALID_CODE';
const MFA_CHALLENGE_FAILED = 'MFA_CHALLENGE_FAILED';
const MFA_CHALLENGE_INVALID = 'MFA_CHALLENGE_INVALID';
const MFA_CHALLENGE_EXPIRED = 'MFA_CHALLENGE_EXPIRED';
const MFA_CHALLENGE_REPLAY = 'MFA_CHALLENGE_REPLAY';
const ACCOUNT_LOCKED_CODE = 'ACCOUNT_LOCKED';

/**
 * Post-login MFA challenge view.
 *
 * Reached when `/auth/login` returns `{ mfaRequired: true, challengeToken }`.
 * The challenge token is held in memory by `AuthService.pendingMfaChallengeToken`
 * (set by `LoginComponent` via `AuthService.login`); this component reads it
 * via `getPendingMfaChallengeToken()`. If the token is missing — typically a
 * direct nav to /auth/mfa-challenge — the component bounces back to login.
 *
 * Submit posts to `MfaApiService.verify({ challengeToken, code })` and on
 * success calls `AuthService.applyAuthTokens(...)` so the rest of the app
 * sees the authenticated user immediately, then routes to `returnUrl`
 * (defaulting to `/dashboard`, the same target `LoginComponent` uses).
 *
 * Error handling matches Requirement 2.5 plus the design's error catalogue:
 *
 *   - 401 `MFA_INVALID_CODE` / `MFA_CHALLENGE_FAILED` →
 *       inline error, form remains interactive so the user can retry
 *   - 401 `MFA_CHALLENGE_INVALID` / `MFA_CHALLENGE_EXPIRED` /
 *     `MFA_CHALLENGE_REPLAY` →
 *       challenge is unrecoverable; route back to /auth/login with a flash
 *   - 423 `ACCOUNT_LOCKED` →
 *       route to /auth/session-terminated?reason=revoked (the locked-out
 *       account state matches the "your session is no longer valid"
 *       interaction better than a login-page flash)
 *
 * Standalone, signal-based state, `inject()` for DI. Uses only the existing
 * forensic-teal SCSS tokens (Requirement 5.5 — no new design primitives).
 */
@Component({
  selector: 'app-mfa-challenge',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './mfa-challenge.component.html',
  styleUrl: './mfa-challenge.component.scss'
})
export class MfaChallengeComponent implements OnInit, AfterViewInit {
  @ViewChildren('otpInput') otpInputs!: QueryList<ElementRef<HTMLInputElement>>;

  private readonly authService = inject(AuthService);
  private readonly mfaApi = inject(MfaApiService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  mode = signal<ChallengeMode>('totp');
  digits = signal<string[]>(this.emptyDigits());
  recoveryCode = signal<string>('');

  isVerifying = signal<boolean>(false);
  errorMessage = signal<string | null>(null);

  private challengeToken: string | null = null;
  private returnUrl = '/dashboard';

  ngOnInit(): void {
    // Requirement 2.5: the challenge token is held in memory by AuthService
    // after login. If it's missing the user reached this page directly
    // without an MFA-required login, so we send them back to start over.
    this.challengeToken = this.authService.getPendingMfaChallengeToken();
    if (!this.challengeToken) {
      this.router.navigate(['/auth/login']);
      return;
    }

    const queryReturnUrl = this.route.snapshot.queryParams['returnUrl'];
    if (typeof queryReturnUrl === 'string' && queryReturnUrl.length > 0) {
      this.returnUrl = queryReturnUrl;
    }
  }

  ngAfterViewInit(): void {
    setTimeout(() => this.focusFirstInput(), 0);
  }

  // ---------------------------------------------------------------------------
  // Mode toggle
  // ---------------------------------------------------------------------------

  switchToRecovery(): void {
    this.mode.set('recovery');
    this.errorMessage.set(null);
    this.digits.set(this.emptyDigits());
  }

  switchToTotp(): void {
    this.mode.set('totp');
    this.errorMessage.set(null);
    this.recoveryCode.set('');
    setTimeout(() => this.focusFirstInput(), 0);
  }

  // ---------------------------------------------------------------------------
  // TOTP input handling — mirrors MfaVerificationComponent for consistency
  // ---------------------------------------------------------------------------

  onDigitInput(index: number, event: Event): void {
    const input = event.target as HTMLInputElement;
    const value = input.value.replace(/\D/g, '').slice(0, 1);
    const next = [...this.digits()];
    next[index] = value;
    this.digits.set(next);

    if (value && index < TOTP_LENGTH - 1) {
      this.otpInputs.toArray()[index + 1]?.nativeElement.focus();
    }

    if (next.every(d => d !== '')) {
      this.submit();
    }
  }

  onKeyDown(index: number, event: KeyboardEvent): void {
    const input = event.target as HTMLInputElement;
    if (event.key === 'Backspace' && !input.value && index > 0) {
      this.otpInputs.toArray()[index - 1]?.nativeElement.focus();
    }
  }

  // ---------------------------------------------------------------------------
  // Recovery-code input handling
  // ---------------------------------------------------------------------------

  onRecoveryCodeInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    // Recovery codes are alphanumeric; trim whitespace and clamp to length.
    const cleaned = input.value.replace(/\s+/g, '').slice(0, RECOVERY_CODE_LENGTH);
    this.recoveryCode.set(cleaned);
  }

  // ---------------------------------------------------------------------------
  // Submit
  // ---------------------------------------------------------------------------

  submit(): void {
    if (!this.challengeToken || this.isVerifying()) return;

    const code = this.collectCode();
    if (!code) return;

    this.isVerifying.set(true);
    this.errorMessage.set(null);

    this.mfaApi.verify(this.challengeToken, code).subscribe({
      next: response => {
        // Apply the tokens through AuthService so the rest of the app picks
        // up the new session synchronously (currentUser$, hasRole, the
        // auth interceptor's bearer attachment, etc.). The pending MFA
        // challenge token is also cleared inside applyAuthTokens.
        this.authService.applyAuthTokens({
          accessToken: response.accessToken,
          refreshToken: response.refreshToken
        });
        this.isVerifying.set(false);
        this.router.navigateByUrl(this.returnUrl);
      },
      error: (error: HttpErrorResponse) => {
        this.isVerifying.set(false);
        this.handleVerifyError(error);
      }
    });
  }

  /**
   * Returns the code to submit, or {@code null} if the input is incomplete.
   * Six digits for TOTP mode, exactly ten characters for recovery mode.
   */
  private collectCode(): string | null {
    if (this.mode() === 'totp') {
      const code = this.digits().join('');
      return code.length === TOTP_LENGTH ? code : null;
    }
    const recovery = this.recoveryCode().trim();
    return recovery.length === RECOVERY_CODE_LENGTH ? recovery : null;
  }

  /**
   * Returns true when the form has enough input for the current mode.
   * Drives the disabled state of the submit button without requiring the
   * user to mash Enter to discover validation.
   */
  canSubmit(): boolean {
    if (this.isVerifying()) return false;
    if (this.mode() === 'totp') {
      return this.digits().every(d => d !== '');
    }
    return this.recoveryCode().trim().length === RECOVERY_CODE_LENGTH;
  }

  // ---------------------------------------------------------------------------
  // Error branching
  // ---------------------------------------------------------------------------

  /**
   * Routes verify-failure responses to the correct UX, per the task spec
   * and the backend error catalogue:
   *
   *   - 401 MFA_INVALID_CODE / MFA_CHALLENGE_FAILED → inline error,
   *     keep the form interactive (the same challenge token remains valid
   *     until 5-minute expiry or until the account locks under the
   *     5-attempts policy — Requirement 2.7)
   *
   *   - 401 MFA_CHALLENGE_INVALID / MFA_CHALLENGE_EXPIRED /
   *     MFA_CHALLENGE_REPLAY → challenge token is unrecoverable, abandon
   *     and bounce back to /auth/login with a flash query param so the
   *     login page can surface a "your verification expired, please sign
   *     in again" banner. We also clear the in-memory challenge token so
   *     stale state cannot leak into a fresh login attempt.
   *
   *   - 423 ACCOUNT_LOCKED → 5+ failed attempts elapsed; route to the
   *     session-terminated screen with reason=revoked, matching the
   *     existing terminate flow for hard-stops.
   *
   *   - everything else → generic inline error, form stays interactive.
   */
  private handleVerifyError(error: HttpErrorResponse): void {
    const code = this.getErrorCode(error);

    if (error.status === 423 || code === ACCOUNT_LOCKED_CODE) {
      this.authService.clearPendingMfaChallengeToken();
      this.router.navigate(['/auth/session-terminated'], {
        queryParams: { reason: 'revoked' }
      });
      return;
    }

    if (
      error.status === 401 &&
      (code === MFA_CHALLENGE_INVALID ||
        code === MFA_CHALLENGE_EXPIRED ||
        code === MFA_CHALLENGE_REPLAY)
    ) {
      this.authService.clearPendingMfaChallengeToken();
      this.router.navigate(['/auth/login'], {
        queryParams: {
          returnUrl: this.returnUrl,
          flash: 'mfa_challenge_expired'
        }
      });
      return;
    }

    // Bad code OR generic verify failure — keep the form interactive so the
    // user can try again with the same challenge token.
    this.errorMessage.set(this.formatInlineError(error, code));
    this.resetInput();
  }

  /**
   * Inline-error copy. Kept generic so users can't enumerate code validity
   * (TOTP success vs recovery success vs lockout-by-other-means).
   */
  private formatInlineError(error: HttpErrorResponse, code: string | undefined): string {
    if (error.status === 0) {
      return 'Unable to reach the server. Check your connection and try again.';
    }
    if (code === MFA_INVALID_CODE || code === MFA_CHALLENGE_FAILED) {
      return this.mode() === 'totp'
        ? 'That code did not match. Try again with the current 6-digit code.'
        : 'That recovery code is not valid. Each code may be used only once.';
    }
    return 'Verification failed. Check your code and try again.';
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private resetInput(): void {
    if (this.mode() === 'totp') {
      this.digits.set(this.emptyDigits());
      setTimeout(() => this.focusFirstInput(), 0);
    } else {
      this.recoveryCode.set('');
    }
  }

  private focusFirstInput(): void {
    if (this.mode() !== 'totp') return;
    this.otpInputs?.first?.nativeElement.focus();
  }

  private emptyDigits(): string[] {
    return Array.from({ length: TOTP_LENGTH }, () => '');
  }

  private getErrorCode(error: HttpErrorResponse): string | undefined {
    const body = error.error;
    if (body && typeof body === 'object' && 'code' in body) {
      const code = (body as { code: unknown }).code;
      return typeof code === 'string' ? code : undefined;
    }
    return undefined;
  }
}
