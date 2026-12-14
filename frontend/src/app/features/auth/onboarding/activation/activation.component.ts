import { Component, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { OnboardingStateService } from '../onboarding-state.service';

@Component({
  selector: 'app-activation',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './activation.component.html',
  styleUrl: './activation.component.scss'
})
export class ActivationComponent {
  identity = computed(() => this.state.getIdentity());
  role = computed(() => this.state.getRole());
  workspace = computed(() => this.state.getWorkspace());

  isLaunching = signal<boolean>(false);

  constructor(
    private router: Router,
    private state: OnboardingStateService
  ) {}

  getOperatorId(): string {
    const id = this.identity();
    if (!id) return 'OPERATOR_01';
    return `${id.firstName}_${id.lastName}`.toUpperCase();
  }

  getRoleTitle(): string {
    const r = this.role();
    if (!r) return 'INVESTIGATOR';
    return r.role.toUpperCase();
  }

  getClearanceLevel(): string {
    const r = this.role();
    if (r?.role === 'admin') return 'LEVEL 05 — TOP SECRET';
    if (r?.role === 'analyst') return 'LEVEL 04 — SECRET';
    return 'LEVEL 03 — CONFIDENTIAL';
  }

  launchOS(): void {
    this.isLaunching.set(true);
    setTimeout(() => {
      // Redirect to login so user can authenticate (real auth flow preserved)
      this.router.navigate(['/auth/login']);
    }, 1500);
  }
}
