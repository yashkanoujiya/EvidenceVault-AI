import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatCardModule } from '@angular/material/card';
import { MatTableModule } from '@angular/material/table';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatChipsModule } from '@angular/material/chips';

import { InvestigationDetail, EvidenceSummary } from '../models/investigation.model';
import { InvestigationService } from '../services/investigation.service';
import { InvestigationFormDialogComponent } from '../investigation-form-dialog/investigation-form-dialog.component';
import { TeamMemberDialogComponent } from '../team-member-dialog/team-member-dialog.component';
import { NotificationToastService } from '../../../shared/components/notification-toast/notification-toast.service';

@Component({
  selector: 'app-investigation-detail',
  standalone: true,
  imports: [
    CommonModule,
    MatDialogModule,
    MatCardModule,
    MatTableModule,
    MatButtonModule,
    MatIconModule,
    MatListModule,
    MatProgressSpinnerModule,
    MatTooltipModule,
    MatChipsModule
  ],
  templateUrl: './investigation-detail.component.html',
  styleUrl: './investigation-detail.component.scss'
})
export class InvestigationDetailComponent implements OnInit {
  investigation: InvestigationDetail | null = null;
  isLoading = false;
  evidenceColumns: string[] = ['originalFilename', 'category', 'status', 'uploadedAt', 'uploadedBy'];

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private investigationService: InvestigationService,
    private dialog: MatDialog,
    private notify: NotificationToastService
  ) {}

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.loadInvestigation(id);
    }
  }

  loadInvestigation(id: string): void {
    this.isLoading = true;
    this.investigationService.getInvestigation(id).subscribe({
      next: (investigation) => {
        this.investigation = investigation;
        this.isLoading = false;
      },
      error: (err) => {
        this.notify.error(err.error || 'Failed to load investigation');
        this.isLoading = false;
        this.router.navigate(['/investigations']);
      }
    });
  }

  editInvestigation(): void {
    if (!this.investigation) return;

    const dialogRef = this.dialog.open(InvestigationFormDialogComponent, {
      width: '600px',
      data: { mode: 'edit', investigation: this.investigation }
    });

    dialogRef.afterClosed().subscribe(result => {
      if (result && this.investigation) {
        this.loadInvestigation(this.investigation._id);
      }
    });
  }

  addTeamMember(): void {
    if (!this.investigation) return;

    const dialogRef = this.dialog.open(TeamMemberDialogComponent, {
      width: '400px',
      data: { investigationId: this.investigation._id }
    });

    dialogRef.afterClosed().subscribe(result => {
      if (result && this.investigation) {
        this.loadInvestigation(this.investigation._id);
      }
    });
  }

  goBack(): void {
    this.router.navigate(['/investigations']);
  }

  getFullName(user: { firstName: string; lastName: string }): string {
    return `${user.firstName} ${user.lastName}`;
  }

  getStatusColor(status: string): string {
    switch (status) {
      case 'open': return 'primary';
      case 'in-progress': return 'accent';
      case 'closed': return 'warn';
      default: return '';
    }
  }

  getEvidenceStatusColor(status: string): string {
    switch (status) {
      case 'verified': return 'primary';
      case 'analyzed': return 'accent';
      case 'pending_verification': return 'warn';
      default: return '';
    }
  }
}
