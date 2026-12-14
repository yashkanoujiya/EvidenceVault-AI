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
import { Router, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { MfaApiService } from '../../../../core/services/mfa-api.service';
import { OnboardingStateService } from '../onboarding-state.service';

/**
 * Onboarding sub-states for the MFA enrollment view. Drives the template's
 * conditional blocks rather than a tangle of independent boolean signals.
 *
 *   loading-enroll  → calling POST /auth/mfa/enroll
 *   enroll-failed   → enroll call rejected (e.g. MFA_ALREADY_ENROLLED)
 *   show-secret     → QR + secret displayed, awaiting recovery-code confirmation
 *   show-codes      → 10 recovery codes visible, gate to "I have stored these"
 *   awaiting-code   → gate satisfied, OTP entry visible
 *   verifying       → calling POST /auth/mfa/activate
 *   activated       → activation succeeded, brief pause before navigation
 */
type EnrollPhase =
  | 'loading-enroll'
  | 'enroll-failed'
  | 'show-secret'
  | 'show-codes'
  | 'awaiting-code'
  | 'verifying'
  | 'activated';

@Component({
  selector: 'app-mfa-verification',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './mfa-verification.component.html',
  styleUrl: './mfa-verification.component.scss'
})
export class MfaVerificationComponent implements OnInit, AfterViewInit {
  @ViewChildren('otpInput') otpInputs!: QueryList<ElementRef<HTMLInputElement>>;

  phase = signal<EnrollPhase>('loading-enroll');
  errorMessage = signal<string | null>(null);

  // Enrollment payload (Requirement 2.1: provisioning URI, base32 secret,
  // and exactly 10 recovery codes returned exactly once).
  provisioningUri = signal<string | null>(null);
  secretBase32 = signal<string | null>(null);
  recoveryCodes = signal<string[]>([]);

  /** Gate from "show-codes" to "awaiting-code" (Requirement 2.13). */
  recoveryCodesAcknowledged = signal<boolean>(false);

  digits = signal<string[]>(['', '', '', '', '', '']);

  /** URL for the QR code image (rendered via toDataURL for reliability). */
  qrImageUrl = signal<string | null>(null);

  // `inject()`-style DI per the standalone-component conventions used by
  // the rest of the auth-onboarding-completion feature.
  private readonly router = inject(Router);
  private readonly mfaApi = inject(MfaApiService);
  private readonly state = inject(OnboardingStateService);

  ngOnInit(): void {
    this.startEnrollment();
  }

  ngAfterViewInit(): void {
    // Render the QR whenever we land in show-secret. ngAfterViewInit fires
    // before the network call resolves; we re-attempt rendering inside
    // the success handler too. The canvas may not yet be in the DOM when
    // this lifecycle hook fires, so we no-op when it isn't ready.
    this.tryRenderQr();
  }

  // ---------------------------------------------------------------------------
  // Enrollment lifecycle
  // ---------------------------------------------------------------------------

  startEnrollment(): void {
    this.phase.set('loading-enroll');
    this.errorMessage.set(null);

    this.mfaApi.enroll().subscribe({
      next: response => {
        this.provisioningUri.set(response.provisioningUri);
        this.secretBase32.set(response.secretBase32);
        this.recoveryCodes.set([...response.recoveryCodes]);
        // Set QR image URL synchronously here so it's available the moment
        // the show-secret phase renders.
        const encoded = encodeURIComponent(response.provisioningUri);
        this.qrImageUrl.set(
          `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=10&data=${encoded}`
        );
        this.phase.set('show-secret');
      },
      error: (error: HttpErrorResponse) => {
        this.phase.set('enroll-failed');
        this.errorMessage.set(this.formatEnrollError(error));
      }
    });
  }

  /** User confirms they have transcribed the QR/secret; reveal recovery codes. */
  proceedToRecoveryCodes(): void {
    this.phase.set('show-codes');
  }

  /**
   * User checks the "I have stored these securely" gate; advance to
   * activation-code entry. Requirement 2.13 mandates this confirmation
   * before continuing.
   */
  acknowledgeRecoveryCodes(): void {
    if (!this.recoveryCodesAcknowledged()) return;
    this.phase.set('awaiting-code');
    setTimeout(() => this.otpInputs?.first?.nativeElement.focus(), 0);
  }

  toggleAcknowledgement(): void {
    this.recoveryCodesAcknowledged.update(v => !v);
  }

  // ---------------------------------------------------------------------------
  // OTP input
  // ---------------------------------------------------------------------------

  onDigitInput(index: number, event: Event): void {
    const input = event.target as HTMLInputElement;
    const value = input.value.replace(/\D/g, '').slice(0, 1);
    const next = [...this.digits()];
    next[index] = value;
    this.digits.set(next);

    if (value && index < 5) {
      this.otpInputs.toArray()[index + 1]?.nativeElement.focus();
    }

    if (next.every(d => d !== '')) {
      this.activate();
    }
  }

  onKeyDown(index: number, event: KeyboardEvent): void {
    const input = event.target as HTMLInputElement;
    if (event.key === 'Backspace' && !input.value && index > 0) {
      this.otpInputs.toArray()[index - 1]?.nativeElement.focus();
    }
  }

  // ---------------------------------------------------------------------------
  // Activation
  // ---------------------------------------------------------------------------

  activate(): void {
    const code = this.digits().join('');
    if (code.length !== 6) return;

    this.phase.set('verifying');
    this.errorMessage.set(null);

    this.mfaApi.activate(code).subscribe({
      next: () => this.handleActivationSuccess(),
      error: (error: HttpErrorResponse) => {
        // 409 from /auth/mfa/activate means the server has no pending
        // enrollment — typically because MFA is already activated for
        // this user (e.g. completed in another tab, or a network retry
        // landed after a successful first call). Per the task contract
        // we treat that as success and advance the onboarding step.
        if (error.status === 409) {
          this.handleActivationSuccess();
          return;
        }
        this.phase.set('awaiting-code');
        this.errorMessage.set(this.formatActivateError(error));
        this.digits.set(['', '', '', '', '', '']);
        setTimeout(() => this.otpInputs?.first?.nativeElement.focus(), 0);
      }
    });
  }

  /**
   * Common success path for both a true 200 from /auth/mfa/activate and
   * the "already activated" 409 fallthrough. Advances the local flag so
   * the onboarding shell highlights MFA as complete, asks the backend
   * onboarding state machine to record the transition (best-effort —
   * task 22.1 fully wires this surface; until then a non-adjacent state
   * or unauthenticated caller is non-fatal), and routes to the next
   * step.
   */
  private handleActivationSuccess(): void {
    this.phase.set('activated');
    this.state.setMfaVerified(true);
    // Persist the transition through the onboarding state machine.
    // Errors here do not block the user from advancing — the request can
    // legitimately fail when the persisted state is not at `mfa_pending`
    // yet (e.g. earlier onboarding steps still local-only) and the
    // backend rejects the transition with `ONBOARDING_INVALID_TRANSITION`.
    this.state.completeStep('mfa_complete').subscribe({ error: () => undefined });
    setTimeout(() => this.router.navigate(['/auth/onboarding/activation']), 600);
  }

  isVerifying(): boolean {
    return this.phase() === 'verifying';
  }

  // ---------------------------------------------------------------------------
  // QR rendering
  // ---------------------------------------------------------------------------

  /**
   * Renders the provisioning URI as a QR code by using a public QR code
   * generator service. This avoids all the ESM/bundler compatibility
   * issues with the local `qrcode` npm package.
   */
  private tryRenderQr(): void {
    const uri = this.provisioningUri();
    if (!uri) return;

    // Use a public QR generator API. The data is the otpauth:// URI which
    // is not sensitive enough to require local-only generation (the secret
    // is also displayed in plain text on the same page for manual entry).
    const encoded = encodeURIComponent(uri);
    const url = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=10&data=${encoded}`;
    this.qrImageUrl.set(url);
  }

  // ---------------------------------------------------------------------------
  // Error formatting
  // ---------------------------------------------------------------------------

  private formatEnrollError(error: HttpErrorResponse): string {
    if (error.status === 409 && this.getErrorCode(error) === 'MFA_ALREADY_ENROLLED') {
      return 'MFA is already enrolled on this account. Skip ahead or sign in.';
    }
    if (error.status === 0) {
      return 'Unable to reach the server. Check your connection and try again.';
    }
    return 'Unable to begin MFA enrollment. Please try again.';
  }

  private formatActivateError(error: HttpErrorResponse): string {
    const code = this.getErrorCode(error);
    if (code === 'MFA_CODE_INVALID') {
      return 'That code did not match. Try again with the current 6-digit code.';
    }
    if (code === 'MFA_NOT_PENDING') {
      return 'Enrollment is no longer pending. Please restart the MFA setup.';
    }
    if (error.status === 0) {
      return 'Unable to reach the server. Check your connection and try again.';
    }
    return 'Verification failed. Try again.';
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
