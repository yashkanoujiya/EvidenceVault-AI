import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import { ProfileService, UserProfile, ProfilePatch } from '../services/profile.service';
import { NotificationToastService } from '../../../shared/components/notification-toast/notification-toast.service';

/**
 * Maximum bytes a user-uploaded avatar can occupy on the wire (the backend
 * applies the same cap on the data URL string length). Mirrors the
 * `AVATAR_MAX_BYTES` constant in `auth.controller.js`.
 */
const AVATAR_MAX_BYTES = 1 * 1024 * 1024; // 1 MB

/**
 * Allowed MIME types for avatar uploads. The backend validates against the
 * same data-URL prefix; keeping the lists in sync prevents friendly
 * client-side filtering from being bypassed by a malformed paste.
 */
const ALLOWED_AVATAR_MIME = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];

/**
 * `/profile` — Operative Profile self-service page.
 *
 * Pulls the current user via `GET /api/auth/me` on init, lets the user
 * edit firstName, lastName, phone, dateOfBirth, bio, and avatar, then
 * applies the partial update via `PATCH /api/auth/me`. Email and role
 * are intentionally read-only here — both go through admin paths.
 *
 * The visual language matches the Stitch profile design: cinematic
 * glassmorphism, forensic-teal accents, JetBrains Mono labels, no new
 * design tokens.
 */
