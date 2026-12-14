import { Component, OnInit, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatChipsModule } from '@angular/material/chips';
import { MatDividerModule } from '@angular/material/divider';
import { MatTableModule } from '@angular/material/table';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { ReportService } from '../services/report.service';
import { CourtReadyReport } from '../models/report.model';
import { ForensicSummaryComponent } from '../../analysis/forensic-summary/forensic-summary.component';

/**
 * Court-ready report viewer component.
 * Displays all report sections: authenticity score, chain-of-custody,
 * integrity proof, and AI analysis results.
 * Generates a downloadable PDF locally.
 *
 * Requirements: 2.5, 3.7
 */
@Component({
  selector: 'app-report-viewer',
  standalone: true,
  imports: [
    CommonModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatChipsModule,
    MatDividerModule,
    MatTableModule,
    MatTooltipModule,
    MatProgressBarModule,
    ForensicSummaryComponent
  ],
  templateUrl: './report-viewer.component.html',
  styleUrl: './report-viewer.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ReportViewerComponent implements OnInit {
  report = signal<CourtReadyReport | null>(null);
  isLoading = signal(true);
  errorMessage = signal<string | null>(null);
  evidenceId = signal<string>('');

  custodyColumns = ['action', 'actorId', 'timestamp', 'details'];

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private reportService: ReportService
  ) {}

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('evidenceId');
    if (!id) {
      this.errorMessage.set('No evidence ID provided.');
      this.isLoading.set(false);
      return;
    }
    this.evidenceId.set(id);
    this.loadReport(id);
  }

  loadReport(evidenceId: string): void {
    this.isLoading.set(true);
    this.errorMessage.set(null);

    this.reportService.getReport(evidenceId).subscribe({
      next: (report) => {
        this.report.set(report);
        this.isLoading.set(false);
      },
      error: (err) => {
        this.errorMessage.set(err.error || 'Failed to load report.');
        this.isLoading.set(false);
      }
    });
  }

  async exportPdf(): Promise<void> {
    const report = this.report();
    if (!report) return;
    try {
      const { createReportPdf } = await import('./report-pdf');
      createReportPdf(report).save('EvidenceVault_' + report.reportMetadata.evidenceId + '.pdf');
    } catch {
      this.errorMessage.set('Could not create the PDF. Reload the report and try again.');
    }
  }

  getScoreColor(score: number | null | undefined): string {
    if (score === null || score === undefined) return 'warn';
    if (score >= 75) return 'primary';
    if (score >= 50) return 'accent';
    return 'warn';
  }

  getScoreLabel(score: number | null | undefined): string {
    if (score === null || score === undefined) return 'N/A';
    if (score >= 75) return 'High Confidence';
    if (score >= 50) return 'Moderate Confidence';
    return 'Low Confidence';
  }

  getVerificationIcon(status: string): string {
    switch (status) {
      case 'verified': return 'verified';
      case 'confirmed': return 'verified';
      case 'tampered': return 'warning';
      case 'not_registered': return 'help_outline';
      default: return 'info';
    }
  }

  getVerificationColor(status: string): string {
    switch (status) {
      case 'verified': return 'verified-status';
      case 'confirmed': return 'verified-status';
      case 'tampered': return 'tampered-status';
      default: return 'pending-status';
    }
  }

  formatFileSize(bytes: number): string {
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
  }

  formatDate(dateStr: string): string {
    if (!dateStr) return 'N/A';
    return new Date(dateStr).toLocaleString();
  }

  goBack(): void {
    this.router.navigate(['/evidence', this.evidenceId()]);
  }
}
