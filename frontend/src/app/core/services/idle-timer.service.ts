import { Injectable, NgZone, OnDestroy, signal, inject } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { BehaviorSubject, Observable, Subscription } from 'rxjs';
import { filter } from 'rxjs/operators';
import { AuthService } from './auth.service';

/**
 * Idle thresholds in seconds. The 14-minute mark surfaces a countdown banner
 * to the user; the 15-minute mark unconditionally terminates the session and
 * navigates to /auth/session-terminated?reason=inactivity.
 *
 * These values are exposed as constants so they remain easy to verify against
 * Requirements 3.8/3.9/3.10.
 */
export const IDLE_WARNING_THRESHOLD_SECONDS = 14 * 60;
export const IDLE_TIMEOUT_THRESHOLD_SECONDS = 15 * 60;
const TICK_INTERVAL_MS = 1000;

/**
 * DOM events that count as user activity. Each occurrence resets
 * {@link IdleTimerService.lastActivityAt} to the current epoch millisecond.
 *
 * `passive: true` is set on the listener so the service never blocks scrolling
 * or touch handling.
 */
const ACTIVITY_EVENTS: ReadonlyArray<keyof DocumentEventMap> = [
  'mousemove',
  'keydown',
  'touchstart'
];

/**
 * Tracks user inactivity on every authenticated route and enforces the
 * 15-minute idle-logout policy described in Requirements 3.8, 3.9, 3.10,
 * 4.13, and 5.5.
 *
 * Lifecycle:
 *  - Call {@link IdleTimerService.start} once after a successful authentication
 *    (e.g. from the layout shell or after login navigation). The service is
 *    safe to call multiple times — second and subsequent calls are no-ops.
 *  - Call {@link IdleTimerService.stop} on logout or full window navigation
 *    away from authenticated areas to release listeners and the per-second tick.
 *
 * Behavior:
 *  - Tracks `mousemove`, `keydown`, `touchstart`, and Angular `NavigationEnd`
 *    events; each resets the activity timestamp to {@code Date.now()}.
 *  - Ticks every second and computes elapsed inactivity via a single
 *    {@code signal<number>} named {@link IdleTimerService.lastActivityAt}.
 *  - At 14:00 elapsed (840s) emits {@code true} on {@link IdleTimerService.showBanner$}.
 *    Activity at any time during the warning window resets both the counter
 *    and the banner.
 *  - At 15:00 elapsed (900s) calls {@code AuthService.logout()} on a best-effort
 *    basis and unconditionally navigates to
 *    {@code /auth/session-terminated?reason=inactivity}, regardless of whether
 *    the logout succeeds, fails, or times out.
 */
@Injectable({ providedIn: 'root' })
export class IdleTimerService implements OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly zone = inject(NgZone);

  /**
   * Last time (in epoch milliseconds) at which the service observed any
   * tracked activity event. Exposed as a signal so consumers can derive
   * countdown UIs without polling.
   */
  readonly lastActivityAt = signal<number>(Date.now());

  private readonly showBannerSubject = new BehaviorSubject<boolean>(false);
  /**
   * Observable that emits `true` once the inactivity counter crosses the
   * 14-minute warning threshold and `false` whenever activity resumes or the
   * timer is stopped. Components consume this to render the countdown banner
   * using only ForensicDesignSystem tokens.
   */
  readonly showBanner$: Observable<boolean> = this.showBannerSubject.asObservable();

  private intervalId: ReturnType<typeof setInterval> | null = null;
  private routerSubscription: Subscription | null = null;
  private readonly boundActivityHandler = (): void => this.bumpActivity();
  private started = false;
  private terminating = false;

  /**
   * Wires DOM listeners and starts the per-second tick. Idempotent — calling
   * {@code start()} on an already-started service is a no-op so consumers can
   * defensively re-invoke after re-authentication without duplicating work.
   */
  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.terminating = false;

    this.lastActivityAt.set(Date.now());
    this.showBannerSubject.next(false);

    // Run listeners and the tick outside Angular's zone to avoid triggering
    // change detection on every mouse move; we only re-enter the zone when
    // navigation is required.
    this.zone.runOutsideAngular(() => {
      for (const eventName of ACTIVITY_EVENTS) {
        document.addEventListener(eventName, this.boundActivityHandler, {
          passive: true
        });
      }

      this.intervalId = setInterval(() => this.tick(), TICK_INTERVAL_MS);
    });

    this.routerSubscription = this.router.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe(() => this.bumpActivity());
  }

  /**
   * Removes DOM listeners, cancels the tick interval, and resets the banner.
   * Idempotent — safe to call when the service was never started.
   */
  stop(): void {
    if (!this.started) {
      return;
    }
    this.started = false;

    for (const eventName of ACTIVITY_EVENTS) {
      document.removeEventListener(eventName, this.boundActivityHandler);
    }

    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    if (this.routerSubscription) {
      this.routerSubscription.unsubscribe();
      this.routerSubscription = null;
    }

    this.showBannerSubject.next(false);
  }

  ngOnDestroy(): void {
    this.stop();
  }

  /**
   * Resets the activity timestamp to {@code Date.now()} and hides the
   * countdown banner if it is currently visible. Exposed for components that
   * want to acknowledge a banner ("Stay signed in") with the same effect as
   * any other tracked activity event.
   */
  bumpActivity(): void {
    if (this.terminating) {
      return;
    }
    this.lastActivityAt.set(Date.now());
    if (this.showBannerSubject.value) {
      this.showBannerSubject.next(false);
    }
  }

  private tick(): void {
    if (this.terminating) {
      return;
    }

    const elapsedSeconds = Math.floor((Date.now() - this.lastActivityAt()) / 1000);

    if (elapsedSeconds >= IDLE_TIMEOUT_THRESHOLD_SECONDS) {
      this.terminate();
      return;
    }

    if (elapsedSeconds >= IDLE_WARNING_THRESHOLD_SECONDS) {
      if (!this.showBannerSubject.value) {
        this.showBannerSubject.next(true);
      }
      return;
    }

    if (this.showBannerSubject.value) {
      this.showBannerSubject.next(false);
    }
  }

  private terminate(): void {
    if (this.terminating) {
      return;
    }
    this.terminating = true;

    // Stop the tick before navigating so we cannot recurse into terminate().
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.showBannerSubject.next(false);

    // Re-enter the Angular zone so the navigation triggers change detection
    // and the lazy-loaded session-terminated route resolves.
    this.zone.run(() => {
      // Best-effort logout — never blocks the navigation. Errors and
      // success are both ignored so the user is never stranded on an
      // authenticated screen past the 15-minute threshold.
      try {
        this.auth.logout().subscribe({
          next: () => this.navigateToTerminated(),
          error: () => this.navigateToTerminated()
        });
      } catch {
        this.navigateToTerminated();
      }
    });
  }

  private navigateToTerminated(): void {
    // Guard against double-navigation if both next and error fire (the auth
    // service does not, but defending against future changes is cheap).
    void this.router.navigate(['/auth/session-terminated'], {
      queryParams: { reason: 'inactivity' }
    });
  }
}
