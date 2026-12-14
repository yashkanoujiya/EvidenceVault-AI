import { Routes } from '@angular/router';
import { InvestigationListComponent } from './investigation-list/investigation-list.component';
import { InvestigationDetailComponent } from './investigation-detail/investigation-detail.component';

export const INVESTIGATIONS_ROUTES: Routes = [
  {
    path: '',
    component: InvestigationListComponent,
    title: 'Investigations'
  },
  {
    path: ':id',
    component: InvestigationDetailComponent,
    title: 'Investigation Details'
  }
];
