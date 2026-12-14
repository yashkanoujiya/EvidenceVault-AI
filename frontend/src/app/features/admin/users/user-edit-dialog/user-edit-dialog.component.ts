import { Component, Inject, OnInit, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  ReactiveFormsModule,
  FormBuilder,
  FormGroup,
  Validators,
  AbstractControl,
  ValidationErrors
} from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Clipboard, ClipboardModule } from '@angular/cdk/clipboard';

import {
  UserManagementApiService,
  ManagedUser,
  UserRole,
  CreateUserPayload,
  UpdateUserPayload
} from '../../../../core/services/user-management-api.service';
import { NotificationToastService } from '../../../../shared/components/notification-toast/notification-toast.service';

/** Dialog mode — `create` builds a new user, `edit` patches an existing one. */
export type UserEditDialogMode = 'create' | 'edit';

export interface UserEditDialogData {
  mode: UserEditDialogMode;
  /** Existing record. Required when `mode === 'edit'`, ignored on create. */
  user?: ManagedUser;
}

export interface UserEditDialogResult {
  /** True only when the API call succeeded; consumer reloads on `true`. */
  saved: boolean;
}

/** API error envelope as emitted by the backend through `ApiService`. */
interface ApiError {
  error?: string;
  code?: string;
  details?: { field?: string; [key: string]: unknown };
}

/**
 * Validation bounds — must mirror the backend constants in
 * `userManagement.service.js` so client-side validation matches the
 * authoritative server-side rules (Requirement 4.4).
 */
const EMAIL_MAX_LENGTH = 254;
const NAME_MIN_LENGTH = 1;
const NAME_MAX_LENGTH = 64;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

/**
 * Lightweight email-format heuristic — kept identical to the backend regex
 * so `VALIDATION_ERROR` round-trips never surprise the operator.
 */
const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Material dialog used by `/admin/users` to create new users or patch
 * existing ones. Surfaces the same validation envelope as the backend
 * (`EMAIL_EXISTS`, `LAST_ADMIN_PROTECTED`, `VALIDATION_ERROR`,
 * `USER_NOT_FOUND`) inline at the field level when the server reports a
 * field-bound failure, otherwise as a dialog-level error banner.
 *
 * On creation, the supplied or generated temporary password is shown
 * exactly once with a copy-to-clipboard control before the dialog can be
 * dismissed (Requirement 4.4).
 *
 * Requirements: 4.4, 4.5, 4.14, 4.15, 4.16
 */
@Component({
  selector: 'app-user-edit-dialog',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    ClipboardModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatTooltipModule
  ],
  templateUrl: './user-edit-dialog.component.html',
  styleUrl: './user-edit-dialog.component.scss'
})
export class UserEditDialogComponent implements OnInit {
  form!: FormGroup;
  isSubmitting = false;

  /** Dialog-level error banner — non-field errors land here. */
  errorMessage = signal<string | null>(null);

  /**
   * Holds the temporary password returned by the create endpoint. While
   * non-null the dialog renders the credential-reveal panel and blocks
   * dismiss until the operator acknowledges the message.
   */
  generatedPassword = signal<string | null>(null);

  /** Tracks the most recent copy-to-clipboard outcome for inline feedback. */
  copyState = signal<'idle' | 'copied'>('idle');

  /** True only after the operator confirms they've stored the password. */
  storedAcknowledged = signal(false);

  readonly roles: { value: UserRole; label: string }[] = [
    { value: 'admin', label: 'Administrator' },
    { value: 'investigator', label: 'Investigator' },
    { value: 'reviewer', label: 'Reviewer' }
  ];

  /** Convenience accessor — `true` while in create mode. */
  isCreate = computed(() => this.data.mode === 'create');

  /** Reveals the password panel when set. */
  showPasswordPanel = computed(() => this.generatedPassword() !== null);

  constructor(
    private fb: FormBuilder,
    private dialogRef: MatDialogRef<UserEditDialogComponent, UserEditDialogResult>,
    @Inject(MAT_DIALOG_DATA) public data: UserEditDialogData,
    private userApi: UserManagementApiService,
    private notify: NotificationToastService,
    private clipboard: Clipboard
  ) {
    // Block backdrop / escape dismissal — once the password has been shown
    // the operator must acknowledge before the dialog closes (R4.4).
    this.dialogRef.disableClose = true;
  }

