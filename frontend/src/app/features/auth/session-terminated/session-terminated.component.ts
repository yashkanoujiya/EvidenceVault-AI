import {
  Component,
  DestroyRef,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';

/**
 * The closed set of reasons the auth interceptor and IdleTimerService
 * append to the session-terminated route. Any value outside this set
 * — including `null`, `undefined`, the empty string, mixed-case
 * variants, and unexpected strings — is rendered as the `unknown`
 * explanation (Requirement 3.11).
 */
type KnownReason = 'revoked' | 'inactivity' | 'forced_logout';
type SessionTerminationReason = KnownReason | 'unknown';

interface ReasonExplanation {
  /** Short status badge above the title. */
  badge: string;
  /** Headline. */
  title: string;
  /** Body copy under the headline. Exact strings per Requirement 3.11. */
  body: string;
  /** Material icon glyph for the central ring. */
  icon: string;
  /** Stable code shown in the diagnostics row. */
  protocol: string;
}

/**
 * Totality-preserving reason mapping. Defined as a `Record` keyed by
 * the closed union so the type system enforces that every legal reason
 * — including `unknown` — has an explanation.
 */
const REASON_EXPLANATIONS: Record<SessionTerminationReason, ReasonExplanation> = {
  revoked: {
    badge: 'SESSION REVOKED',
    title: 'Session revoked',
    body: 'Your session was revoked by an administrator.',
    icon: 'block',
    protocol: 'SESSION_REVOKED'
  },
  inactivity: {
    badge: 'INACTIVITY TIMEOUT',
    title: 'Signed out for inactivity',
    body: 'You were signed out after a period of inactivity.',
    icon: 'timer_off',
    protocol: 'INACTIVITY_TIMEOUT'
  },
  forced_logout: {
    badge: 'CREDENTIAL CHANGE',
    title: 'Signed out by security event',
    body: 'You were signed out because your password or security settings changed.',
    icon: 'admin_panel_settings',
    protocol: 'FORCED_LOGOUT'
  },
  unknown: {
    badge: 'SESSION TERMINATED',
    title: 'Session ended',
    body: 'Your session has ended. Please sign in again.',
    icon: 'power_off',
    protocol: 'UNKNOWN'
  }
};

@Component({
  selector: 'app-session-terminated',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './session-terminated.component.html',
  styleUrl: './session-terminated.component.scss'
})
export class SessionTerminatedComponent implements OnInit, OnDestroy {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  readonly countdown = signal<number>(30);
  readonly reason = signal<SessionTerminationReason>('unknown');
  readonly explanation = computed<ReasonExplanation>(
    () => REASON_EXPLANATIONS[this.reason()]
  );

  private readonly terminatedAt: Date = new Date();
  private intervalId: ReturnType<typeof setInterval> | null = null;

  ngOnInit(): void {
    const raw = this.route.snapshot.queryParamMap.get('reason');
    this.reason.set(this.normalizeReason(raw));

    // Preserve existing 30-second auto-redirect to /auth/login.
    this.intervalId = setInterval(() => {
      const c = this.countdown();
      if (c > 0) {
        this.countdown.set(c - 1);
      } else {
        this.reauthenticate();
      }
    }, 1000);

    this.destroyRef.onDestroy(() => this.clearInterval());
  }

  ngOnDestroy(): void {
    this.clearInterval();
  }

  reauthenticate(): void {
    this.clearInterval();
    void this.router.navigate(['/auth/login']);
  }

  getTerminatedTime(): string {
    return this.terminatedAt.toLocaleTimeString('en-US', { hour12: false });
  }

  /**
   * Maps any incoming string-or-nullish value to a member of the closed
   * `SessionTerminationReason` union via an exhaustive switch over the
   * three legal reason literals. This is totality-preserving by
   * construction: there is no `default` widening cast — every input
   * that does not match a known literal returns `'unknown'`.
   *
   * Validates: Requirement 3.11.
   */
  private normalizeReason(
    raw: string | null | undefined
  ): SessionTerminationReason {
    if (typeof raw !== 'string' || raw.length === 0) {
      return 'unknown';
    }
    switch (raw) {
      case 'revoked':
        return 'revoked';
      case 'inactivity':
        return 'inactivity';
      case 'forced_logout':
        return 'forced_logout';
      default:
        return 'unknown';
    }
  }

  private clearInterval(): void {
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }
}
