import { Routes } from '@angular/router';

/**
 * `/profile` — Operative Profile self-service surface. Available to every
 * authenticated user regardless of role. The auth guard at the parent
 * route level enforces the bearer-token requirement; no additional
 * role guard is needed because the underlying `/api/auth/me` endpoint
 * scopes the response to the calling user.
 */
export const PROFILE_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./profile/profile.component').then(m => m.ProfileComponent),
    title: 'Operative Profile'
  }
];
