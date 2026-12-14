import { Component, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Router, ActivatedRoute, RouterLink } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { HttpErrorResponse } from '@angular/common/http';
import { AuthService, isMfaChallenge, LoginResponse } from '../../../core/services/auth.service';

/**
 * Backend error codes consulted by the login flow. Matching the design's
 * error catalogue keeps the branch logic explicit rather than smuggling
 * magic strings through the switch statements below.
 */
const ACCOUNT_DISABLED_CODE = 'ACCOUNT_DISABLED';
const MFA_ENROLLMENT_REQUIRED_CODE = 'MFA_ENROLLMENT_REQUIRED';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    RouterLink,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule
  ],
  templateUrl: './login.component.html',
  styleUrl: './login.component.scss'
})
export class LoginComponent {
  loginForm: FormGroup;
  hidePassword = signal(true);
  isLoading = signal(false);
  errorMessage = signal<string | null>(null);

  private returnUrl: string;

  constructor(
    private fb: FormBuilder,
    private authService: AuthService,
    private router: Router,
    private route: ActivatedRoute
  ) {
    this.loginForm = this.fb.group({
      email: ['', [Validators.required, Validators.email]],
      password: ['', [Validators.required, Validators.minLength(6)]]
    });

    this.returnUrl = this.route.snapshot.queryParams['returnUrl'] || '/dashboard';
  }

  togglePasswordVisibility(): void {
    this.hidePassword.update(value => !value);
  }

  onSubmit(): void {
    if (this.loginForm.invalid) {
      this.loginForm.markAllAsTouched();
      return;
    }

    this.isLoading.set(true);
    this.errorMessage.set(null);

    const { email, password } = this.loginForm.value;

    this.authService.login({ email, password }).subscribe({
      next: (response: LoginResponse) => {
        this.isLoading.set(false);
        // Requirement 2.4: when the server signals MFA, it returns
        // `{ mfaRequired: true, challengeToken }` and NO access/refresh
        // tokens. The AuthService stores the challenge token in memory; the
        // mfa-challenge component reads it via getPendingMfaChallengeToken().
        if (isMfaChallenge(response)) {
          this.router.navigate(['/auth/mfa-challenge'], {
            queryParams: { returnUrl: this.returnUrl }
          });
          return;
        }
        // Tokens are already persisted by AuthService.login's tap.
        this.router.navigateByUrl(this.returnUrl);
      },
      error: (error: HttpErrorResponse) => {
        this.isLoading.set(false);
        this.handleLoginError(error);
      }
    });
  }

  /**
   * Branches on the structured backend error envelope rather than HTTP
   * status alone, because both ACCOUNT_DISABLED and MFA_ENROLLMENT_REQUIRED
   * surface as 403 (Requirements 2.9, 4.7) and must drive different UX:
   *
   *   - ACCOUNT_DISABLED         → inline disabled-user message
   *   - MFA_ENROLLMENT_REQUIRED  → navigate to /auth/onboarding/mfa with banner
   *   - everything else          → existing inline error message
   */
  private handleLoginError(error: HttpErrorResponse): void {
    const code = this.getErrorCode(error);

    if (error.status === 403 && code === MFA_ENROLLMENT_REQUIRED_CODE) {
      this.router.navigate(['/auth/onboarding/mfa'], {
        queryParams: {
          returnUrl: this.returnUrl,
          banner: 'mfa_enrollment_required'
        }
      });
      return;
    }

    if (error.status === 403 && code === ACCOUNT_DISABLED_CODE) {
      this.errorMessage.set(
        'Your account has been disabled. Contact an administrator.'
      );
      return;
    }

    this.errorMessage.set(this.getErrorMessage(error));
  }

  private getErrorCode(error: HttpErrorResponse): string | undefined {
    const body = error.error;
    if (body && typeof body === 'object' && 'code' in body) {
      const code = (body as { code: unknown }).code;
      return typeof code === 'string' ? code : undefined;
    }
    return undefined;
  }

  private getErrorMessage(error: HttpErrorResponse): string {
    switch (error.status) {
      case 401:
        return 'Invalid email or password. Please try again.';
      case 423:
        return 'Your account has been locked due to too many failed login attempts. Please try again in 30 minutes.';
      case 0:
        return 'Unable to connect to the server. Please check your network connection.';
      default:
        return error.error?.error || 'An unexpected error occurred. Please try again.';
    }
  }
}
