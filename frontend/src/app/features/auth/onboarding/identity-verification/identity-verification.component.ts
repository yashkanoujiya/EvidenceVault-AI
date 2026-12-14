import { Component, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup, Validators, AbstractControl, ValidationErrors } from '@angular/forms';
import { Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { AuthService } from '../../../../core/services/auth.service';
import { OnboardingStateService } from '../onboarding-state.service';

@Component({
  selector: 'app-identity-verification',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './identity-verification.component.html',
  styleUrl: './identity-verification.component.scss'
})
export class IdentityVerificationComponent {
  identityForm: FormGroup;
  isSubmitting = signal(false);
  errorMessage = signal<string | null>(null);
  hidePassword = signal(true);
  hideConfirm = signal(true);

  constructor(
    private fb: FormBuilder,
    private authService: AuthService,
    private router: Router,
    private state: OnboardingStateService
  ) {
    const saved = this.state.getIdentity();
    this.identityForm = this.fb.group({
      firstName: [saved?.firstName || '', [Validators.required, Validators.minLength(2)]],
      lastName: [saved?.lastName || '', [Validators.required, Validators.minLength(2)]],
      email: [saved?.email || '', [Validators.required, Validators.email]],
      agency: [saved?.agency || 'CYBER_CRIME_DIVISION', [Validators.required]],
      department: [saved?.department || '', [Validators.required]],
      password: ['', [Validators.required, Validators.minLength(8)]],
      confirmPassword: ['', [Validators.required]]
    }, { validators: this.passwordMatchValidator });
  }

  togglePassword(): void { this.hidePassword.update(v => !v); }
  toggleConfirm(): void { this.hideConfirm.update(v => !v); }

  onSubmit(): void {
    if (this.identityForm.invalid) {
      this.identityForm.markAllAsTouched();
      // Surface a visible error so the user knows why nothing happened
      const errors: string[] = [];
      if (this.identityForm.get('firstName')?.invalid) errors.push('First Name');
      if (this.identityForm.get('lastName')?.invalid) errors.push('Last Name');
      if (this.identityForm.get('email')?.invalid) errors.push('Email');
      if (this.identityForm.get('department')?.invalid) errors.push('Department');
      if (this.identityForm.get('password')?.invalid) errors.push('Password (min 8 chars)');
      if (this.identityForm.get('confirmPassword')?.invalid || this.identityForm.hasError('passwordMismatch')) {
        errors.push('Confirm Password');
      }
      this.errorMessage.set('Please fix: ' + errors.join(', '));
      return;
    }

    this.isSubmitting.set(true);
    this.errorMessage.set(null);

    const { firstName, lastName, email, password, agency, department } = this.identityForm.value;

    // Save identity to onboarding state
    this.state.setIdentity({ firstName, lastName, email, agency, department });

    // Register with backend, then auto-login to get tokens for subsequent steps
    this.authService.register({ firstName, lastName, email, password }).subscribe({
      next: () => {
        // Auto-login after successful registration to get access tokens
        this.authService.login({ email, password }).subscribe({
          next: () => {
            this.isSubmitting.set(false);
            this.router.navigate(['/auth/onboarding/role']);
          },
          error: () => {
            // Login failed but registration succeeded — proceed anyway
            this.isSubmitting.set(false);
            this.router.navigate(['/auth/onboarding/role']);
          }
        });
      },
      error: (error: HttpErrorResponse) => {
        this.isSubmitting.set(false);
        if (error.status === 409) {
          // User already exists — try to login with their credentials
          this.authService.login({ email, password }).subscribe({
            next: () => {
              this.router.navigate(['/auth/onboarding/role']);
            },
            error: () => {
              this.errorMessage.set('Account exists but login failed. Try signing in from the login page.');
            }
          });
        } else {
          this.errorMessage.set(error.error?.error || 'Registration failed. Please try again.');
        }
      }
    });
  }

  private passwordMatchValidator(control: AbstractControl): ValidationErrors | null {
    const pw = control.get('password');
    const cp = control.get('confirmPassword');
    if (pw && cp && pw.value !== cp.value) {
      cp.setErrors({ passwordMismatch: true });
      return { passwordMismatch: true };
    }
    return null;
  }
}