  ngOnInit(): void {
    const user = this.data.user;

    this.form = this.fb.group({
      email: [
        { value: user?.email || '', disabled: !this.isCreate() },
        [
          Validators.required,
          Validators.maxLength(EMAIL_MAX_LENGTH),
          this.emailFormatValidator
        ]
      ],
      firstName: [
        user?.firstName || '',
        [
          Validators.required,
          Validators.minLength(NAME_MIN_LENGTH),
          Validators.maxLength(NAME_MAX_LENGTH),
          this.nonBlankValidator
        ]
      ],
      lastName: [
        user?.lastName || '',
        [
          Validators.required,
          Validators.minLength(NAME_MIN_LENGTH),
          Validators.maxLength(NAME_MAX_LENGTH),
          this.nonBlankValidator
        ]
      ],
      role: [
        user?.role || 'investigator',
        [Validators.required, this.roleValidator]
      ],
      // `temporaryPassword` exists only in create mode. Optional 8–128.
      temporaryPassword: [
        '',
        this.isCreate()
          ? [
              Validators.minLength(PASSWORD_MIN_LENGTH),
              Validators.maxLength(PASSWORD_MAX_LENGTH)
            ]
          : []
      ]
    });
  }

  // ---------------------------------------------------------------------------
  // Validators
  // ---------------------------------------------------------------------------

  /** Email format check — mirrors `EMAIL_FORMAT_REGEX` on the backend. */
  private emailFormatValidator = (
    control: AbstractControl
  ): ValidationErrors | null => {
    const value = (control.value || '').toString().trim();
    if (value.length === 0) {
      return null; // `required` covers empty.
    }
    return EMAIL_FORMAT_REGEX.test(value) ? null : { emailFormat: true };
  };

  /** Reject all-whitespace names — backend trims before applying minLength. */
  private nonBlankValidator = (
    control: AbstractControl
  ): ValidationErrors | null => {
    const raw = (control.value || '').toString();
    if (raw.length === 0) {
      return null;
    }
    return raw.trim().length === 0 ? { blank: true } : null;
  };

  /** Reject any value outside the role enumeration. */
  private roleValidator = (
    control: AbstractControl
  ): ValidationErrors | null => {
    const value = control.value;
    if (value === null || value === undefined || value === '') {
      return null;
    }
    return this.roles.some(r => r.value === value) ? null : { role: true };
  };

  // ---------------------------------------------------------------------------
  // Submission
  // ---------------------------------------------------------------------------

  onSubmit(): void {
    if (this.isSubmitting) {
      return;
    }
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    this.errorMessage.set(null);
    this.isSubmitting = true;

    if (this.isCreate()) {
      this.submitCreate();
    } else {
      this.submitUpdate();
    }
  }

  private submitCreate(): void {
    const raw = this.form.getRawValue();
    const tempPassword = (raw.temporaryPassword || '').trim();

    const payload: CreateUserPayload = {
      email: (raw.email || '').trim().toLowerCase(),
      firstName: (raw.firstName || '').trim(),
      lastName: (raw.lastName || '').trim(),
      role: raw.role
    };
    if (tempPassword.length > 0) {
      payload.temporaryPassword = tempPassword;
    }

    this.userApi.create(payload).subscribe({
      next: response => {
        this.isSubmitting = false;
        // Reveal the temporary password exactly once. The dialog is held
        // open until the operator acknowledges they've stored it.
        this.generatedPassword.set(response.temporaryPassword);
        this.storedAcknowledged.set(false);
        this.copyState.set('idle');
        // Lock the form fields so the underlying values can't be edited
        // while the credential is still on screen.
        this.form.disable({ emitEvent: false });
      },
      error: (err: ApiError) => {
        this.isSubmitting = false;
        this.handleApiError(err);
      }
    });
  }