@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './profile.component.html',
  styleUrl: './profile.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ProfileComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly profileService = inject(ProfileService);
  private readonly notify = inject(NotificationToastService);

  /** The full profile object as last fetched from the backend. */
  readonly profile = signal<UserProfile | null>(null);

  /** Initial loading flag; flipped false once `getMe()` settles. */
  readonly isLoading = signal<boolean>(true);

  /** True while a save request is in flight. Disables the save button. */
  readonly isSaving = signal<boolean>(false);

  /** Optimistic preview of the avatar before save. Falls back to profile. */
  readonly avatarPreview = signal<string | null>(null);

  /** Bytes of the pending avatar (preview only, before save). */
  readonly avatarPreviewBytes = signal<number | null>(null);

  /** Last successful save timestamp for the inline status pill. */
  readonly lastSavedAt = signal<Date | null>(null);

  /** Banner for non-validation errors (network, 5xx). */
  readonly errorBanner = signal<string | null>(null);

  readonly form: FormGroup = this.fb.group({
    firstName: ['', [Validators.required, Validators.maxLength(80)]],
    lastName: ['', [Validators.required, Validators.maxLength(80)]],
    phone: ['', [Validators.maxLength(40)]],
    dateOfBirth: [''],
    bio: ['', [Validators.maxLength(500)]]
  });

  /** Live char counter for the bio textarea. */
  readonly bioLength = signal<number>(0);

  /**
   * Pretty initials (e.g. `JK`) used as the avatar fallback. Pulls from
   * the form so the displayed initials track the user's edits in real time.
   */
  readonly initials = computed<string>(() => {
    const p = this.profile();
    const first = (this.form.get('firstName')?.value || p?.firstName || '').trim();
    const last = (this.form.get('lastName')?.value || p?.lastName || '').trim();
    const f = first.charAt(0).toUpperCase();
    const l = last.charAt(0).toUpperCase();
    return `${f}${l}` || '·';
  });

  /** Short truncated operative ID for the identity card. */
  readonly operativeId = computed<string>(() => {
    const id = this.profile()?._id || '';
    if (id.length <= 12) return `EV_${id.toUpperCase()}`;
    return `EV_${id.slice(0, 6).toUpperCase()}_${id.slice(-4).toUpperCase()}`;
  });

  ngOnInit(): void {
    this.loadProfile();

    // Wire the bio counter without manually subscribing to the form.
    this.form.get('bio')?.valueChanges.subscribe(val => {
      this.bioLength.set((val || '').length);
    });
  }

  /** Fetch the profile from the backend and seed the form. */
  loadProfile(): void {
    this.isLoading.set(true);
    this.errorBanner.set(null);

    this.profileService
      .getMe()
      .pipe(finalize(() => this.isLoading.set(false)))
      .subscribe({
        next: profile => {
          this.profile.set(profile);
          this.seedForm(profile);
        },
        error: (err: { error?: string }) => {
          this.errorBanner.set(err?.error || 'Failed to load profile.');
        }
      });
  }

  /**
   * Replace the form values with the supplied profile. Used on initial
   * load and after a successful save (so the form mirrors the canonical
   * server-side state).
   */
  private seedForm(profile: UserProfile): void {
    this.form.reset({
      firstName: profile.firstName || '',
      lastName: profile.lastName || '',
      phone: profile.phone || '',
      dateOfBirth: profile.dateOfBirth ? profile.dateOfBirth.substring(0, 10) : '',
      bio: profile.bio || ''
    });
    this.bioLength.set((profile.bio || '').length);
    this.avatarPreview.set(null);
    this.avatarPreviewBytes.set(null);
  }

  /** True when there are pending changes worth saving. */
  hasChanges(): boolean {
    return this.form.dirty || this.avatarPreview() !== null;
  }

  // --------------------------------------------------------------------
  // Avatar upload / removal
  // --------------------------------------------------------------------

  /**
   * Triggered by the hidden `<input type="file">`. Reads the chosen file
   * as a base64 data URL, enforces the MIME and size caps, and stores the
   * result in `avatarPreview` so the user sees the change before saving.
   */
  onAvatarSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files && input.files[0];
    if (!file) return;

    if (!ALLOWED_AVATAR_MIME.includes(file.type.toLowerCase())) {
      this.notify.error('Avatar must be PNG, JPEG, GIF, or WebP.');
      input.value = '';
      return;
    }
    if (file.size > AVATAR_MAX_BYTES) {
      this.notify.error('Avatar exceeds the 1 MB size limit.');
      input.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => {
      this.notify.error('Failed to read the selected image.');
      input.value = '';
    };
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : null;
      if (!result) {
        this.notify.error('Failed to read the selected image.');
        return;
      }
      this.avatarPreview.set(result);
      this.avatarPreviewBytes.set(file.size);
      // Mark the form as dirty so the save button enables even when no
      // text fields changed.
      this.form.markAsDirty();
    };
    reader.readAsDataURL(file);
    // Reset the input so the same file can be re-picked after a discard.
    input.value = '';
  }

  /** Remove the user's avatar. Requires saving to take effect. */
  onRemoveAvatar(): void {
    // A null preview means "no in-flight change"; a sentinel string of
    // zero length means "explicitly remove on save". We use the empty
    // string to distinguish from "no change".
    this.avatarPreview.set('');
    this.avatarPreviewBytes.set(0);
    this.form.markAsDirty();
  }

  /** Discard all pending edits and revert to the canonical profile. */
  onDiscard(): void {
    const p = this.profile();
    if (!p) return;
    this.seedForm(p);
    this.errorBanner.set(null);
  }

  // --------------------------------------------------------------------
  // Save
  // --------------------------------------------------------------------

  /**
   * Compose the patch from the form's dirty state plus the avatar preview
   * (when set), then PATCH /api/auth/me. On success the form is re-seeded
   * from the server response and a "PROFILE_UPDATED" pill flashes.
   */
  onSave(): void {
    if (!this.hasChanges() || this.isSaving()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    const original = this.profile();
    if (!original) return;

    const patch: ProfilePatch = {};
    const v = this.form.value;

    if ((v.firstName || '') !== (original.firstName || '')) {
      patch.firstName = v.firstName.trim();
    }
    if ((v.lastName || '') !== (original.lastName || '')) {
      patch.lastName = v.lastName.trim();
    }
    if ((v.phone || '') !== (original.phone || '')) {
      patch.phone = v.phone ? v.phone.trim() : null;
    }
    if ((v.dateOfBirth || '') !== ((original.dateOfBirth || '').substring(0, 10))) {
      patch.dateOfBirth = v.dateOfBirth || null;
    }
    if ((v.bio || '') !== (original.bio || '')) {
      patch.bio = v.bio ? v.bio.trim() : null;
    }

    const preview = this.avatarPreview();
    if (preview !== null) {
      patch.avatarDataUrl = preview === '' ? null : preview;
    }

    if (Object.keys(patch).length === 0) {
      // Sanity: no actual diff. Nothing to send.
      return;
    }

    this.isSaving.set(true);
    this.errorBanner.set(null);

    this.profileService
      .updateMe(patch)
      .pipe(finalize(() => this.isSaving.set(false)))
      .subscribe({
        next: updated => {
          this.profile.set(updated);
          this.seedForm(updated);
          this.lastSavedAt.set(new Date());
          this.notify.success('Profile updated successfully');
          // The user chip in the layout reads claims from the JWT, which
          // still has the old name until the next refresh. We deliberately
          // do not force a refresh here — the layout will update naturally
          // on the next access-token rotation.
        },
        error: (err: { error?: string; code?: string; details?: { field?: string } }) => {
          if (err?.code === 'VALIDATION_ERROR' && err.details?.field) {
            const ctrl = this.form.get(err.details.field);
            if (ctrl) {
              ctrl.setErrors({ ...(ctrl.errors || {}), backendValidation: true });
              ctrl.markAsTouched();
            }
            this.errorBanner.set(err.error || 'Validation failed.');
          } else {
            this.errorBanner.set(err?.error || 'Failed to update profile. Please retry.');
          }
        }
      });
  }

  // --------------------------------------------------------------------
  // Display helpers used by the template
  // --------------------------------------------------------------------

  /** The image source for the avatar circle. Empty string when none. */
  getAvatarSrc(): string {
    const preview = this.avatarPreview();
    if (preview === null) {
      // No pending change — fall back to whatever the server has.
      return this.profile()?.avatarDataUrl || '';
    }
    // Preview === '' means "user clicked Remove Photo" — render initials.
    return preview;
  }

  /** Title-cased role label (e.g. `Admin`, `Investigator`). */
  getRoleLabel(): string {
    const role = this.profile()?.role || '';
    return role ? role.charAt(0).toUpperCase() + role.slice(1) : '—';
  }

  /** Relative "X minutes/hours/days ago" string for last-login. */
  getLastLoginRelative(): string {
    const last = this.profile()?.lastLogin;
    if (!last) return 'NEVER';
    const date = new Date(last);
    const diffMs = Date.now() - date.getTime();
    if (Number.isNaN(diffMs) || diffMs < 0) return '—';
    const minute = 60_000;
    const hour = 60 * minute;
    const day = 24 * hour;
    if (diffMs < minute) return 'JUST NOW';
    if (diffMs < hour) return `${Math.floor(diffMs / minute)} MIN AGO`;
    if (diffMs < day) return `${Math.floor(diffMs / hour)} HR AGO`;
    if (diffMs < 30 * day) return `${Math.floor(diffMs / day)} D AGO`;
    return date.toISOString().substring(0, 10);
  }

  /** ISO date for the account-created field. */
  getAccountCreated(): string {
    const created = this.profile()?.createdAt;
    if (!created) return '—';
    return new Date(created).toISOString().substring(0, 10);
  }

  /** Format the saved-at pill timestamp as `HH:MM:SS UTC`. */
  formatSavedAt(): string {
    const t = this.lastSavedAt();
    if (!t) return '';
    const hh = String(t.getUTCHours()).padStart(2, '0');
    const mm = String(t.getUTCMinutes()).padStart(2, '0');
    const ss = String(t.getUTCSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss} UTC`;
  }

  /** Humanised KB size for the pending avatar pill. */
  formatPreviewBytes(): string {
    const bytes = this.avatarPreviewBytes();
    if (bytes === null) return '';
    if (bytes === 0) return 'PHOTO REMOVED';
    const kb = bytes / 1024;
    if (kb < 1024) return `READY · ${Math.round(kb)} KB`;
    return `READY · ${(kb / 1024).toFixed(1)} MB`;
  }
}
