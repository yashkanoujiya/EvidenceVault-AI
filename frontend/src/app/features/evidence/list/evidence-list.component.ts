import { Component, OnInit, ViewChild, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { MatTableModule, MatTableDataSource } from '@angular/material/table';
import { MatPaginator, MatPaginatorModule } from '@angular/material/paginator';
import { MatSort, MatSortModule } from '@angular/material/sort';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { EvidenceService } from '../services/evidence.service';
import { Evidence, EvidenceStatus, EvidenceCategory } from '../models/evidence.models';

@Component({
  selector: 'app-evidence-list',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatTableModule,
    MatPaginatorModule,
    MatSortModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    MatChipsModule,
    MatProgressSpinnerModule,
    MatTooltipModule
  ],
  templateUrl: './evidence-list.component.html',
  styleUrl: './evidence-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class EvidenceListComponent implements OnInit {
  displayedColumns: string[] = ['originalFilename', 'category', 'fileSize', 'status', 'uploadedAt', 'actions'];
  dataSource = new MatTableDataSource<Evidence>([]);
  isLoading = true;
  filterText = '';
  statusFilter: EvidenceStatus | '' = '';
  categoryFilter: EvidenceCategory | '' = '';

  @ViewChild(MatPaginator) paginator!: MatPaginator;
  @ViewChild(MatSort) sort!: MatSort;

  readonly statusOptions: EvidenceStatus[] = [
    'uploaded', 'encrypting', 'encrypted', 'hashed', 'stored',
    'analyzing', 'analyzed', 'registering', 'verified',
    'pending_verification', 'pending_analysis', 'manual_review',
    'rejected', 'registration_failed'
  ];

  readonly categoryOptions: EvidenceCategory[] = [
    'document', 'screenshot', 'image', 'video', 'audio', 'email', 'chat_log'
  ];

  constructor(
    private evidenceService: EvidenceService,
    private router: Router,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.loadEvidence();
  }

  ngAfterViewInit(): void {
    this.dataSource.paginator = this.paginator;
    this.dataSource.sort = this.sort;
    this.dataSource.filterPredicate = this.createFilterPredicate();
  }

  loadEvidence(): void {
    this.isLoading = true;
    this.evidenceService.getEvidenceList().subscribe({
      next: (evidence) => {
        this.dataSource.data = evidence;
        this.isLoading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.isLoading = false;
        this.cdr.markForCheck();
      }
    });
  }

  applyFilter(): void {
    const filterValue = JSON.stringify({
      text: this.filterText.trim().toLowerCase(),
      status: this.statusFilter,
      category: this.categoryFilter
    });
    this.dataSource.filter = filterValue;
  }

  clearFilters(): void {
    this.filterText = '';
    this.statusFilter = '';
    this.categoryFilter = '';
    this.dataSource.filter = '';
  }

  viewEvidence(evidence: Evidence): void {
    this.router.navigate(['/evidence', evidence._id]);
  }

  navigateToUpload(): void {
    this.router.navigate(['/evidence', 'upload']);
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

  getStatusIcon(status: EvidenceStatus): string {
    switch (status) {
      case 'verified':
        return 'verified';
      case 'analyzed':
        return 'analytics';
      case 'analyzing':
      case 'encrypting':
      case 'registering':
        return 'hourglass_empty';
      case 'pending_verification':
      case 'pending_analysis':
        return 'pending';
      case 'manual_review':
        return 'rate_review';
      case 'rejected':
      case 'registration_failed':
        return 'error';
      default:
        return 'description';
    }
  }

  formatFileSize(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  formatStatus(status: string): string {
    return status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }

  private createFilterPredicate(): (data: Evidence, filter: string) => boolean {
    return (data: Evidence, filter: string): boolean => {
      if (!filter) return true;
      const filterObj = JSON.parse(filter);

      const textMatch = !filterObj.text ||
        data.originalFilename.toLowerCase().includes(filterObj.text) ||
        data.category.toLowerCase().includes(filterObj.text) ||
        data.status.toLowerCase().includes(filterObj.text);

      const statusMatch = !filterObj.status || data.status === filterObj.status;
      const categoryMatch = !filterObj.category || data.category === filterObj.category;

      return textMatch && statusMatch && categoryMatch;
    };
  }

  trackEvidence(_index: number, evidence: Evidence): string {
    return evidence._id;
  }
}
