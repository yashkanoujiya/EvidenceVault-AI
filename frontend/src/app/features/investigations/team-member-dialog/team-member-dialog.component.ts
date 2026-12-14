import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';

import { InvestigationService } from '../services/investigation.service';
import { NotificationToastService } from '../../../shared/components/notification-toast/notification-toast.service';

export interface TeamMemberDialogData {
  investigationId: string;
}

@Component({
  selector: 'app-team-member-dialog',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatButtonModule,
    MatProgressSpinnerModule
  ],
  templateUrl: './team-member-dialog.component.html',
  styleUrl: './team-member-dialog.component.scss'
})
export class TeamMemberDialogComponent implements OnInit {
  form!: FormGroup;
  isSubmitting = false;
  roles = ['investigator', 'reviewer'];

  constructor(
    private fb: FormBuilder,
    private dialogRef: MatDialogRef<TeamMemberDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: TeamMemberDialogData,
    private investigationService: InvestigationService,
    private notify: NotificationToastService
  ) {}

  ngOnInit(): void {
    this.form = this.fb.group({
      userId: ['', [Validators.required]],
      role: ['investigator', [Validators.required]]
    });
  }

  get userId() {
    return this.form.get('userId');
  }

  onSubmit(): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    this.isSubmitting = true;

    this.investigationService.addTeamMember(this.data.investigationId, this.form.value).subscribe({
      next: () => {
        this.notify.success('Team member added successfully');
        this.dialogRef.close(true);
      },
      error: (err) => {
        this.notify.error(err.error || 'Failed to add team member');
        this.isSubmitting = false;
      }
    });
  }

  onCancel(): void {
    this.dialogRef.close(false);
  }

  trackByValue(_: number, item: string): string {
    return item;
  }
}
