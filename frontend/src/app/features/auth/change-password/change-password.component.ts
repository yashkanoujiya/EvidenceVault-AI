import { Component, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  AbstractControl,
  FormBuilder,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators
} from '@angular/forms';
import { Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { AuthService } from '../../../core/services/auth.service';

/**
 * Backend error codes consulted by the change-password flow. Source of
 * truth: the design's Error Code Catalogue.
 */
const INVALID_CREDENTIALS_CODE = 'INVALID_CREDENTIALS';
const VALIDATION_ERROR_CODE = 'VALIDATION_ERROR';

/** Bounds enforced server-side per Requirement 4.10. Mirrored client-side. */
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

/**
 * Post-login default landing route. Mirrors the convention in
 * {@link LoginComponent} which falls back to `/dashboard` when no
 * `returnUrl` is supplied. Hardcoded here because change-password is a
 * gate the user must clear before reaching any protected route, so there
 * is no meaningful `returnUrl` to honour.
 */
const POST_LOGIN_DEFAULT = '/dashboard';

/**
 * Set of form-control names the backend may legitimately reference via
 * `details.field` on a `VALIDATION_ERROR`. Anything outside this set is
 * surfaced as a banner only — we never call `setErrors` on a control that
 * does not exist, since that would silently no-op and rob the user of
 * any feedback.
 */
const KNOWN_FIELDS = new Set(['currentPassword', 'newPassword', 'confirmPassword']);

@Component({
  selector: 'app-change-password',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './change-password.component.html',
  styleUrl: './change-password.component.scss'
})
export class ChangePasswordComponent {
  private readonly fb = inject(FormBuilder);
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);

  readonly changeForm: FormGroup = this.fb.group(
    {
      currentPassword: ['', [Validators.required]],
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

  readonly isSubmitting = signal<boolean>(false);
  readonly errorMessage = signal<string | null>(null);
  readonly hideCurrent = signal<boolean>(true);
  readonly hideNew = signal<boolean>(true);
  readonly hideConfirm = signal<boolean>(true);

  toggleCurrent(): void { this.hideCurrent.update(v => !v); }
  toggleNew(): void { this.hideNew.update(v => !v); }
  toggleConfirm(): void { this.hideConfirm.update(v => !v); }

  onSubmit(): void {
    if (this.changeForm.invalid) {
      this.changeForm.markAllAsTouched();
      return;
    }

    this.isSubmitting.set(true);
    this.errorMessage.set(null);

    const { currentPassword, newPassword } = this.changeForm.value as {
      currentPassword: string;
      newPassword: string;
    };

    this.authService.changePassword(currentPassword, newPassword).subscribe({
      next: () => {
        // Requirement 4.10: on success the server clears
        // `mustChangePassword` on the User record. The user is, however,
        // still holding an access token whose claims include
        // `mustChangePassword: true` — if we navigate away now, the
        // mustChangePasswordGuard will read that stale claim and bounce
        // the user straight back here. Refresh the access token first so
        // the new JWT (which the server signs without the claim) replaces
        // the stale one in localStorage and the AuthService's in-memory
        // cache. Refresh is best-effort: if it fails, fall through to
        // navigation regardless and let the auth interceptor handle any
        // 401 the next request encounters.
        this.authService.refreshToken().subscribe({
          next: () => this.completeNavigation(),
          error: () => this.completeNavigation()
        });
      },
      error: (error: HttpErrorResponse) => {
        this.isSubmitting.set(false);
        this.applyError(error);
      }
    });
  }

  private completeNavigation(): void {
    this.isSubmitting.set(false);
    this.router.navigateByUrl(POST_LOGIN_DEFAULT);
  }

  /**
   * Surfaces the structured backend error at field level when possible,
   * otherwise falls back to a banner message.
   *
   *   - {@code INVALID_CREDENTIALS} (HTTP 401) — field-level error on
   *     `currentPassword`. The design only ever produces this code on
   *     `change-password` for a wrong current password.
   *   - {@code VALIDATION_ERROR} (HTTP 400) — the server includes
   *     `details.field` identifying the offending control. Only fields in
   *     {@link KNOWN_FIELDS} are honoured; anything else falls through to
   *     the banner so the user is not left guessing.
   *   - everything else — generic banner per the task brief.
   */
  private applyError(error: HttpErrorResponse): void {
    const code = this.getErrorCode(error);

    if (code === INVALID_CREDENTIALS_CODE) {
      this.changeForm.get('currentPassword')?.setErrors({
        invalidCredentials: true
      });
      this.errorMessage.set('Current password is incorrect.');
      return;
    }

    if (code === VALIDATION_ERROR_CODE) {
      const field = this.getValidationField(error);
      if (field && KNOWN_FIELDS.has(field)) {
        this.changeForm.get(field)?.setErrors({
          backendValidation: true
        });
        this.errorMessage.set(this.bannerForField(field));
        return;
      }
      // No usable field hint — surface as banner.
      this.errorMessage.set('The server rejected the submitted values. Please review and try again.');
      return;
    }

    if (error.status === 0) {
      this.errorMessage.set('Unable to reach the server. Check your connection and try again.');
      return;
    }

    this.errorMessage.set('Unable to change your password. Please try again.');
  }

  private getErrorCode(error: HttpErrorResponse): string | undefined {
    const body = error.error;
    if (body && typeof body === 'object' && 'code' in body) {
      const code = (body as { code: unknown }).code;
      return typeof code === 'string' ? code : undefined;
    }
    return undefined;
  }

  /**
   * Reads `details.field` off the structured error envelope. The backend
   * controller emits `details: { field: 'currentPassword' | 'newPassword' }`
   * for `VALIDATION_ERROR`; tolerate any other shape by returning
   * `undefined`.
   */
  private getValidationField(error: HttpErrorResponse): string | undefined {
    const body = error.error;
    if (!body || typeof body !== 'object') return undefined;
    const details = (body as { details?: unknown }).details;
    if (!details || typeof details !== 'object') return undefined;
    const field = (details as { field?: unknown }).field;
    return typeof field === 'string' ? field : undefined;
  }

  private bannerForField(field: string): string {
    if (field === 'newPassword') {
      return `New password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`;
    }
    if (field === 'currentPassword') {
      return 'Current password is required.';
    }
    return 'The server rejected the submitted values. Please review and try again.';
  }
}

/**
 * Cross-field validator that flags `confirmPassword` when it diverges
 * from `newPassword`. Mounted on the parent group so it has access to
 * both controls; writes the error onto `confirmPassword` so the template
 * can render it adjacent to the offending input.
 */
function passwordsMatchValidator(control: AbstractControl): ValidationErrors | null {
  const pw = control.get('newPassword');
  const cp = control.get('confirmPassword');
  if (!pw || !cp) return null;
  if (pw.value !== cp.value && cp.value.length > 0) {
    cp.setErrors({ ...(cp.errors || {}), passwordMismatch: true });
    return { passwordMismatch: true };
  }
  if (cp.errors && cp.errors['passwordMismatch']) {
    const { passwordMismatch, ...rest } = cp.errors;
    cp.setErrors(Object.keys(rest).length ? rest : null);
  }
  return null;
}
