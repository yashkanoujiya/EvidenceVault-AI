import { Component, Inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';

import { Investigation } from '../models/investigation.model';
import { InvestigationService } from '../services/investigation.service';
import { NotificationToastService } from '../../../shared/components/notification-toast/notification-toast.service';

export interface InvestigationFormDialogData {
  mode: 'create' | 'edit';
  investigation?: Investigation;
}

@Component({
  selector: 'app-investigation-form-dialog',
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
  templateUrl: './investigation-form-dialog.component.html',
  styleUrl: './investigation-form-dialog.component.scss'
})
export class InvestigationFormDialogComponent implements OnInit {
  form!: FormGroup;
  isSubmitting = false;
  mode: 'create' | 'edit';
  statuses = ['open', 'in-progress', 'closed', 'archived'];

  constructor(
    private fb: FormBuilder,
    private dialogRef: MatDialogRef<InvestigationFormDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: InvestigationFormDialogData,
    private investigationService: InvestigationService,
    private notify: NotificationToastService
  ) {
    this.mode = data.mode;
  }

  ngOnInit(): void {
    this.form = this.fb.group({
      title: [this.data.investigation?.title || '', [Validators.required, Validators.minLength(3)]],
      description: [this.data.investigation?.description || ''],
      status: [this.data.investigation?.status || 'open']
    });

    if (this.mode === 'create') {
      this.form.removeControl('status');
    }
  }

  get title() {
    return this.form.get('title');
  }

  onSubmit(): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    this.isSubmitting = true;

    if (this.mode === 'create') {
      this.investigationService.createInvestigation(this.form.value).subscribe({
        next: () => {
          this.notify.success('Investigation created successfully');
          this.dialogRef.close(true);
        },
        error: (err) => {
          this.notify.error(err.error || 'Failed to create investigation');
          this.isSubmitting = false;
        }
      });
    } else {
      this.investigationService.updateInvestigation(this.data.investigation!._id, this.form.value).subscribe({
        next: () => {
          this.notify.success('Investigation updated successfully');
          this.dialogRef.close(true);
        },
        error: (err) => {
          this.notify.error(err.error || 'Failed to update investigation');
          this.isSubmitting = false;
        }
      });
    }
  }

  onCancel(): void {
    this.dialogRef.close(false);
  }

  trackByValue(_: number, item: string): string {
    return item;
  }
}
