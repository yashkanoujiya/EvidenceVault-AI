import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  AbstractControl,
  FormBuilder,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators
} from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { PasswordRecoveryApiService } from '../../../core/services/password-recovery-api.service';

/**
 * Backend error codes consulted by the reset-password flow. Source of
 * truth: the Error Code Catalogue in design.md.
 */
const RESET_TOKEN_INVALID_CODE = 'RESET_TOKEN_INVALID';
const VALIDATION_ERROR_CODE = 'VALIDATION_ERROR';

/**
 * Password length bounds from Requirement 1.6 / 1.8. Mirrored client-side
 * so users get immediate feedback before submit, without relying on the
 * backend round-trip to surface a length violation.
 */
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

/**
 * Permanent error message rendered when the supplied token is missing or
 * the backend declares it invalid/consumed/expired. The wording is shared
 * across both code paths so a missing-token landing and a 400-from-server
 * landing read identically to the user.
 */
const RESET_TOKEN_INVALID_MESSAGE =
  'This recovery link has expired or already been used. Please request a new one.';

/**
 * Generic copy used for unexpected transport / 5xx outcomes. Anything
 * the backend cannot identify by code falls back to this.
 */
const GENERIC_ERROR_MESSAGE =
  'Something went wrong while updating your password. Please try again.';

/**
 * Flash message handed to the login screen via `router.navigate(..., { state })`
 * after a successful redemption. Login can read it from `history.state`
 * the next time it boots.
 */
const PASSWORD_UPDATED_FLASH_MESSAGE =
  'Password updated. Sign in with your new password.';

/**
 * Existing recovery-request route in `auth.routes.ts` (the spec text
 * names it `/auth/password-recovery`; the routing file mounts it at
 * `/auth/recovery`). The route table is owned by task 25.1 — this
 * component links to the path that is actually wired today.
 */
const RECOVERY_ROUTE = '/auth/recovery';

