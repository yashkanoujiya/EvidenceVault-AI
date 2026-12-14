import { ChangeDetectorRef, Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { EvidenceService, UploadProgress } from '../services/evidence.service';
import {
  ACCEPTED_FILE_TYPES,
  MAX_FILE_SIZE_BYTES,
  MAX_FILE_SIZE_MB
} from '../models/evidence.models';
import { NotificationToastService } from '../../../shared/components/notification-toast/notification-toast.service';
import { ApiService } from '../../../core/services/api.service';

interface InvestigationOption {
  _id: string;
  title: string;
  status: string;
}

@Component({
  selector: 'app-evidence-upload',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatProgressBarModule,
    MatInputModule,
    MatSelectModule
  ],
  templateUrl: './evidence-upload.component.html',
  styleUrl: './evidence-upload.component.scss'
})
export class EvidenceUploadComponent implements OnInit {
  selectedFile: File | null = null;
  investigationId = '';
  uploadProgress: UploadProgress = { state: 'pending', progress: 0 };
  isDragOver = false;
  validationError: string | null = null;

  investigations: InvestigationOption[] = [];
  isLoadingInvestigations = false;

  readonly MAX_FILE_SIZE_MB = MAX_FILE_SIZE_MB;

  constructor(
    private cdr: ChangeDetectorRef,
    private evidenceService: EvidenceService,
    private notify: NotificationToastService,
    private router: Router,
    private api: ApiService
  ) {}

  ngOnInit(): void {
    this.loadInvestigations();
  }

  loadInvestigations(): void {
    this.isLoadingInvestigations = true;
    this.api.get<{ investigations: InvestigationOption[]; total: number }>('/investigations')
      .subscribe({
        next: (res) => { this.cdr.markForCheck();
          this.investigations = res.investigations || [];
          this.isLoadingInvestigations = false;
        },
        error: () => { this.cdr.markForCheck();
          this.investigations = [];
          this.isLoadingInvestigations = false;
        }
      });
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragOver = true;
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragOver = false;
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragOver = false;

    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      this.handleFileSelection(files[0]);
    }
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      this.handleFileSelection(input.files[0]);
    }
  }

  handleFileSelection(file: File): void {
    this.validationError = null;
    this.selectedFile = null;

    if (file.size > MAX_FILE_SIZE_BYTES) {
      this.validationError = `File size exceeds the maximum allowed size of ${MAX_FILE_SIZE_MB} MB.`;
      return;
    }

    if (!this.isAcceptedFileType(file)) {
      this.validationError = 'File type is not supported. Accepted types: images, PDF, video, audio, text, and email files.';
      return;
    }

    this.selectedFile = file;
  }

  removeFile(): void {
    this.selectedFile = null;
    this.validationError = null;
    this.uploadProgress = { state: 'pending', progress: 0 };
  }

  upload(): void {
    if (!this.selectedFile || !this.investigationId) {
      return;
    }

    this.uploadProgress = { state: 'in_progress', progress: 0 };

    this.evidenceService.uploadEvidence(this.selectedFile, this.investigationId).subscribe({
      next: (progress) => { this.cdr.markForCheck();
        this.uploadProgress = progress;
        if (progress.state === 'done' && progress.evidenceId) {
          this.notify.success('Evidence uploaded successfully');
          this.router.navigate(['/evidence', progress.evidenceId]);
          this.resetForm();
        }
      },
      error: (err) => { this.cdr.markForCheck();
        const message = typeof err?.error === 'string'
          ? err.error
          : err?.error?.error || 'Upload failed';
        this.uploadProgress = { state: 'error', progress: 0, error: message };
        this.notify.error('Upload failed: ' + message);
      }
    });
  }

  formatFileSize(bytes: number): string {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  get canUpload(): boolean {
    return !!this.selectedFile && !!this.investigationId && this.uploadProgress.state !== 'in_progress';
  }

  private isAcceptedFileType(file: File): boolean {
    if (ACCEPTED_FILE_TYPES.includes(file.type)) {
      return true;
    }
    // Fallback: check by extension for types that may not have proper MIME
    const ext = file.name.split('.').pop()?.toLowerCase();
    const acceptedExtensions = [
      'jpg', 'jpeg', 'png', 'gif', 'bmp', 'tiff', 'webp',
      'pdf', 'mp4', 'avi', 'mov', 'mp3', 'wav', 'ogg',
      'txt', 'eml'
    ];
    return !!ext && acceptedExtensions.includes(ext);
  }

  private resetForm(): void {
    this.selectedFile = null;
    this.investigationId = '';
    this.uploadProgress = { state: 'pending', progress: 0 };
    this.validationError = null;
  }
}
