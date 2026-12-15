import { Component, OnInit, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTableModule } from '@angular/material/table';
import { EvidenceService } from '../../evidence/services/evidence.service';
import { Evidence } from '../../evidence/models/evidence.models';

@Component({
  selector: 'app-reports-list',
  standalone: true,
  imports: [
    CommonModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatTableModule
  ],
  template: `
    <div class="reports-container">
      <div class="reports-header">
        <h1 class="page-title">
          <span class="material-symbols-outlined title-icon">description</span>
          Evidence Review Reports
        </h1>
        <p class="page-subtitle">Select an evidence item to generate its forensic report</p>
      </div>

      @if (isLoading) {
        <div class="loading-state">
          <mat-spinner diameter="40"></mat-spinner>
          <p>Loading evidence items...</p>
        </div>
      } @else if (evidenceList.length === 0) {
        <div class="empty-state">
          <span class="material-symbols-outlined empty-icon">inventory_2</span>
          <p>No evidence items available for reporting.</p>
          <p class="empty-hint">Upload evidence first, then return here to generate reports.</p>
        </div>
      } @else {
        <div class="evidence-cards">
          @for (ev of evidenceList; track ev._id) {
            <div class="evidence-report-card" (click)="viewReport(ev)">
              <div class="card-left">
                <span class="material-symbols-outlined file-icon">
                  {{ getFileIcon(ev.category) }}
                </span>
              </div>
              <div class="card-center">
                <span class="card-filename">{{ ev.originalFilename }}</span>
                <span class="card-meta">
                  {{ ev.category | titlecase }} · {{ formatFileSize(ev.fileSize) }} · {{ ev.status | titlecase }}
                </span>
                <span class="card-hash">SHA-256: {{ ev.sha256Hash | slice:0:24 }}...</span>
              </div>
              <div class="card-right">
                <button class="view-report-btn">
                  <span class="material-symbols-outlined">article</span>
                  <span>View Report</span>
                </button>
              </div>
            </div>
          }
        </div>
      }
    </div>
  `,
  styles: [`
    .reports-container {
      padding: 24px;
      max-width: 900px;
      margin: 0 auto;
    }
    .reports-header {
      margin-bottom: 24px;
    }
    .page-title {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 22px;
      font-weight: 600;
      color: #e2e8f0;
      margin: 0 0 6px;
    }
    .title-icon { font-size: 28px; color: #0f766e; }
    .page-subtitle {
      color: #94a3b8;
      font-size: 14px;
      margin: 0;
    }
    .loading-state, .empty-state {
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 60px 20px;
      color: #94a3b8;
    }
    .empty-icon { font-size: 48px; margin-bottom: 12px; color: #475569; }
    .empty-hint { font-size: 13px; margin-top: 4px; }
    .evidence-cards {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .evidence-report-card {
      display: flex;
      align-items: center;
      gap: 16px;
      padding: 16px 20px;
      background: rgba(15, 23, 42, 0.6);
      border: 1px solid rgba(51, 65, 85, 0.5);
      border-radius: 10px;
      cursor: pointer;
      transition: border-color 0.2s, background 0.2s;
    }
    .evidence-report-card:hover {
      border-color: #0f766e;
      background: rgba(15, 118, 110, 0.08);
    }
    .card-left {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 44px;
      height: 44px;
      background: rgba(15, 118, 110, 0.15);
      border-radius: 8px;
    }
    .file-icon { color: #0f766e; font-size: 24px; }
    .card-center {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .card-filename {
      font-weight: 500;
      color: #e2e8f0;
      font-size: 15px;
    }
    .card-meta {
      font-size: 13px;
      color: #94a3b8;
    }
    .card-hash {
      font-size: 11px;
      font-family: 'JetBrains Mono', monospace;
      color: #64748b;
    }
    .card-right { display: flex; }
    .view-report-btn {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 14px;
      background: rgba(15, 118, 110, 0.2);
      border: 1px solid #0f766e;
      border-radius: 6px;
      color: #5eead4;
      font-size: 13px;
      cursor: pointer;
      transition: background 0.2s;
    }
    .view-report-btn:hover {
      background: rgba(15, 118, 110, 0.4);
    }
    .view-report-btn .material-symbols-outlined {
      font-size: 18px;
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ReportsListComponent implements OnInit {
  evidenceList: Evidence[] = [];
  isLoading = true;

  constructor(
    private evidenceService: EvidenceService,
    private router: Router,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.evidenceService.getEvidenceList().subscribe({
      next: (list) => {
        this.evidenceList = list;
        this.isLoading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.isLoading = false;
        this.cdr.markForCheck();
      }
    });
  }

  viewReport(ev: Evidence): void {
    this.router.navigate(['/reports', ev._id]);
  }

  getFileIcon(category: string): string {
    switch (category) {
      case 'image': case 'screenshot': return 'image';
      case 'video': return 'videocam';
      case 'audio': return 'audiotrack';
      case 'email': return 'email';
      case 'chat_log': return 'chat';
      default: return 'description';
    }
  }

  formatFileSize(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }
}
