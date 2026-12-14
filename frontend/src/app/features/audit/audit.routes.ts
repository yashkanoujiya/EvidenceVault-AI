import { Routes } from '@angular/router';
import { authGuard } from '../../core/guards/auth.guard';
import { roleGuard } from '../../core/guards/role.guard';
import { AuditTrailComponent } from './audit-trail/audit-trail.component';

export const AUDIT_ROUTES: Routes = [
  {
    path: '',
    component: AuditTrailComponent,
    canActivate: [authGuard, roleGuard],
    data: { roles: ['admin', 'reviewer'] }
  }
];
