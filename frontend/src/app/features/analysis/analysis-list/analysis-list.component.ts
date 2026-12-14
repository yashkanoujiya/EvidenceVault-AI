import { Component, OnInit, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { MatTableModule } from '@angular/material/table';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { EvidenceService } from '../../evidence/services/evidence.service';
import { Evidence, EvidenceStatus } from '../../evidence/models/evidence.models';

@Component({
  selector: 'app-analysis-list',
  standalone: true,
  imports: [
    CommonModule,
    MatTableModule,
    MatButtonModule,
    MatIconModule,
    MatChipsModule,
    MatProgressSpinnerModule,
    MatTooltipModule
  ],
  templateUrl: './analysis-list.component.html',
  styleUrl: './analysis-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AnalysisListComponent implements OnInit {
  displayedColumns: string[] = ['originalFilename', 'category', 'status', 'analysisStatus', 'actions'];
  evidenceItems: Evidence[] = [];
  isLoading = true;

  constructor(
    private evidenceService: EvidenceService,
    private router: Router,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.loadEvidence();
  }

  loadEvidence(): void {
    this.isLoading = true;
    this.evidenceService.getEvidenceList().subscribe({
      next: (evidence) => {
        this.evidenceItems = evidence;
        this.isLoading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.isLoading = false;
        this.cdr.markForCheck();
      }
    });
  }

  viewAnalysis(evidence: Evidence): void {
    this.router.navigate(['/analysis', evidence._id]);
  }

  getAnalysisStatusLabel(status: EvidenceStatus): string {
    if (status === 'analyzed' || status === 'verified') {
      return 'Analyzed';
    }
    if (status === 'analyzing') {
      return 'Analyzing...';
    }
    return 'Pending';
  }

  getAnalysisStatusClass(status: EvidenceStatus): string {
    if (status === 'analyzed' || status === 'verified') {
      return 'analysis-analyzed';
    }
    if (status === 'analyzing') {
      return 'analysis-analyzing';
    }
    return 'analysis-pending';
  }

  getStatusColor(status: EvidenceStatus): string {
    switch (status) {
      case 'verified':
        return 'status-verified';
      case 'analyzed':
      case 'stored':
        return 'status-success';
      case 'analyzing':
      case 'encrypting':
      case 'registering':
        return 'status-processing';
      case 'pending_verification':
      case 'pending_analysis':
      case 'manual_review':
        return 'status-warning';
      case 'rejected':
      case 'registration_failed':
        return 'status-error';
      default:
        return 'status-default';
    }
  }

  formatStatus(status: string): string {
    return status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }
}
