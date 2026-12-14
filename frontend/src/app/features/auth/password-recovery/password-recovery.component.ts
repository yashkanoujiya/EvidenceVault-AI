import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { PasswordRecoveryApiService } from '../../../core/services/password-recovery-api.service';

/**
 * Password recovery entry-point. Wired to `POST /api/auth/forgot-password`
 * via {@link PasswordRecoveryApiService}.
 *
 * Enumeration-resistance contract (Requirement 1.1, 1.5/1.7/1.8):
 * the UI surface is byte-for-byte identical for hits, misses, disabled
 * accounts, validation failures from the server, rate-limited 429s, and
 * network errors. The component therefore *always* transitions to the
 * success state once the request settles, regardless of outcome. The
 * only failure path that surfaces visible feedback is the synchronous
 * client-side email-format check, which never reaches the network.
 */
@Component({
  selector: 'app-password-recovery',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, RouterLink],
  templateUrl: './password-recovery.component.html',
  styleUrl: './password-recovery.component.scss'
})
export class PasswordRecoveryComponent {
  private readonly fb = inject(FormBuilder);
  private readonly recoveryApi = inject(PasswordRecoveryApiService);

  readonly recoveryForm: FormGroup = this.fb.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]]
  });

  readonly isSubmitting = signal(false);
  readonly isSubmitted = signal(false);

  /**
   * Fixed success message rendered for every settled request, regardless
   * of backend status. See Requirement 1.1 for the byte-for-byte invariant.
   */
  readonly successMessage =
    'If an account with that email exists, a recovery link has been sent.';

  onSubmit(): void {
    if (this.recoveryForm.invalid) {
      this.recoveryForm.markAllAsTouched();
      return;
    }

    this.isSubmitting.set(true);
    const email = this.recoveryForm.value.email as string;

    this.recoveryApi.forgot(email).subscribe({
      next: () => this.completeFlow(),
      // Backend 4xx (validation), 429 (rate-limited), 5xx, and transport
      // errors are all collapsed into the same success panel — the user
      // cannot distinguish "no such email" from any other failure mode.
      error: () => this.completeFlow()
    });
  }

  resetFlow(): void {
    this.isSubmitted.set(false);
    this.recoveryForm.reset();
  }

  private completeFlow(): void {
    this.isSubmitting.set(false);
    this.isSubmitted.set(true);
  }
}
