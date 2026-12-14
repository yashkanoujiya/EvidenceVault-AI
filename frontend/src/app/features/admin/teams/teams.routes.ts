import { Routes } from '@angular/router';
import { AdminTeamsComponent } from './admin-teams/admin-teams.component';

/**
 * Routes for the `/admin/teams` surface. The list view is the only entry
 * point — member management happens inline through dialogs rather than a
 * separate route.
 *
 * Requirements: 4.11, 4.13, 5.5
 */
export const ADMIN_TEAMS_ROUTES: Routes = [
  {
    path: '',
    component: AdminTeamsComponent,
    title: 'Team Management'
  }
];
