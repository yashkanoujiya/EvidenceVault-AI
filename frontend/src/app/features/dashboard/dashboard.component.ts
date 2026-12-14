import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { BaseChartDirective } from 'ng2-charts';
import { ChartConfiguration, ChartData } from 'chart.js';
import { Subject, takeUntil } from 'rxjs';
import { ApiService } from '../../core/services/api.service';

export interface EvidenceItem {
  _id: string;
  status: string;
  uploadedAt: string;
  category: string;
  originalFilename: string;
}

export interface DashboardStats {
  totalEvidence: number;
  pendingAnalyses: number;
  verifiedItems: number;
  recentActivity: number;
}

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [
    CommonModule,
    MatCardModule,
    MatIconModule,
    MatProgressSpinnerModule,
    BaseChartDirective
  ],
  templateUrl: './dashboard.component.html',
  styleUrl: './dashboard.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class DashboardComponent implements OnInit, OnDestroy {
  stats: DashboardStats = {
    totalEvidence: 0,
    pendingAnalyses: 0,
    verifiedItems: 0,
    recentActivity: 0
  };

  isLoading = true;
  errorMessage: string | null = null;

  // Doughnut chart - Evidence Status Distribution
  doughnutChartData: ChartData<'doughnut', number[], string> = {
    labels: ['Verified', 'Pending Analysis', 'Analyzing', 'Pending Verification', 'Manual Review', 'Other'],
    datasets: [{
      data: [0, 0, 0, 0, 0, 0],
      backgroundColor: [
        '#80d5cb',
        '#ffb598',
        '#b4c5ff',
        '#9cf2e8',
        '#ffb4ab',
        '#889391'
      ],
      hoverBackgroundColor: [
        '#a3faef',
        '#ffdbce',
        '#cdd7ff',
        '#80d5cb',
        '#ffdad6',
        '#bdc9c6'
      ],
      borderColor: 'rgba(16, 20, 20, 0.8)',
      borderWidth: 2
    }]
  };

  doughnutChartOptions: ChartConfiguration<'doughnut'>['options'] = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        position: 'right',
        labels: {
          padding: 16,
          usePointStyle: true,
          color: '#bdc9c6',
          font: {
            family: "'JetBrains Mono', monospace",
            size: 11
          }
        }
      },
      title: {
        display: false
      }
    }
  };

  // Line chart - Activity Timeline
  lineChartData: ChartData<'line', number[], string> = {
    labels: [],
    datasets: [{
      data: [],
      label: 'Evidence Uploads',
      fill: true,
      borderColor: '#80d5cb',
      backgroundColor: 'rgba(128, 213, 203, 0.08)',
      tension: 0.4,
      pointBackgroundColor: '#80d5cb',
      pointBorderColor: '#101414',
      pointBorderWidth: 2,
      pointRadius: 4,
      pointHoverBackgroundColor: '#a3faef',
      pointHoverBorderColor: '#80d5cb',
      pointHoverRadius: 6,
      borderWidth: 2
    }]
  };

  lineChartOptions: ChartConfiguration<'line'>['options'] = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        display: true,
        position: 'top',
        align: 'end',
        labels: {
          color: '#bdc9c6',
          font: {
            family: "'JetBrains Mono', monospace",
            size: 11
          },
          usePointStyle: true,
          padding: 20
        }
      },
      title: {
        display: false
      }
    },
    scales: {
      x: {
        display: true,
        grid: {
          color: 'rgba(62, 73, 71, 0.3)',
          drawTicks: false
        },
        ticks: {
          color: '#889391',
          font: {
            family: "'JetBrains Mono', monospace",
            size: 10
          },
          padding: 8
        },
        border: {
          color: 'rgba(62, 73, 71, 0.3)'
        }
      },
      y: {
        display: true,
        grid: {
          color: 'rgba(62, 73, 71, 0.2)',
          drawTicks: false
        },
        ticks: {
          color: '#889391',
          font: {
            family: "'JetBrains Mono', monospace",
            size: 10
          },
          padding: 8,
          stepSize: 1
        },
        border: {
          color: 'rgba(62, 73, 71, 0.3)'
        },
        beginAtZero: true
      }
    }
  };

  private destroy$ = new Subject<void>();

  constructor(
    private apiService: ApiService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.loadDashboardData();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadDashboardData(): void {
    this.isLoading = true;
    this.errorMessage = null;

    this.apiService.get<EvidenceItem[]>('/evidence')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (evidence) => {
          this.computeStats(evidence);
          this.buildStatusChart(evidence);
          this.buildActivityTimeline(evidence);
          this.isLoading = false;
          this.cdr.markForCheck();
        },
        error: (err) => {
          this.errorMessage = err.error || 'Failed to load dashboard data';
          this.isLoading = false;
          this.cdr.markForCheck();
        }
      });
  }

  private computeStats(evidence: EvidenceItem[]): void {
    const now = new Date();
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    this.stats = {
      totalEvidence: evidence.length,
      pendingAnalyses: evidence.filter(e =>
        ['pending_analysis', 'analyzing', 'stored'].includes(e.status)
      ).length,
      verifiedItems: evidence.filter(e => e.status === 'verified').length,
      recentActivity: evidence.filter(e =>
        new Date(e.uploadedAt) >= oneDayAgo
      ).length
    };
  }

  private buildStatusChart(evidence: EvidenceItem[]): void {
    const statusCounts: Record<string, number> = {
      verified: 0,
      pending_analysis: 0,
      analyzing: 0,
      pending_verification: 0,
      manual_review: 0,
      other: 0
    };

    evidence.forEach(item => {
      if (item.status in statusCounts) {
        statusCounts[item.status]++;
      } else {
        statusCounts['other']++;
      }
    });

    this.doughnutChartData = {
      ...this.doughnutChartData,
      datasets: [{
        ...this.doughnutChartData.datasets[0],
        data: [
          statusCounts['verified'],
          statusCounts['pending_analysis'],
          statusCounts['analyzing'],
          statusCounts['pending_verification'],
          statusCounts['manual_review'],
          statusCounts['other']
        ]
      }]
    };
  }

  private buildActivityTimeline(evidence: EvidenceItem[]): void {
    const now = new Date();
    const labels: string[] = [];
    const data: number[] = [];

    // Build last 7 days
    for (let i = 6; i >= 0; i--) {
      const date = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
      const dateStr = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      labels.push(dateStr);

      const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

      const count = evidence.filter(e => {
        const uploadDate = new Date(e.uploadedAt);
        return uploadDate >= dayStart && uploadDate < dayEnd;
      }).length;

      data.push(count);
    }

    this.lineChartData = {
      labels,
      datasets: [{
        ...this.lineChartData.datasets[0],
        data
      }]
    };
  }
}
