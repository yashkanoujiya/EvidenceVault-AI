import { Component, OnInit, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatChipsModule } from '@angular/material/chips';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatButtonModule } from '@angular/material/button';
import { MatDividerModule } from '@angular/material/divider';

import { AnalysisService } from '../services/analysis.service';
import {
  AnalysisResult,
  Anomaly,
  AnomalyType,
  ConfidenceLevel,
  EvidenceClassification
} from '../models/analysis.models';
import { ForensicSummaryComponent } from '../forensic-summary/forensic-summary.component';

@Component({
  selector: 'app-analysis-results',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    MatCardModule,
    MatProgressBarModule,
    MatChipsModule,
    MatIconModule,
    MatListModule,
    MatTooltipModule,
    MatProgressSpinnerModule,
    MatButtonModule,
    MatDividerModule,
    ForensicSummaryComponent
  ],
  templateUrl: './analysis-results.component.html',
  styleUrl: './analysis-results.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AnalysisResultsComponent implements OnInit {
  analysis: AnalysisResult | null = null;
  loading = true;
  error: string | null = null;
  evidenceId: string = '';

  constructor(
    private route: ActivatedRoute,
    private analysisService: AnalysisService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.evidenceId = this.route.snapshot.paramMap.get('evidenceId') ?? '';
    if (this.evidenceId) {
      this.loadAnalysis();
    } else {
      this.error = 'No evidence ID provided.';
      this.loading = false;
    }
  }

  private loadAnalysis(): void {
    this.loading = true;
    this.error = null;
    this.analysisService.getAnalysis(this.evidenceId).subscribe({
      next: (result) => {
        this.analysis = result;
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        const message = typeof err?.error === 'string'
          ? err.error
          : err?.error?.error || 'Failed to load analysis results.';
        this.error = message;
        this.loading = false;
        this.cdr.markForCheck();
      }
    });
  }

  /** Returns a color class based on the authenticity score range. */
  getScoreColor(score: number): string {
    if (score >= 80) return 'score-high';
    if (score >= 50) return 'score-medium';
    return 'score-low';
  }

  /** Returns a human-readable label for the score range. */
  getScoreLabel(score: number): string {
    if (score >= 80) return 'Higher score';
    if (score >= 50) return 'Mid-range score';
    return 'Lower score';
  }

  /** Returns an icon name for the confidence level. */
  getConfidenceIcon(confidence: ConfidenceLevel): string {
    switch (confidence) {
      case 'present': return 'verified';
      case 'inferred': return 'help_outline';
      case 'absent': return 'cancel';
    }
  }

  /** Returns a tooltip for the confidence level. */
  getConfidenceTooltip(confidence: ConfidenceLevel): string {
    switch (confidence) {
      case 'present': return 'Data directly extracted from file';
      case 'inferred': return 'Data inferred from available information';
      case 'absent': return 'Data not available';
    }
  }

  /** Returns a human-readable label for anomaly types. */
  getAnomalyTypeLabel(type: AnomalyType): string {
    switch (type) {
      case 'pixel_inconsistency': return 'Pixel Inconsistency';
      case 'compression_artifact': return 'Compression Artifact';
      case 'editing_tool_signature': return 'Editing Tool Signature';
    }
  }

  /** Returns an icon for anomaly types. */
  getAnomalyIcon(type: AnomalyType): string {
    switch (type) {
      case 'pixel_inconsistency': return 'grid_on';
      case 'compression_artifact': return 'compress';
      case 'editing_tool_signature': return 'edit';
    }
  }

  /** Returns a human-readable label for classifications. */
  getClassificationLabel(classification: EvidenceClassification): string {
    switch (classification) {
      case 'document': return 'Document';
      case 'screenshot': return 'Screenshot';
      case 'image': return 'Image';
      case 'video': return 'Video';
      case 'audio': return 'Audio';
      case 'email': return 'Email';
      case 'chat_log': return 'Chat Log';
    }
  }

  /** Returns an icon for classifications. */
  getClassificationIcon(classification: EvidenceClassification): string {
    switch (classification) {
      case 'document': return 'description';
      case 'screenshot': return 'screenshot_monitor';
      case 'image': return 'image';
      case 'video': return 'videocam';
      case 'audio': return 'audiotrack';
      case 'email': return 'email';
      case 'chat_log': return 'chat';
    }
  }

  /** Formats the region coordinates for display. */
  formatRegion(anomaly: Anomaly): string {
    const r = anomaly.region;
    return `(${r.x}, ${r.y}) ${r.w}×${r.h}px`;
  }

  /** Formats processing time in a human-readable way. */
  formatProcessingTime(ms: number | null): string {
    if (ms === null) return 'N/A';
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
  }

  trackByIndex(index: number): number {
    return index;
  }
}
