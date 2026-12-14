import { Component, OnInit, OnDestroy, ViewChild, AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatTableModule, MatTableDataSource } from '@angular/material/table';
import { MatPaginatorModule, MatPaginator, PageEvent } from '@angular/material/paginator';
import { MatSortModule, MatSort } from '@angular/material/sort';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatInputModule } from '@angular/material/input';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { Subject, debounceTime, distinctUntilChanged, takeUntil } from 'rxjs';

import {
  UserManagementApiService,
  ManagedUser,
  UserListFilters,
  UserRole
} from '../../../../core/services/user-management-api.service';
import {
  UserEditDialogComponent,
  UserEditDialogData,
  UserEditDialogResult
} from '../user-edit-dialog/user-edit-dialog.component';
import { NotificationToastService } from '../../../../shared/components/notification-toast/notification-toast.service';

interface ApiError {
  error?: string;
  code?: string;
}

type RoleFilter = UserRole | 'all';
type TriStateFilter = 'all' | 'true' | 'false';

/**
 * `/admin/users` list view — paginated table of every user account with
 * filters for role, disabled state, MFA-enabled state, and a substring
 * search. Per-row actions invoke the `manage_users` endpoints exposed by
 * `UserManagementApiService`:
 *
 *   - Edit (placeholder — wired by task 23.2)
 *   - Disable / Enable    → PATCH /api/users/:id { isDisabled }
 *   - Reset MFA           → POST  /api/users/:id/mfa/reset
 *   - Force Password Reset→ POST  /api/users/:id/force-password-reset
 *   - Terminate Sessions  → POST  /api/users/:id/sessions/terminate
 *
 * Requirements: 4.3, 4.5, 4.9, 4.13, 5.5
 */
