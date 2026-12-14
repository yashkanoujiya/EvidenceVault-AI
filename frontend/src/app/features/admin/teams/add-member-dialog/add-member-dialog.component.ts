import { Component, Inject, OnInit, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { debounceTime, distinctUntilChanged, switchMap, of, catchError } from 'rxjs';

import {
  UserManagementApiService,
  ManagedUser,
  UserRole
} from '../../../../core/services/user-management-api.service';
import { AdminTeamsService } from '../services/admin-teams.service';
import { NotificationToastService } from '../../../../shared/components/notification-toast/notification-toast.service';

export interface AddMemberDialogData {
  investigationId: string;
  investigationTitle: string;
  /** IDs of users already on the team — excluded from candidate results. */
  existingMemberIds: string[];
}

export interface AddMemberDialogResult {
  added: boolean;
}

interface ApiError {
  error?: string;
  code?: string;
}

/**
 * Dialog used by `/admin/teams` to add a user to an investigation team.
 * Searches the user-management API for active candidates and submits the
 * selected user via the existing `POST /api/investigations/:id/team`
 * endpoint with `action: 'add'`.
 *
 * Requirements: 4.11
 */
@Component({
  selector: 'app-add-member-dialog',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule
  ],
  templateUrl: './add-member-dialog.component.html',
  styleUrl: './add-member-dialog.component.scss'
})
export class AddMemberDialogComponent implements OnInit {
  form!: FormGroup;
  isSubmitting = false;
  isSearching = signal(false);
  candidates = signal<ManagedUser[]>([]);
  errorMessage = signal<string | null>(null);

  /** The role labels accepted by the existing investigation team endpoint. */
  readonly roles: { value: string; label: string }[] = [
    { value: 'investigator', label: 'Investigator' },
    { value: 'reviewer', label: 'Reviewer' },
    { value: 'admin', label: 'Administrator' }
  ];

  /** The currently selected candidate. Required to enable submit. */
  selectedUserId = signal<string | null>(null);

  hasCandidates = computed(() => this.candidates().length > 0);

  constructor(
    private fb: FormBuilder,
    private dialogRef: MatDialogRef<AddMemberDialogComponent, AddMemberDialogResult>,
    @Inject(MAT_DIALOG_DATA) public data: AddMemberDialogData,
    private userApi: UserManagementApiService,
    private teamsService: AdminTeamsService,
    private notify: NotificationToastService
  ) {}

  ngOnInit(): void {
    this.form = this.fb.group({
      query: [''],
      role: ['investigator', [Validators.required]]
    });

    // Live search against /api/users with the supplied substring. Excludes
    // users already on this investigation's team.
    this.form.get('query')!.valueChanges
      .pipe(
        debounceTime(250),
        distinctUntilChanged(),
        switchMap((q: string) => {
          const trimmed = (q || '').trim();
          if (trimmed.length === 0) {
            this.isSearching.set(false);
            return of({ users: [], total: 0, limit: 0, skip: 0 });
          }
          this.isSearching.set(true);
          return this.userApi.list({ q: trimmed, isDisabled: false, limit: 25 }).pipe(
            catchError((err: ApiError) => {
              this.errorMessage.set(err?.error || 'Failed to search users');
              return of({ users: [], total: 0, limit: 0, skip: 0 });
            })
          );
        })
      )
      .subscribe(response => {
        this.isSearching.set(false);
        const existing = new Set(this.data.existingMemberIds);
        this.candidates.set(
          (response.users || []).filter(u => !existing.has(u.id))
        );
        // Reset selection if the previously selected user no longer appears.
        const currentSelection = this.selectedUserId();
        if (currentSelection && !this.candidates().some(u => u.id === currentSelection)) {
          this.selectedUserId.set(null);
        }
      });
  }

  selectCandidate(user: ManagedUser): void {
    this.selectedUserId.set(user.id);
    this.errorMessage.set(null);
  }

  isSelected(user: ManagedUser): boolean {
    return this.selectedUserId() === user.id;
  }

  getFullName(user: ManagedUser): string {
    return `${user.firstName} ${user.lastName}`.trim();
  }

  getRoleLabel(role: UserRole): string {
    const match = this.roles.find(r => r.value === role);
    return match ? match.label : role;
  }

  onSubmit(): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    const userId = this.selectedUserId();
    if (!userId) {
      this.errorMessage.set('Select a user from the search results to continue.');
      return;
    }

    this.isSubmitting = true;
    this.errorMessage.set(null);

    const role = (this.form.value.role as string) || 'investigator';

    this.teamsService.addMember(this.data.investigationId, userId, role).subscribe({
      next: () => {
        this.notify.success('Team member added successfully');
        this.dialogRef.close({ added: true });
      },
      error: (err: ApiError) => {
        this.isSubmitting = false;
        const code = err?.code;
        if (code === 'CONFLICT') {
          this.errorMessage.set('This user is already a member of the investigation.');
        } else if (code === 'NOT_FOUND') {
          this.errorMessage.set(err?.error || 'Investigation or user no longer exists.');
        } else if (code === 'FORBIDDEN') {
          this.errorMessage.set('You are not authorized to modify this team.');
        } else if (code === 'VALIDATION_ERROR') {
          this.errorMessage.set(err?.error || 'Invalid request.');
        } else {
          this.errorMessage.set(err?.error || 'Failed to add team member');
        }
      }
    });
  }

  onCancel(): void {
    this.dialogRef.close({ added: false });
  }

  trackUser(_index: number, user: ManagedUser): string {
    return user.id;
  }
}
