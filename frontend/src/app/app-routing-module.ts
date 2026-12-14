import { NgModule } from '@angular/core';
import { RouterModule, Routes, PreloadAllModules } from '@angular/router';
import { authGuard } from './core/guards/auth.guard';
import { roleGuard } from './core/guards/role.guard';
import { LayoutComponent } from './shared/components/layout/layout.component';

const routes: Routes = [
  {
    path: 'auth',
    loadChildren: () => import('./features/auth/auth.routes').then(m => m.AUTH_ROUTES)
  },
  {
    path: '',
    component: LayoutComponent,
    canActivate: [authGuard],
    children: [
      {
        path: 'dashboard',
        loadChildren: () => import('./features/dashboard/dashboard.routes').then(m => m.DASHBOARD_ROUTES)
      },
      {
        path: 'investigations',
        loadChildren: () => import('./features/investigations/investigations.routes').then(m => m.INVESTIGATIONS_ROUTES),
        canActivate: [roleGuard],
        data: { roles: ['investigator', 'admin'] }
      },
      {
        path: 'evidence',
        loadChildren: () => import('./features/evidence/evidence.routes').then(m => m.EVIDENCE_ROUTES),
        canActivate: [roleGuard],
        data: { roles: ['investigator', 'admin'] }
      },
      {
        path: 'analysis',
        loadChildren: () => import('./features/analysis/analysis.routes').then(m => m.ANALYSIS_ROUTES),
        canActivate: [roleGuard],
        data: { roles: ['investigator', 'admin'] }
      },
      {
        path: 'reports',
        loadChildren: () => import('./features/reports/reports.routes').then(m => m.REPORTS_ROUTES),
        canActivate: [roleGuard],
        data: { roles: ['investigator', 'reviewer', 'admin'] }
      },
      {
        path: 'audit',
        loadChildren: () => import('./features/audit/audit.routes').then(m => m.AUDIT_ROUTES),
        canActivate: [roleGuard],
        data: { roles: ['reviewer', 'admin'] }
      },
      {
        path: 'admin',
        loadChildren: () => import('./features/admin/admin.routes').then(m => m.ADMIN_ROUTES),
        canActivate: [roleGuard],
        data: { roles: ['admin'] }
      },
      {
        path: 'profile',
        loadChildren: () => import('./features/profile/profile.routes').then(m => m.PROFILE_ROUTES)
      },
      {
        path: '',
        redirectTo: 'dashboard',
        pathMatch: 'full'
      }
    ]
  },
  {
    path: '**',
    redirectTo: 'auth/login'
  }
];

@NgModule({
  imports: [RouterModule.forRoot(routes, {
    preloadingStrategy: PreloadAllModules
  })],
  exports: [RouterModule]
})
export class AppRoutingModule { }
