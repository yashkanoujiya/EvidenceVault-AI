import { Routes } from '@angular/router';
import { AdminUsersComponent } from './admin-users/admin-users.component';

/**
 * Routes for the `/admin/users` surface. The list view is the only entry
 * point introduced by this task; create/edit dialogs are added by a later
 * task (23.2) and surfaced inline rather than via dedicated routes.
 *
 * Requirements: 4.3, 4.5, 4.9, 4.13, 5.5
 */
export const ADMIN_USERS_ROUTES: Routes = [
  {
    path: '',
    component: AdminUsersComponent,
    title: 'User Management'
  }
];
