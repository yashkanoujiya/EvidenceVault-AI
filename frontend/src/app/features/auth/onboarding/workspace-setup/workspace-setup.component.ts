import { Component, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { OnboardingStateService } from '../onboarding-state.service';

@Component({
  selector: 'app-workspace-setup',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './workspace-setup.component.html',
  styleUrl: './workspace-setup.component.scss'
})
export class WorkspaceSetupComponent {
  workspaceName = signal<string>('');
  timezone = signal<string>('UTC');
  notifications = signal<boolean>(true);
  darkMode = signal<boolean>(true);

  readonly timezones = [
    'UTC',
    'America/New_York',
    'America/Los_Angeles',
    'Europe/London',
    'Europe/Berlin',
    'Asia/Tokyo',
    'Asia/Singapore',
    'Australia/Sydney'
  ];

  constructor(
    private router: Router,
    private state: OnboardingStateService
  ) {
    const saved = this.state.getWorkspace();
    if (saved) {
      this.workspaceName.set(saved.workspaceName);
      this.timezone.set(saved.timezone);
      this.notifications.set(saved.notifications);
      this.darkMode.set(saved.darkMode);
    } else {
      const identity = this.state.getIdentity();
      if (identity) {
        this.workspaceName.set(`${identity.firstName}_${identity.lastName}_OPS`.toUpperCase());
      }
    }
  }

  toggleNotifications(): void { this.notifications.update(v => !v); }
  toggleDarkMode(): void { this.darkMode.update(v => !v); }

  proceed(): void {
    this.state.setWorkspace({
      workspaceName: this.workspaceName(),
      timezone: this.timezone(),
      notifications: this.notifications(),
      darkMode: this.darkMode()
    });
    this.router.navigate(['/auth/onboarding/mfa']);
  }
}