@Component({
  selector: 'app-admin-users',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatTableModule,
    MatPaginatorModule,
    MatSortModule,
    MatDialogModule,
    MatFormFieldModule,
    MatSelectModule,
    MatInputModule,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    MatProgressSpinnerModule,
    MatTooltipModule
  ],
  templateUrl: './admin-users.component.html',
  styleUrl: './admin-users.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AdminUsersComponent implements OnInit, AfterViewInit, OnDestroy {
  displayedColumns: string[] = [
    'name',
    'email',
    'role',
    'status',
    'mfa',
    'lastLogin',
    'actions'
  ];

  dataSource = new MatTableDataSource<ManagedUser>([]);
  isLoading = false;

  // Filter state — pushed to the server on change.
  searchQuery = '';
  roleFilter: RoleFilter = 'all';
  isDisabledFilter: TriStateFilter = 'all';
  mfaEnabledFilter: TriStateFilter = 'all';

  // Pagination state — driven server-side.
  totalCount = 0;
  pageSize = 25;
  pageIndex = 0;
  readonly pageSizeOptions = [10, 25, 50, 100];

  /** Per-user flag: prevents double-clicks while a row action is in flight. */
  pendingActions = new Set<string>();

  private searchInput$ = new Subject<string>();
  private destroy$ = new Subject<void>();

  @ViewChild(MatPaginator) paginator!: MatPaginator;
  @ViewChild(MatSort) sort!: MatSort;

  readonly roleOptions: { value: RoleFilter; label: string }[] = [
    { value: 'all', label: 'All Roles' },
    { value: 'admin', label: 'Administrator' },
    { value: 'investigator', label: 'Investigator' },
    { value: 'reviewer', label: 'Reviewer' }
  ];

  readonly disabledOptions: { value: TriStateFilter; label: string }[] = [
    { value: 'all', label: 'All Statuses' },
    { value: 'false', label: 'Active' },
    { value: 'true', label: 'Disabled' }
  ];

  readonly mfaOptions: { value: TriStateFilter; label: string }[] = [
    { value: 'all', label: 'All MFA' },
    { value: 'true', label: 'MFA Enabled' },
    { value: 'false', label: 'MFA Off' }
  ];

  constructor(
    private userApi: UserManagementApiService,
    private notify: NotificationToastService,
    private dialog: MatDialog,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.searchInput$
      .pipe(debounceTime(300), distinctUntilChanged(), takeUntil(this.destroy$))
      .subscribe(value => {
        this.searchQuery = value;
        this.pageIndex = 0;
        this.loadUsers();
      });

    this.loadUsers();
  }

  ngAfterViewInit(): void {
    // Server-side pagination — local sort is purely visual on the current page.
    this.dataSource.sort = this.sort;
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ---------------------------------------------------------------------------
  // Data loading
  // ---------------------------------------------------------------------------

  loadUsers(): void {
    this.isLoading = true;

    const filters: UserListFilters = {
      limit: this.pageSize,
      skip: this.pageIndex * this.pageSize
    };
    if (this.roleFilter !== 'all') {
      filters.role = this.roleFilter;
    }
    if (this.isDisabledFilter !== 'all') {
      filters.isDisabled = this.isDisabledFilter === 'true';
    }
    if (this.mfaEnabledFilter !== 'all') {
      filters.mfaEnabled = this.mfaEnabledFilter === 'true';
    }
    const trimmed = (this.searchQuery || '').trim();
    if (trimmed.length > 0) {
      filters.q = trimmed;
    }

    this.userApi.list(filters).subscribe({
      next: response => {
        this.dataSource.data = response.users || [];
        this.totalCount = response.total ?? 0;
        // Reconcile server-reported pageSize/skip in case caller adjusted.
        if (typeof response.limit === 'number' && response.limit > 0) {
          this.pageSize = response.limit;
        }
        if (typeof response.skip === 'number' && response.skip >= 0 && this.pageSize > 0) {
          this.pageIndex = Math.floor(response.skip / this.pageSize);
        }
        this.isLoading = false;
        // OnPush requires an explicit nudge — without `markForCheck()` the
        // spinner stays pinned and the table never repopulates.
        this.cdr.markForCheck();
      },
      error: (err: ApiError) => {
        this.isLoading = false;
        this.cdr.markForCheck();
        this.notify.error(err?.error || 'Failed to load users');
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Filter handlers
  // ---------------------------------------------------------------------------

  onSearchInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.searchInput$.next(value);
  }

  onRoleFilterChange(value: RoleFilter): void {
    this.roleFilter = value;
    this.pageIndex = 0;
    this.loadUsers();
  }

  onDisabledFilterChange(value: TriStateFilter): void {
    this.isDisabledFilter = value;
    this.pageIndex = 0;
    this.loadUsers();
  }

  onMfaFilterChange(value: TriStateFilter): void {
    this.mfaEnabledFilter = value;
    this.pageIndex = 0;
    this.loadUsers();
  }

  resetFilters(): void {
    this.searchQuery = '';
    this.roleFilter = 'all';
    this.isDisabledFilter = 'all';
    this.mfaEnabledFilter = 'all';
    this.pageIndex = 0;
    this.loadUsers();
  }

  hasActiveFilters(): boolean {
    return (
      this.searchQuery.trim().length > 0 ||
      this.roleFilter !== 'all' ||
      this.isDisabledFilter !== 'all' ||
      this.mfaEnabledFilter !== 'all'
    );
  }

  // ---------------------------------------------------------------------------
  // Pagination
  // ---------------------------------------------------------------------------

  onPageChange(event: PageEvent): void {
    this.pageIndex = event.pageIndex;
    this.pageSize = event.pageSize;
    this.loadUsers();
  }

  // ---------------------------------------------------------------------------
  // Row actions
  // ---------------------------------------------------------------------------

  /**
   * Opens the create/edit dialog in create mode. On a successful creation
   * the dialog closes with `saved: true` and the list reloads from page 0
   * so the new record is visible without further filtering.
   */
  createUser(): void {
    const dialogRef = this.dialog.open<
      UserEditDialogComponent,
      UserEditDialogData,
      UserEditDialogResult
    >(UserEditDialogComponent, {
      width: '520px',
      data: { mode: 'create' }
    });

    dialogRef.afterClosed().subscribe(result => {
      if (result?.saved) {
        this.pageIndex = 0;
        this.loadUsers();
      }
    });
  }

  /**
   * Opens the create/edit dialog in edit mode for the supplied user. On a
   * successful save the list reloads in place so any role/name changes are
   * reflected without losing the operator's current page or filter state.
   */
  editUser(user: ManagedUser, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    const dialogRef = this.dialog.open<
      UserEditDialogComponent,
      UserEditDialogData,
      UserEditDialogResult
    >(UserEditDialogComponent, {
      width: '520px',
      data: { mode: 'edit', user }
    });

    dialogRef.afterClosed().subscribe(result => {
      if (result?.saved) {
        this.loadUsers();
      }
    });
  }

  toggleDisabled(user: ManagedUser, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (this.pendingActions.has(user.id)) {
      return;
    }

    const willDisable = !user.isDisabled;
    const verb = willDisable ? 'disable' : 're-enable';
    const fullName = this.getFullName(user);

    if (!window.confirm(`${verb[0].toUpperCase()}${verb.slice(1)} ${fullName}?`)) {
      return;
    }

    this.pendingActions.add(user.id);
    const request$ = willDisable
      ? this.userApi.disable(user.id)
      : this.userApi.enable(user.id);

    request$.subscribe({
      next: response => {
        this.pendingActions.delete(user.id);
        // Patch the row in place to reflect the new state.
        this.replaceRow(user.id, response.user);
        this.notify.success(
          `${fullName} ${willDisable ? 'disabled' : 're-enabled'} successfully`
        );
      },
      error: (err: ApiError) => {
        this.pendingActions.delete(user.id);
        const code = err?.code;
        let message = err?.error || `Failed to ${verb} user`;
        if (code === 'LAST_ADMIN_PROTECTED') {
          message = 'Cannot disable the only enabled administrator.';
        } else if (code === 'USER_NOT_FOUND') {
          message = 'User no longer exists. Refreshing the list.';
          this.loadUsers();
        } else if (code === 'VALIDATION_ERROR') {
          message = err?.error || 'Invalid request.';
        }
        this.notify.error(message);
      }
    });
  }

  resetMfa(user: ManagedUser, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (this.pendingActions.has(user.id)) {
      return;
    }
    const fullName = this.getFullName(user);
    const confirmed = window.confirm(
      `Reset MFA for ${fullName}? This will clear their authenticator and ` +
      `revoke every active session.`
    );
    if (!confirmed) {
      return;
    }

    this.pendingActions.add(user.id);
    this.userApi.resetMfa(user.id).subscribe({
      next: () => {
        this.pendingActions.delete(user.id);
        // Patch the row optimistically — the server cleared mfaEnabled.
        this.replaceRow(user.id, { ...user, mfaEnabled: false });
        this.notify.success(`MFA reset for ${fullName}. All sessions revoked.`);
      },
      error: (err: ApiError) => {
        this.pendingActions.delete(user.id);
        const code = err?.code;
        let message = err?.error || 'Failed to reset MFA';
        if (code === 'USER_NOT_FOUND') {
          message = 'User no longer exists. Refreshing the list.';
          this.loadUsers();
        }
        this.notify.error(message);
      }
    });
  }

  forcePasswordReset(user: ManagedUser, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (this.pendingActions.has(user.id)) {
      return;
    }
    const fullName = this.getFullName(user);
    const confirmed = window.confirm(
      `Force password reset for ${fullName}? They will receive a recovery ` +
      `email and every active session will be revoked.`
    );
    if (!confirmed) {
      return;
    }

    this.pendingActions.add(user.id);
    this.userApi.forcePasswordReset(user.id).subscribe({
      next: () => {
        this.pendingActions.delete(user.id);
        this.replaceRow(user.id, { ...user, mustChangePassword: true });
        this.notify.success(`Password reset email dispatched to ${fullName}. Sessions revoked.`);
      },
      error: (err: ApiError) => {
        this.pendingActions.delete(user.id);
        const code = err?.code;
        let message = err?.error || 'Failed to force password reset';
        if (code === 'USER_NOT_FOUND') {
          message = 'User no longer exists. Refreshing the list.';
          this.loadUsers();
        }
        this.notify.error(message);
      }
    });
  }

  terminateSessions(user: ManagedUser, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (this.pendingActions.has(user.id)) {
      return;
    }
    const fullName = this.getFullName(user);
    const confirmed = window.confirm(
      `Terminate every active session for ${fullName}? They will need to ` +
      `sign in again on next request.`
    );
    if (!confirmed) {
      return;
    }

    this.pendingActions.add(user.id);
    this.userApi.terminateSessions(user.id).subscribe({
      next: response => {
        this.pendingActions.delete(user.id);
        const revoked = response?.revoked ?? 0;
        this.notify.success(
          `Terminated ${revoked} session${revoked === 1 ? '' : 's'} for ${fullName}.`
        );
      },
      error: (err: ApiError) => {
        this.pendingActions.delete(user.id);
        const code = err?.code;
        let message = err?.error || 'Failed to terminate sessions';
        if (code === 'USER_NOT_FOUND') {
          message = 'User no longer exists. Refreshing the list.';
          this.loadUsers();
        }
        this.notify.error(message);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  getFullName(user: ManagedUser): string {
    return `${user.firstName} ${user.lastName}`.trim() || user.email;
  }

  getInitials(user: ManagedUser): string {
    const f = (user.firstName || '').charAt(0).toUpperCase();
    const l = (user.lastName || '').charAt(0).toUpperCase();
    const fallback = (user.email || '?').charAt(0).toUpperCase();
    return `${f}${l}` || fallback;
  }

  getRoleLabel(role: UserRole): string {
    switch (role) {
      case 'admin':
        return 'Administrator';
      case 'investigator':
        return 'Investigator';
      case 'reviewer':
        return 'Reviewer';
      default:
        return role;
    }
  }

  formatDate(value: string | null | undefined): string {
    if (!value) {
      return '—';
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return '—';
    }
    return date.toLocaleString();
  }

  trackUser(_index: number, user: ManagedUser): string {
    return user.id;
  }

  isPending(user: ManagedUser): boolean {
    return this.pendingActions.has(user.id);
  }

  private replaceRow(id: string, replacement: ManagedUser): void {
    const next = this.dataSource.data.map(row =>
      row.id === id ? { ...row, ...replacement } : row
    );
    this.dataSource.data = next;
  }
}
