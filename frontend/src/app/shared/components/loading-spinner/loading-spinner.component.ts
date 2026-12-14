import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';

@Component({
  selector: 'app-loading-spinner',
  standalone: true,
  imports: [CommonModule, MatProgressSpinnerModule],
  template: `
    <div class="loading-overlay" [class.fullscreen]="fullscreen">
      <mat-spinner [diameter]="diameter" [color]="color"></mat-spinner>
      <p class="loading-message" *ngIf="message">{{ message }}</p>
    </div>
  `,
  styles: [`
    .loading-overlay {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }

    .loading-overlay.fullscreen {
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      background: rgba(11, 15, 14, 0.85);
      z-index: 1000;
    }

    .loading-message {
      margin-top: 16px;
      color: #bdc9c6;
      font-size: 14px;
    }
  `]
})
export class LoadingSpinnerComponent {
  @Input() diameter = 48;
  @Input() message = '';
  @Input() fullscreen = false;
  @Input() color: 'primary' | 'accent' | 'warn' = 'primary';
}
