import { Routes } from '@angular/router';
import { AdminOverviewComponent } from './admin-overview.component';

/**
 * Routes for the `/admin` (default) Admin Command Center surface. The
 * overview page is the only entry point — sub-pages live under their own
 * children (`/admin/teams`, `/admin/users`).
 */
export const OVERVIEW_ROUTES: Routes = [
  {
    path: '',
    component: AdminOverviewComponent,
    title: 'Admin Command Center'
  }
];