@Component({
  selector: 'app-reset-password',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, RouterLink],
  templateUrl: './reset-password.component.html',
  styleUrl: './reset-password.component.scss'
})
export class ResetPasswordComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly recoveryApi = inject(PasswordRecoveryApiService);

  resetForm: FormGroup;

  readonly recoveryRoute = RECOVERY_ROUTE;
  readonly passwordMinLength = PASSWORD_MIN_LENGTH;
  readonly passwordMaxLength = PASSWORD_MAX_LENGTH;

  /** True while the redeem request is in flight. Disables the submit button. */
  isSubmitting = signal<boolean>(false);

  /**
   * When true the component renders the terminal RESET_TOKEN_INVALID
   * panel: there is no form, no banner, no retry. This is set when the
   * token query param is missing or empty (no API call made) AND when
   * the backend returns 400 RESET_TOKEN_INVALID. The wording is the same
   * in both cases per the task spec.
   */
  tokenInvalid = signal<boolean>(false);

  /**
   * Transient banner used for non-terminal errors (network, 5xx, and
   * VALIDATION_ERROR cases that don't map to a known field). Cleared on
   * the next submit. Field-level VALIDATION_ERROR responses are surfaced
   * on the corresponding form control instead, not here.
   */
  errorMessage = signal<string | null>(null);

  hidePassword = signal<boolean>(true);
  hideConfirm = signal<boolean>(true);

  /** Captured from `?token=`; null when the param is missing or empty. */
  private token: string | null = null;

  constructor() {
    this.resetForm = this.fb.group(
      {
        newPassword: [
          '',
          [
            Validators.required,
            Validators.minLength(PASSWORD_MIN_LENGTH),
            Validators.maxLength(PASSWORD_MAX_LENGTH)
          ]
        ],
        confirmPassword: ['', [Validators.required]]
      },
      { validators: passwordsMatchValidator }
    );
  }

  ngOnInit(): void {
    const tokenParam = this.route.snapshot.queryParamMap.get('token');
    if (typeof tokenParam !== 'string' || tokenParam.length === 0) {
      // Per task spec: when the token is missing/empty render the
      // RESET_TOKEN_INVALID panel immediately without making the call.
      this.tokenInvalid.set(true);
      this.token = null;
      return;
    }
    this.token = tokenParam;
  }

  togglePassword(): void {
    this.hidePassword.update(v => !v);
  }

  toggleConfirm(): void {
    this.hideConfirm.update(v => !v);
  }

  onSubmit(): void {
    if (this.tokenInvalid() || !this.token) return;
    if (this.resetForm.invalid) {
      this.resetForm.markAllAsTouched();
      return;
    }

    this.isSubmitting.set(true);
    this.errorMessage.set(null);

    const newPassword = this.resetForm.value.newPassword as string;

    this.recoveryApi.reset(this.token, newPassword).subscribe({
      next: () => {
        this.isSubmitting.set(false);
        // Per task spec: navigate to /auth/login with a success flash.
        // The flash message is carried via Angular router state; the
        // login screen can pull it out of `history.state` on entry.
        this.router.navigate(['/auth/login'], {
          state: {
            passwordResetCompleted: true,
            flashMessage: PASSWORD_UPDATED_FLASH_MESSAGE
          }
        });
      },
      error: (error: HttpErrorResponse) => {
        this.isSubmitting.set(false);
        this.applyError(error);
      }
    });
  }

  /**
   * Routes the structured backend error to the right surface:
   *  - RESET_TOKEN_INVALID  → terminal panel (`tokenInvalid`).
   *  - VALIDATION_ERROR     → field-level error from `details.field` when
   *                           supplied; banner otherwise.
   *  - any other / network  → generic banner.
   */
  private applyError(error: HttpErrorResponse): void {
    const code = this.getErrorCode(error);

    if (code === RESET_TOKEN_INVALID_CODE) {
      // Permanent terminal state — there is nothing the user can do on
      // this page to recover; they must request a fresh link.
      this.tokenInvalid.set(true);
      return;
    }

    if (code === VALIDATION_ERROR_CODE) {
      const field = this.getDetailsField(error);
      if (field === 'newPassword' || field === 'confirmPassword') {
        const control = this.resetForm.get(field);
        if (control) {
          control.setErrors({
            ...(control.errors ?? {}),
            backendValidation: true
          });
          control.markAsTouched();
        }
        this.errorMessage.set(
          `Password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`
        );
        return;
      }
      // VALIDATION_ERROR without a recognized field still surfaces as a
      // banner so the user is not stranded silently.
      this.errorMessage.set(GENERIC_ERROR_MESSAGE);
      return;
    }

    if (error.status === 0) {
      this.errorMessage.set(
        'Unable to reach the server. Check your connection and try again.'
      );
      return;
    }

    this.errorMessage.set(GENERIC_ERROR_MESSAGE);
  }

  /** Pulls `body.code` out of an `HttpErrorResponse` defensively. */
  private getErrorCode(error: HttpErrorResponse): string | undefined {
    const body = error.error;
    if (body && typeof body === 'object' && 'code' in body) {
      const code = (body as { code: unknown }).code;
      return typeof code === 'string' ? code : undefined;
    }
    return undefined;
  }

  /** Pulls `body.details.field` out of an `HttpErrorResponse` defensively. */
  private getDetailsField(error: HttpErrorResponse): string | undefined {
    const body = error.error;
    if (
      body &&
      typeof body === 'object' &&
      'details' in body &&
      body.details &&
      typeof body.details === 'object' &&
      'field' in (body.details as Record<string, unknown>)
    ) {
      const field = (body.details as { field: unknown }).field;
      return typeof field === 'string' ? field : undefined;
    }
    return undefined;
  }

  /**
   * Read the permanent-error message. Wired through a getter so the
   * template can reference it without leaking the constant directly.
   */
  get tokenInvalidMessage(): string {
    return RESET_TOKEN_INVALID_MESSAGE;
  }
}

/**
 * Cross-field validator that flags a mismatch between the password and
 * its confirmation field. Lifted out of the class body so the inline
 * form construction stays readable.
 */
function passwordsMatchValidator(control: AbstractControl): ValidationErrors | null {
  const pw = control.get('newPassword');
  const cp = control.get('confirmPassword');
  if (!pw || !cp) return null;
  if (pw.value !== cp.value && cp.value.length > 0) {
    cp.setErrors({ ...(cp.errors || {}), passwordMismatch: true });
    return { passwordMismatch: true };
  }
  // Clear our own error when values now match, but preserve other errors.
  if (cp.errors && cp.errors['passwordMismatch']) {
    const { passwordMismatch, ...rest } = cp.errors;
    cp.setErrors(Object.keys(rest).length ? rest : null);
  }
  return null;
}
