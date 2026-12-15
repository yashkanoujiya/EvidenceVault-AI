import { Routes } from '@angular/router';

/**
 * Reports feature routes with lazy-loaded components.
 * Requirements: 2.5, 3.7
 */
export const REPORTS_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./reports-list/reports-list.component').then(m => m.ReportsListComponent),
    title: 'Reports'
  },
  {
    path: ':evidenceId',
    loadComponent: () =>
      import('./report-viewer/report-viewer.component').then(m => m.ReportViewerComponent),
    title: 'Evidence Review Report'
  }
];
