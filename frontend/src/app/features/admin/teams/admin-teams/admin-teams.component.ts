import { Component, OnInit, ViewChild, AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatTableModule, MatTableDataSource } from '@angular/material/table';
import { MatPaginatorModule, MatPaginator } from '@angular/material/paginator';
import { MatSortModule, MatSort } from '@angular/material/sort';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';

import {
  AdminTeamsService,
  Investigation,
  InvestigationUser
} from '../services/admin-teams.service';
import {
  AddMemberDialogComponent,
  AddMemberDialogData,
  AddMemberDialogResult
} from '../add-member-dialog/add-member-dialog.component';
import { NotificationToastService } from '../../../../shared/components/notification-toast/notification-toast.service';

interface ApiError {
  error?: string;
  code?: string;
}

/**
 * `/admin/teams` list view — lists every investigation (admins see all)
 * with its current team members rendered as chips. Each row exposes
 * "add member" and per-chip "remove" actions, both backed by the existing
 * `POST /api/investigations/:id/team` endpoint.
 *
 * Requirements: 4.11, 4.13, 5.5
 */
@Component({
  selector: 'app-admin-teams',
  standalone: true,
  imports: [
    CommonModule,
    MatTableModule,
    MatPaginatorModule,
    MatSortModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatIconModule,
    MatChipsModule,
    MatProgressSpinnerModule,
    MatTooltipModule
  ],
  templateUrl: './admin-teams.component.html',
  styleUrl: './admin-teams.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AdminTeamsComponent implements OnInit, AfterViewInit {
  displayedColumns: string[] = ['title', 'status', 'createdBy', 'teamMembers', 'actions'];
  dataSource = new MatTableDataSource<Investigation>([]);
  isLoading = false;
  searchQuery = '';

  /** Per-investigation flag for an in-flight membership change. */
  pendingChanges = new Set<string>();

  @ViewChild(MatPaginator) paginator!: MatPaginator;
  @ViewChild(MatSort) sort!: MatSort;

  constructor(
    private adminTeamsService: AdminTeamsService,
    private dialog: MatDialog,
    private notify: NotificationToastService,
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
    this.adminTeamsService.listInvestigations().subscribe({
      next: (investigations) => {
        // The component is OnPush, so every assignment that the template
        // depends on (`isLoading`, `dataSource.data`) must be followed by
        // an explicit `markForCheck()` — otherwise the spinner stays
        // pinned and the table never repopulates.
        this.dataSource.data = investigations || [];
        this.isLoading = false;
        this.cdr.markForCheck();
      },
      error: (err: ApiError) => {
        this.isLoading = false;
        this.cdr.markForCheck();
        this.notify.error(err?.error || 'Failed to load investigations');
      }
    });
  }

  applyFilter(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.searchQuery = value.trim().toLowerCase();
    this.dataSource.filter = this.searchQuery;
  }

  /**
   * Returns true when the supplied user is the creator of the supplied
   * investigation. Creators cannot be removed from their own team — the
   * backend returns HTTP 409 in that case (see Requirement 4.11).
   */
  isCreator(investigation: Investigation, member: InvestigationUser): boolean {
    return investigation.createdBy?._id === member._id;
  }

  openAddMemberDialog(investigation: Investigation): void {
    const data: AddMemberDialogData = {
      investigationId: investigation._id,
      investigationTitle: investigation.title,
      existingMemberIds: investigation.teamMembers.map(m => m._id)
    };

    const dialogRef = this.dialog.open<
      AddMemberDialogComponent,
      AddMemberDialogData,
      AddMemberDialogResult
    >(AddMemberDialogComponent, {
      width: '480px',
      data
    });

    dialogRef.afterClosed().subscribe(result => {
      if (result?.added) {
        this.loadInvestigations();
      }
    });
  }

  removeMember(investigation: Investigation, member: InvestigationUser, event: Event): void {
    event.stopPropagation();

    if (this.isCreator(investigation, member)) {
      this.notify.error('The investigation creator cannot be removed from the team.');
      return;
    }

    if (this.pendingChanges.has(investigation._id)) {
      return;
    }

    const fullName = this.getFullName(member);
    const confirmed = window.confirm(
      `Remove ${fullName} from "${investigation.title}"?`
    );
    if (!confirmed) {
      return;
    }

    this.pendingChanges.add(investigation._id);

    this.adminTeamsService.removeMember(investigation._id, member._id).subscribe({
      next: () => {
        this.pendingChanges.delete(investigation._id);
        this.notify.success(`${fullName} removed from team`);
        this.loadInvestigations();
      },
      error: (err: ApiError) => {
        this.pendingChanges.delete(investigation._id);
        this.notify.error(err?.error || 'Failed to remove team member');
      }
    });
  }

  getFullName(user: { firstName: string; lastName: string }): string {
    return `${user.firstName} ${user.lastName}`.trim();
  }

  getInitials(user: { firstName: string; lastName: string }): string {
    const f = (user.firstName || '').charAt(0).toUpperCase();
    const l = (user.lastName || '').charAt(0).toUpperCase();
    return `${f}${l}` || '·';
  }

  trackInvestigation(_index: number, investigation: Investigation): string {
    return investigation._id;
  }

  trackMember(_index: number, member: InvestigationUser): string {
    return member._id;
  }

  private createFilterPredicate(): (data: Investigation, filter: string) => boolean {
    return (data: Investigation, filter: string): boolean => {
      const search = filter.toLowerCase();
      const titleMatch = data.title?.toLowerCase().includes(search);
      const statusMatch = data.status?.toLowerCase().includes(search);
      const memberMatch = (data.teamMembers || []).some(m =>
        `${m.firstName} ${m.lastName} ${m.email}`.toLowerCase().includes(search)
      );
      return Boolean(titleMatch || statusMatch || memberMatch);
    };
  }
}
