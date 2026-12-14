import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatDividerModule } from '@angular/material/divider';
import { EvidenceService } from '../services/evidence.service';
import { Evidence, VerificationResult } from '../models/evidence.models';
import { NotificationToastService } from '../../../shared/components/notification-toast/notification-toast.service';

@Component({
  selector: 'app-evidence-verify',
  standalone: true,
  imports: [
    CommonModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatDividerModule
  ],
  templateUrl: './evidence-verify.component.html',
  styleUrl: './evidence-verify.component.scss'
})
export class EvidenceVerifyComponent implements OnInit {
  evidence: Evidence | null = null;
  verificationResult: VerificationResult | null = null;
  isLoading = true;
  isVerifying = false;
  evidenceId = '';

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private evidenceService: EvidenceService,
    private notify: NotificationToastService
  ) {}

  ngOnInit(): void {
    this.evidenceId = this.route.snapshot.paramMap.get('id') || '';
    if (this.evidenceId) {
      this.loadEvidence();
    }
  }

  loadEvidence(): void {
    this.isLoading = true;
    this.evidenceService.getEvidence(this.evidenceId).subscribe({
      next: (evidence) => {
        this.evidence = evidence;
        this.isLoading = false;
      },
      error: () => {
        this.isLoading = false;
        this.notify.error('Failed to load evidence');
      }
    });
  }

  verify(): void {
    if (!this.evidenceId) return;

    this.isVerifying = true;
    this.verificationResult = null;

    this.evidenceService.verifyEvidence(this.evidenceId).subscribe({
      next: (result) => {
        this.verificationResult = result;
        this.isVerifying = false;
      },
      error: (err) => {
        this.isVerifying = false;
        this.notify.error('Verification failed: ' + (err.error || 'Unknown error'));
      }
    });
  }

  get isVerified(): boolean {
    return this.verificationResult?.status === 'verified';
  }

  get isTampered(): boolean {
    return this.verificationResult?.status === 'tampered';
  }

  goBack(): void {
    this.router.navigate(['/evidence', this.evidenceId]);
  }

  goToList(): void {
    this.router.navigate(['/evidence']);
  }
}
