import { Routes } from '@angular/router';
import { AnalysisListComponent } from './analysis-list/analysis-list.component';
import { AnalysisResultsComponent } from './analysis-results/analysis-results.component';

export const ANALYSIS_ROUTES: Routes = [
  {
    path: '',
    component: AnalysisListComponent,
    title: 'AI Analysis Hub'
  },
  {
    path: ':evidenceId',
    component: AnalysisResultsComponent,
    title: 'Analysis Results'
  }
];
