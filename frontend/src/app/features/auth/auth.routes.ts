import { Routes } from '@angular/router';
import { authGuard } from '../../core/guards/auth.guard';
import { mustChangePasswordGuard } from '../../core/guards/must-change-password.guard';

/**
 * Auth-feature route table. Mounted at `/auth` by the root router so the
 * full URLs are `/auth/login`, `/auth/mfa-challenge`, etc.
 *
 * The new routes added by the auth-onboarding-completion feature
 * (`mfa-challenge`, `reset-password`, `change-password`) are listed
 * alongside the existing routes here so the existing app boots with
 * them already discoverable; task 25.1 may further restructure or guard
 * them.
 */
export const AUTH_ROUTES: Routes = [
  {
    path: 'login',
    loadComponent: () => import('./login/login.component').then(m => m.LoginComponent),
    title: 'Secure Access Portal'
  },
  {
    path: 'register',
    loadComponent: () => import('./register/register.component').then(m => m.RegisterComponent),
    title: 'Investigator Registration'
  },
  {
    path: 'recovery',
    loadComponent: () => import('./password-recovery/password-recovery.component').then(m => m.PasswordRecoveryComponent),
    title: 'Password Recovery'
  },
  {
    // Single-use recovery-link landing page. Reads `?token=` from the URL
    // and posts to /auth/reset-password.
    path: 'reset-password',
    loadComponent: () => import('./reset-password/reset-password.component').then(m => m.ResetPasswordComponent),
    title: 'Reset Password'
  },
  {
    // Post-login MFA challenge view, reached only when /auth/login returns
    // `{ mfaRequired: true, challengeToken }`. The challenge token is held
    // in memory by AuthService; if it's missing the component bounces back
    // to /auth/login.
    path: 'mfa-challenge',
    loadComponent: () => import('./mfa-challenge/mfa-challenge.component').then(m => m.MfaChallengeComponent),
    title: 'MFA Challenge'
  },
  {
    // Mandatory passphrase change for users with `mustChangePassword: true`
    // in their access token. Protected by the auth guard so anonymous
    // visits get redirected to /auth/login first; the must-change-password
    // guard is a no-op for users who do not have the flag set.
    path: 'change-password',
    loadComponent: () => import('./change-password/change-password.component').then(m => m.ChangePasswordComponent),
    canActivate: [authGuard, mustChangePasswordGuard],
    title: 'Change Password'
  },
  {
    path: 'session-expired',
    loadComponent: () => import('./session-terminated/session-terminated.component').then(m => m.SessionTerminatedComponent),
    title: 'Session Terminated'
  },
  {
    // The auth interceptor and IdleTimerService both navigate to
    // /auth/session-terminated; alias the route so both spellings reach
    // the same component without duplicating the import.
    path: 'session-terminated',
    loadComponent: () => import('./session-terminated/session-terminated.component').then(m => m.SessionTerminatedComponent),
    title: 'Session Terminated'
  },
  {
    path: 'onboarding',
    loadComponent: () => import('./onboarding/onboarding-shell.component').then(m => m.OnboardingShellComponent),
    children: [
      {
        path: 'identity',
        loadComponent: () => import('./onboarding/identity-verification/identity-verification.component').then(m => m.IdentityVerificationComponent),
        title: 'Identity Verification'
      },
      {
        path: 'role',
        loadComponent: () => import('./onboarding/role-clearance/role-clearance.component').then(m => m.RoleClearanceComponent),
        title: 'Role & Clearance'
      },
      {
        path: 'workspace',
        loadComponent: () => import('./onboarding/workspace-setup/workspace-setup.component').then(m => m.WorkspaceSetupComponent),
        title: 'Workspace Setup'
      },
      {
        path: 'mfa',
        loadComponent: () => import('./onboarding/mfa-verification/mfa-verification.component').then(m => m.MfaVerificationComponent),
        title: 'MFA Verification'
      },
      {
        path: 'activation',
        loadComponent: () => import('./onboarding/activation/activation.component').then(m => m.ActivationComponent),
        title: 'Activation Complete'
      },
      { path: '', redirectTo: 'identity', pathMatch: 'full' }
    ]
  },
  {
    path: '',
    redirectTo: 'login',
    pathMatch: 'full'
  }
];
