import { Routes } from '@angular/router';
import { EvidenceListComponent } from './list/evidence-list.component';
import { EvidenceUploadComponent } from './upload/evidence-upload.component';
import { EvidenceDetailComponent } from './detail/evidence-detail.component';
import { EvidenceVerifyComponent } from './verify/evidence-verify.component';

export const EVIDENCE_ROUTES: Routes = [
  {
    path: '',
    component: EvidenceListComponent,
    title: 'Evidence Items'
  },
  {
    path: 'upload',
    component: EvidenceUploadComponent,
    title: 'Upload Evidence'
  },
  {
    path: ':id',
    component: EvidenceDetailComponent,
    title: 'Evidence Details'
  },
  {
    path: ':id/verify',
    component: EvidenceVerifyComponent,
    title: 'Verify Evidence'
  }
];
