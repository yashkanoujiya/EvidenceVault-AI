import { Routes } from '@angular/router';

/**
 * Admin feature routes. All admin surfaces are gated by the `roleGuard`
 * applied at the parent route level (see app-routing-module.ts) which
 * restricts access to users whose role is `admin`.
 *
 * The default `''` route now lazy-loads the new Admin Command Center
 * overview page — the previous `redirectTo: 'teams'` behaviour was
 * superseded when the overview became the canonical admin landing page.
 *
 * Requirements: 4.2, 4.13, 5.5
 */
export const ADMIN_ROUTES: Routes = [
  {
    path: '',
    loadChildren: () =>
      import('./overview/overview.routes').then(m => m.OVERVIEW_ROUTES)
  },
  {
    path: 'teams',
    loadChildren: () =>
      import('./teams/teams.routes').then(m => m.ADMIN_TEAMS_ROUTES)
  },
  {
    path: 'users',
    loadChildren: () =>
      import('./users/users.routes').then(m => m.ADMIN_USERS_ROUTES)
  }
];
