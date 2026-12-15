import { ChangeDetectorRef, Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule, KeyValuePipe } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTabsModule } from '@angular/material/tabs';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatDividerModule } from '@angular/material/divider';
import { MatListModule } from '@angular/material/list';
import { MatTooltipModule } from '@angular/material/tooltip';
import { forkJoin } from 'rxjs';
import { EvidenceService } from '../services/evidence.service';
import {
  Evidence,
  AIAnalysis,
  IntegrityProof,
  ChainOfCustodyEntry,
  VerificationResult
} from '../models/evidence.models';
import { NotificationToastService } from '../../../shared/components/notification-toast/notification-toast.service';
import { ForensicSummaryComponent } from '../../analysis/forensic-summary/forensic-summary.component';

@Component({
  selector: 'app-evidence-detail',
  standalone: true,
  imports: [
    CommonModule,
    KeyValuePipe,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatTabsModule,
    MatChipsModule,
    MatProgressSpinnerModule,
    MatDividerModule,
    MatListModule,
    MatTooltipModule,
    ForensicSummaryComponent
  ],
  templateUrl: './evidence-detail.component.html',
  styleUrl: './evidence-detail.component.scss'
})
export class EvidenceDetailComponent implements OnInit, OnDestroy {
  uploaderName(user: Evidence['uploadedBy']): string {
    if (typeof user === 'string') return user || 'Unavailable';
    return [user?.firstName, user?.lastName].filter(Boolean).join(' ') || 'Unavailable';
  }

  private refresh?: ReturnType<typeof setTimeout>;
  private destroyed = false;

  ngOnDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.refresh);
  }

  evidence: Evidence | null = null;
  analysis: AIAnalysis | null = null;
  integrityProof: IntegrityProof | null = null;
  chainOfCustody: ChainOfCustodyEntry[] = [];
  verificationResult: VerificationResult | null = null;

  isLoading = true;
  isVerifying = false;
  isDownloading = false;

  constructor(
    private cdr: ChangeDetectorRef,
    private route: ActivatedRoute,
    private router: Router,
    private evidenceService: EvidenceService,
    private notify: NotificationToastService
  ) {}

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.loadEvidenceDetails(id);
    }
  }

  loadEvidenceDetails(id: string): void {
    this.isLoading = !this.evidence;

    forkJoin({
      evidence: this.evidenceService.getEvidence(id),
      chain: this.evidenceService.getChainOfCustody(id)
    }).subscribe({
      next: ({ evidence, chain }) => { this.cdr.markForCheck();
        if (this.destroyed) return;
        this.evidence = evidence;
        if (evidence.workPending) {
          this.refresh = setTimeout(() => this.loadEvidenceDetails(id), 3000);
        }
        this.chainOfCustody = chain;
        this.isLoading = false;

        // Older records predate the two stage fields.
        if (!evidence.analysisStatus || evidence.analysisStatus === 'analyzed') this.loadAnalysis(id);
        if (!evidence.registrationStatus || evidence.registrationStatus === 'verified') this.loadIntegrityProof(id);
      },
      error: () => { this.cdr.markForCheck();
        this.isLoading = false;
        this.notify.error('Failed to load evidence details');
      }
    });
  }

  loadAnalysis(id: string): void {
    this.evidenceService.getAnalysis(id).subscribe({
      next: (analysis) => { this.cdr.markForCheck(); this.analysis = analysis; },
      error: () => { this.cdr.markForCheck(); /* Analysis may not exist yet */ }
    });
  }

  loadIntegrityProof(id: string): void {
    this.evidenceService.getIntegrityProof(id).subscribe({
      next: (proof) => { this.cdr.markForCheck(); this.integrityProof = proof; },
      error: () => { this.cdr.markForCheck(); /* Proof may not exist yet */ }
    });
  }

  triggerVerification(): void {
    if (!this.evidence) return;

    const evidenceId = this.evidence._id || (this.evidence as any).id;
    if (!evidenceId) {
      this.notify.error('Evidence ID not available');
      return;
    }

    this.isVerifying = true;
    this.verificationResult = null;

    this.evidenceService.verifyEvidence(evidenceId).subscribe({
      next: (result) => { this.cdr.markForCheck();
        this.verificationResult = result;
        this.isVerifying = false;
        const message = result.status === 'verified'
          ? 'Evidence integrity verified successfully'
          : 'WARNING: Evidence may have been tampered with';
        this.notify.success(message);
      },
      error: (err) => { this.cdr.markForCheck();
        this.isVerifying = false;
        this.notify.error('Verification failed: ' + (err.error || 'Unknown error'));
      }
    });
  }

  downloadEvidence(): void {
    if (!this.evidence) return;

    this.isDownloading = true;
    this.evidenceService.downloadEvidence(this.evidence._id).subscribe({
      next: (blob) => { this.cdr.markForCheck();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = this.evidence!.originalFilename;
        a.click();
        window.URL.revokeObjectURL(url);
        this.isDownloading = false;
      },
      error: () => { this.cdr.markForCheck();
        this.isDownloading = false;
        this.notify.error('Download failed');
      }
    });
  }

  goBack(): void {
    this.router.navigate(['/evidence']);
  }

  viewReport(): void {
    if (!this.evidence) return;
    const evidenceId = this.evidence._id || (this.evidence as any).id;
    this.router.navigate(['/reports', evidenceId]);
  }

  downloadChainOfCustody(): void {
    if (!this.evidence || this.chainOfCustody.length === 0) return;

    const report = {
      evidenceId: this.evidence._id,
      filename: this.evidence.originalFilename,
      sha256Hash: this.evidence.sha256Hash,
      exportedAt: new Date().toISOString(),
      totalEntries: this.chainOfCustody.length,
      chainOfCustody: this.chainOfCustody.map((entry, index) => ({
        sequence: index + 1,
        action: entry.action,
        actor: entry.actorId,
        timestamp: entry.timestamp,
        details: entry.details,
        previousEntryHash: entry.previousEntryHash
      }))
    };

    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chain-of-custody_${this.evidence.originalFilename}_${new Date().toISOString().slice(0,10)}.json`;
    a.click();
    window.URL.revokeObjectURL(url);
  }

  formatFileSize(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  formatStatus(status: string): string {
    return status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }

  getScoreColor(score: number): string {
    if (score >= 80) return 'score-high';
    if (score >= 50) return 'score-medium';
    return 'score-low';
  }

  getConfidenceIcon(confidence: string): string {
    switch (confidence) {
      case 'present': return 'check_circle';
      case 'inferred': return 'help';
      case 'absent': return 'cancel';
      default: return 'help_outline';
    }
  }
}