  private submitUpdate(): void {
    const id = this.data.user?.id;
    if (!id) {
      this.errorMessage.set('Cannot update — user reference is missing.');
      this.isSubmitting = false;
      return;
    }

    const raw = this.form.getRawValue();
    const original = this.data.user!;
    const patch: UpdateUserPayload = {};
    const firstName = (raw.firstName || '').trim();
    const lastName = (raw.lastName || '').trim();

    if (firstName !== original.firstName) {
      patch.firstName = firstName;
    }
    if (lastName !== original.lastName) {
      patch.lastName = lastName;
    }
    if (raw.role !== original.role) {
      patch.role = raw.role;
    }

    if (Object.keys(patch).length === 0) {
      // Nothing changed — close as a no-op without reloading.
      this.isSubmitting = false;
      this.dialogRef.close({ saved: false });
      return;
    }

    this.userApi.update(id, patch).subscribe({
      next: () => {
        this.isSubmitting = false;
        this.notify.success('User updated successfully');
        this.dialogRef.close({ saved: true });
      },
      error: (err: ApiError) => {
        this.isSubmitting = false;
        this.handleApiError(err);
      }
    });
  }

  /**
   * Maps the backend error envelope to either a field-level control error
   * or the dialog-level error banner. The four codes called out by task
   * 23.2 are surfaced explicitly; everything else falls through to a
   * generic banner with the server-supplied message.
   */
  private handleApiError(err: ApiError): void {
    const code = err?.code;
    const fallback = err?.error || 'Request failed';

    switch (code) {
      case 'EMAIL_EXISTS': {
        this.setFieldError('email', { emailExists: true });
        this.errorMessage.set('A user with that email already exists.');
        return;
      }
      case 'LAST_ADMIN_PROTECTED': {
        this.errorMessage.set(
          'Cannot demote or disable the only enabled administrator.'
        );
        return;
      }
      case 'USER_NOT_FOUND': {
        this.errorMessage.set('This user no longer exists.');
        return;
      }
      case 'VALIDATION_ERROR': {
        const field = err?.details?.field;
        const fieldName = typeof field === 'string' ? field : null;
        if (fieldName && this.form.get(fieldName)) {
          this.setFieldError(fieldName, { server: fallback });
          this.errorMessage.set(fallback);
        } else {
          this.errorMessage.set(fallback);
        }
        return;
      }
      default:
        this.errorMessage.set(fallback);
        return;
    }
  }

  private setFieldError(name: string, error: ValidationErrors): void {
    const control = this.form.get(name);
    if (!control) {
      return;
    }
    control.setErrors({ ...(control.errors || {}), ...error });
    control.markAsTouched();
  }

  // ---------------------------------------------------------------------------
  // Password panel
  // ---------------------------------------------------------------------------

  copyTemporaryPassword(): void {
    const password = this.generatedPassword();
    if (!password) {
      return;
    }
    const ok = this.clipboard.copy(password);
    if (ok) {
      this.copyState.set('copied');
      this.notify.success('Temporary password copied to clipboard');
      setTimeout(() => this.copyState.set('idle'), 2500);
    } else {
      this.notify.error('Could not copy to clipboard');
    }
  }

  acknowledgePasswordStored(): void {
    if (!this.storedAcknowledged()) {
      return;
    }
    this.dialogRef.close({ saved: true });
  }

  // ---------------------------------------------------------------------------
  // Cancel / dismiss
  // ---------------------------------------------------------------------------

  onCancel(): void {
    if (this.showPasswordPanel()) {
      // Once the password has been revealed the dialog cannot be cancelled —
      // the user list will reload because the underlying user record was
      // already created. Force the operator to acknowledge instead.
      return;
    }
    this.dialogRef.close({ saved: false });
  }

  // ---------------------------------------------------------------------------
  // Field error helpers (consumed by template)
  // ---------------------------------------------------------------------------

  hasFieldError(name: string, error: string): boolean {
    const control = this.form.get(name);
    if (!control) {
      return false;
    }
    return !!(control.errors && control.errors[error] && (control.touched || control.dirty));
  }

  isFieldInvalid(name: string): boolean {
    const control = this.form.get(name);
    if (!control) {
      return false;
    }
    return !!(control.invalid && (control.touched || control.dirty));
  }

  fieldServerMessage(name: string): string | null {
    const control = this.form.get(name);
    if (!control || !control.errors) {
      return null;
    }
    const server = control.errors['server'];
    return typeof server === 'string' ? server : null;
  }

  // ---------------------------------------------------------------------------
  // Header copy
  // ---------------------------------------------------------------------------

  get dialogTitle(): string {
    return this.isCreate() ? 'Create User' : 'Edit User';
  }

  get dialogIcon(): string {
    return this.isCreate() ? 'person_add' : 'manage_accounts';
  }

  get submitLabel(): string {
    return this.isCreate() ? 'Create User' : 'Save Changes';
  }
}
