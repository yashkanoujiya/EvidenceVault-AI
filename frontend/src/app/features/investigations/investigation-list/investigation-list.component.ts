import { Component, OnInit, ViewChild, AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { MatTableModule, MatTableDataSource } from '@angular/material/table';
import { MatPaginatorModule, MatPaginator } from '@angular/material/paginator';
import { MatSortModule, MatSort } from '@angular/material/sort';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';

import { Investigation } from '../models/investigation.model';
import { InvestigationService } from '../services/investigation.service';
import { InvestigationFormDialogComponent } from '../investigation-form-dialog/investigation-form-dialog.component';
import { NotificationToastService } from '../../../shared/components/notification-toast/notification-toast.service';

@Component({
  selector: 'app-investigation-list',
  standalone: true,
  imports: [
    CommonModule,
    MatTableModule,
    MatPaginatorModule,
    MatSortModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatButtonModule,
    MatIconModule,
    MatChipsModule,
    MatProgressSpinnerModule,
    MatTooltipModule
  ],
  templateUrl: './investigation-list.component.html',
  styleUrl: './investigation-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class InvestigationListComponent implements OnInit, AfterViewInit {
  displayedColumns: string[] = ['title', 'status', 'createdBy', 'teamMembers', 'createdAt', 'actions'];
  dataSource = new MatTableDataSource<Investigation>([]);
  isLoading = false;
  statusFilter = '';
  searchQuery = '';

  @ViewChild(MatPaginator) paginator!: MatPaginator;
  @ViewChild(MatSort) sort!: MatSort;

  constructor(
    private investigationService: InvestigationService,
    private dialog: MatDialog,
    private notify: NotificationToastService,
    private router: Router,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.loadInvestigations();
  }

  ngAfterViewInit(): void {
    this.dataSource.paginator = this.paginator;
    this.dataSource.sort = this.sort;
    this.dataSource.filterPredicate = this.createFilterPredicate();
  }

  loadInvestigations(): void {
    this.isLoading = true;
    const params: Record<string, string> = {};
    if (this.statusFilter) params['status'] = this.statusFilter;
    if (this.searchQuery) params['search'] = this.searchQuery;

    this.investigationService.getInvestigations(params).subscribe({
      next: (investigations) => {
        this.dataSource.data = investigations;
        this.isLoading = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        const message = typeof err?.error === 'string'
          ? err.error
          : err?.error?.error || 'Failed to load investigations';
        this.notify.error(message);
        this.isLoading = false;
        this.cdr.markForCheck();
      }
    });
  }

  applyFilter(event: Event): void {
    const filterValue = (event.target as HTMLInputElement).value;
    this.searchQuery = filterValue.trim().toLowerCase();
    this.dataSource.filter = this.searchQuery;
  }

  onStatusFilterChange(status: string): void {
    this.statusFilter = status;
    this.loadInvestigations();
  }

  openCreateDialog(): void {
    const dialogRef = this.dialog.open(InvestigationFormDialogComponent, {
      width: '600px',
      data: { mode: 'create' }
    });

    dialogRef.afterClosed().subscribe(result => {
      if (result) {
        this.loadInvestigations();
      }
    });
  }

  viewInvestigation(investigation: Investigation): void {
    this.router.navigate(['/investigations', investigation._id]);
  }

  editInvestigation(investigation: Investigation, event: Event): void {
    event.stopPropagation();
    const dialogRef = this.dialog.open(InvestigationFormDialogComponent, {
      width: '600px',
      data: { mode: 'edit', investigation }
    });

    dialogRef.afterClosed().subscribe(result => {
      if (result) {
        this.loadInvestigations();
      }
    });
  }

  getStatusColor(status: string): string {
    switch (status) {
      case 'open': return 'primary';
      case 'in-progress': return 'accent';
      case 'closed': return 'warn';
      case 'archived': return '';
      default: return '';
    }
  }

  getFullName(user: { firstName: string; lastName: string }): string {
    return `${user.firstName} ${user.lastName}`;
  }

  private createFilterPredicate(): (data: Investigation, filter: string) => boolean {
    return (data: Investigation, filter: string): boolean => {
      const searchStr = filter.toLowerCase();
      return data.title.toLowerCase().includes(searchStr) ||
        data.description.toLowerCase().includes(searchStr) ||
        data.status.toLowerCase().includes(searchStr);
    };
  }

  trackInvestigation(_index: number, investigation: Investigation): string {
    return investigation._id;
  }
}
