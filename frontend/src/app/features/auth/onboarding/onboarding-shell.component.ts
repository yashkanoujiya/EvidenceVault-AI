import { Component, signal, computed, DestroyRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterOutlet, NavigationEnd } from '@angular/router';
import { filter } from 'rxjs/operators';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

interface OnboardingStep {
  id: string;
  number: string;
  title: string;
  description: string;
  route: string;
  icon: string;
}

@Component({
  selector: 'app-onboarding-shell',
  standalone: true,
  imports: [CommonModule, RouterOutlet],
  templateUrl: './onboarding-shell.component.html',
  styleUrl: './onboarding-shell.component.scss'
})
export class OnboardingShellComponent {
  private destroyRef = inject(DestroyRef);
  currentRoute = signal<string>('');

  readonly steps: OnboardingStep[] = [
    { id: 'identity', number: '01', title: 'Identity Verification', description: 'Personal credentials', route: '/auth/onboarding/identity', icon: 'assignment_ind' },
    { id: 'role', number: '02', title: 'Role & Clearance', description: 'Operational permissions', route: '/auth/onboarding/role', icon: 'verified_user' },
    { id: 'workspace', number: '03', title: 'Workspace Setup', description: 'Tactical configuration', route: '/auth/onboarding/workspace', icon: 'radar' },
    { id: 'mfa', number: '04', title: 'Security Verification', description: 'MFA challenge', route: '/auth/onboarding/mfa', icon: 'security' },
    { id: 'activation', number: '05', title: 'Activation Complete', description: 'Launch intelligence OS', route: '/auth/onboarding/activation', icon: 'rocket_launch' }
  ];

  currentStepIndex = computed(() => {
    const route = this.currentRoute();
    const idx = this.steps.findIndex(s => route.includes(s.id));
    return idx >= 0 ? idx : 0;
  });

  progressPercent = computed(() => {
    const idx = this.currentStepIndex();
    return Math.round(((idx + 1) / this.steps.length) * 100);
  });

  constructor(private router: Router) {
    this.currentRoute.set(this.router.url);
    this.router.events
      .pipe(
        filter((e): e is NavigationEnd => e instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(e => this.currentRoute.set(e.urlAfterRedirects));
  }

  isStepActive(index: number): boolean {
    return index === this.currentStepIndex();
  }

  isStepComplete(index: number): boolean {
    return index < this.currentStepIndex();
  }
}
