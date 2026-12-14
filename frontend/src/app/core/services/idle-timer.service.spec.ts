import { TestBed } from '@angular/core/testing';
import { Router, NavigationEnd } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Subject, of, throwError } from 'rxjs';

import {
  IdleTimerService,
  IDLE_TIMEOUT_THRESHOLD_SECONDS,
  IDLE_WARNING_THRESHOLD_SECONDS
} from './idle-timer.service';
import { AuthService } from './auth.service';

describe('IdleTimerService', () => {
  let service: IdleTimerService;
  let routerEvents: Subject<NavigationEnd>;
  let navigateSpy: ReturnType<typeof vi.fn>;
  let logoutSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:00Z'));

    routerEvents = new Subject<NavigationEnd>();
    navigateSpy = vi.fn().mockResolvedValue(true);
    logoutSpy = vi.fn().mockReturnValue(of({ success: true }));

    const routerStub = {
      events: routerEvents.asObservable(),
      navigate: navigateSpy
    };
    const authStub = {
      logout: logoutSpy
    };

    TestBed.configureTestingModule({
      providers: [
        IdleTimerService,
        { provide: Router, useValue: routerStub },
        { provide: AuthService, useValue: authStub },
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });

    service = TestBed.inject(IdleTimerService);
  });

  afterEach(() => {
    service.stop();
    vi.useRealTimers();
  });

  it('initializes lastActivityAt to the current time and does not show the banner before start', () => {
    expect(service.lastActivityAt()).toBe(Date.now());
    let bannerVisible: boolean | undefined;
    service.showBanner$.subscribe(v => (bannerVisible = v));
    expect(bannerVisible).toBe(false);
  });

  it('start() registers DOM listeners that bump activity on tracked events', () => {
    service.start();

    const before = service.lastActivityAt();
    vi.advanceTimersByTime(5000);

    document.dispatchEvent(new Event('mousemove'));
    expect(service.lastActivityAt()).toBeGreaterThan(before);

    const afterMouse = service.lastActivityAt();
    vi.advanceTimersByTime(2000);
    document.dispatchEvent(new Event('keydown'));
    expect(service.lastActivityAt()).toBeGreaterThan(afterMouse);

    const afterKey = service.lastActivityAt();
    vi.advanceTimersByTime(1000);
    document.dispatchEvent(new Event('touchstart'));
    expect(service.lastActivityAt()).toBeGreaterThan(afterKey);
  });

  it('NavigationEnd events bump the activity timestamp', () => {
    service.start();
    const before = service.lastActivityAt();
    vi.advanceTimersByTime(3000);

    routerEvents.next(new NavigationEnd(1, '/dashboard', '/dashboard'));

    expect(service.lastActivityAt()).toBeGreaterThan(before);
  });

  it('shows the countdown banner once 14 minutes elapse without activity', () => {
    service.start();
    const banner: boolean[] = [];
    service.showBanner$.subscribe(v => banner.push(v));

    // Just before 14 minutes — banner should still be hidden.
    vi.advanceTimersByTime((IDLE_WARNING_THRESHOLD_SECONDS - 1) * 1000);
    expect(banner.at(-1)).toBe(false);

    // Cross the 14-minute threshold.
    vi.advanceTimersByTime(1000);
    expect(banner.at(-1)).toBe(true);
  });

  it('hides the banner when activity resumes during the warning window', () => {
    service.start();
    const banner: boolean[] = [];
    service.showBanner$.subscribe(v => banner.push(v));

    vi.advanceTimersByTime(IDLE_WARNING_THRESHOLD_SECONDS * 1000);
    expect(banner.at(-1)).toBe(true);

    document.dispatchEvent(new Event('mousemove'));
    // The bump path immediately publishes false.
    expect(banner.at(-1)).toBe(false);

    // Tick once more to confirm the banner stays hidden.
    vi.advanceTimersByTime(1000);
    expect(banner.at(-1)).toBe(false);
  });

  it('logs out and navigates to /auth/session-terminated?reason=inactivity at 15 minutes', () => {
    service.start();

    vi.advanceTimersByTime(IDLE_TIMEOUT_THRESHOLD_SECONDS * 1000);

    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(navigateSpy).toHaveBeenCalledWith(['/auth/session-terminated'], {
      queryParams: { reason: 'inactivity' }
    });
  });

  it('navigates to session-terminated even when logout() throws synchronously', () => {
    logoutSpy.mockImplementation(() => {
      throw new Error('network down');
    });
    service.start();

    vi.advanceTimersByTime(IDLE_TIMEOUT_THRESHOLD_SECONDS * 1000);

    expect(navigateSpy).toHaveBeenCalledWith(['/auth/session-terminated'], {
      queryParams: { reason: 'inactivity' }
    });
  });

  it('navigates to session-terminated even when logout() observable errors', () => {
    logoutSpy.mockReturnValue(throwError(() => new Error('500')));
    service.start();

    vi.advanceTimersByTime(IDLE_TIMEOUT_THRESHOLD_SECONDS * 1000);

    expect(navigateSpy).toHaveBeenCalledWith(['/auth/session-terminated'], {
      queryParams: { reason: 'inactivity' }
    });
  });

  it('only triggers termination once even if additional ticks fire', () => {
    service.start();

    vi.advanceTimersByTime(IDLE_TIMEOUT_THRESHOLD_SECONDS * 1000);
    vi.advanceTimersByTime(5000);

    expect(navigateSpy).toHaveBeenCalledTimes(1);
    expect(logoutSpy).toHaveBeenCalledTimes(1);
  });

  it('start() is idempotent and stop() releases listeners and intervals', () => {
    service.start();
    service.start();

    service.stop();

    const before = service.lastActivityAt();
    document.dispatchEvent(new Event('mousemove'));
    // After stop(), the listener has been removed, so lastActivityAt does not change.
    expect(service.lastActivityAt()).toBe(before);

    vi.advanceTimersByTime(IDLE_TIMEOUT_THRESHOLD_SECONDS * 1000);
    expect(navigateSpy).not.toHaveBeenCalled();
  });
});
