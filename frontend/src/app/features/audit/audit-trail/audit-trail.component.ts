import { Component, OnInit, signal, ViewChild, AfterViewInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup } from '@angular/forms';
import { MatTableModule, MatTableDataSource } from '@angular/material/table';
import { MatPaginatorModule, MatPaginator, PageEvent } from '@angular/material/paginator';
import { MatSortModule, MatSort, Sort } from '@angular/material/sort';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatNativeDateModule } from '@angular/material/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatChipsModule } from '@angular/material/chips';
import { MatCardModule } from '@angular/material/card';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { AuditService } from '../services/audit.service';
import {
  AuditLogEntry,
  AuditActionType,
  AuditResourceType,
  AuditLogFilter
} from '../models/audit-log.model';

@Component({
  selector: 'app-audit-trail',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatTableModule,
    MatPaginatorModule,
    MatSortModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatDatepickerModule,
    MatNativeDateModule,
    MatButtonModule,
    MatIconModule,
    MatChipsModule,
    MatCardModule,
    MatProgressSpinnerModule,
    MatTooltipModule
  ],
  templateUrl: './audit-trail.component.html',
  styleUrl: './audit-trail.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AuditTrailComponent implements OnInit, AfterViewInit {
  @ViewChild(MatPaginator) paginator!: MatPaginator;
  @ViewChild(MatSort) sort!: MatSort;

  displayedColumns: string[] = ['timestamp', 'actionType', 'userName', 'resourceType', 'resourceId', 'outcome'];
  dataSource = new MatTableDataSource<AuditLogEntry>([]);

  filterForm: FormGroup;
  isLoading = signal(false);
  errorMessage = signal<string | null>(null);
  totalRecords = signal(0);
  pageSize = signal(25);
  currentPage = signal(0);

  readonly actionTypes: AuditActionType[] = [
    'upload', 'encrypt', 'hash', 'store', 'analyze', 'register',
    'verify', 'access', 'download', 'delete', 'login', 'logout',
    'login_failed', 'account_locked', 'create', 'update'
  ];

  readonly resourceTypes: AuditResourceType[] = [
    'evidence', 'investigation', 'user', 'report', 'system'
  ];

  constructor(
    private auditService: AuditService,
    private fb: FormBuilder
  ) {
    this.filterForm = this.fb.group({
      actionType: [''],
      userId: [''],
      resourceType: [''],
      resourceId: [''],
      startDate: [null],
      endDate: [null]
    });
  }

  ngOnInit(): void {
    this.loadAuditLogs();
  }

  ngAfterViewInit(): void {
    this.dataSource.sort = this.sort;
  }

  loadAuditLogs(): void {
    this.isLoading.set(true);
    this.errorMessage.set(null);

    const filter = this.buildFilter();

    this.auditService.getAuditLogs(filter).subscribe({
      next: (response) => {
        this.dataSource.data = response.data;
        this.totalRecords.set(response.total);
        this.isLoading.set(false);
      },
      error: (error) => {
        this.isLoading.set(false);
        this.errorMessage.set(error.error || 'Failed to load audit logs.');
      }
    });
  }

  onPageChange(event: PageEvent): void {
    this.currentPage.set(event.pageIndex);
    this.pageSize.set(event.pageSize);
    this.loadAuditLogs();
  }

  applyFilters(): void {
    this.currentPage.set(0);
    if (this.paginator) {
      this.paginator.firstPage();
    }
    this.loadAuditLogs();
  }

  resetFilters(): void {
    this.filterForm.reset();
    this.currentPage.set(0);
    if (this.paginator) {
      this.paginator.firstPage();
    }
    this.loadAuditLogs();
  }

  getOutcomeClass(outcome: string): string {
    return outcome === 'success' ? 'outcome-success' : 'outcome-failure';
  }

  formatTimestamp(timestamp: string): string {
    return new Date(timestamp).toLocaleString();
  }

  formatActionType(actionType: string): string {
    return actionType.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }

  trackAuditEntry(_index: number, entry: AuditLogEntry): string {
    return entry._id;
  }

  private buildFilter(): AuditLogFilter {
    const formValue = this.filterForm.value;
    const filter: AuditLogFilter = {
      page: this.currentPage(),
      pageSize: this.pageSize()
    };

    if (formValue.actionType) filter.actionType = formValue.actionType;
    if (formValue.userId) filter.userId = formValue.userId;
    if (formValue.resourceType) filter.resourceType = formValue.resourceType;
    if (formValue.resourceId) filter.resourceId = formValue.resourceId;
    if (formValue.startDate) filter.startDate = new Date(formValue.startDate).toISOString();
    if (formValue.endDate) filter.endDate = new Date(formValue.endDate).toISOString();

    return filter;
  }
}
