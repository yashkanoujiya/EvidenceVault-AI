import { vi, type Mock } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';
import { BehaviorSubject } from 'rxjs';

import { OnboardingStateService, OnboardingState } from './onboarding-state.service';
import { AuthService, User } from '../../../core/services/auth.service';
import { environment } from '../../../../environments/environment';

/**
 * Unit tests for the persistence behaviour added by task 22.1.
 *
 * The service is providedIn:'root' and constructs itself by subscribing
 * to AuthService.currentUser$, so we install a stub AuthService whose
 * currentUser$ stream and isAuthenticated() reflect a controllable
 * authentication state.
 */
describe('OnboardingStateService (persistence — task 22.1)', () => {
  let service: OnboardingStateService;
  let httpMock: HttpTestingController;
  let authStub: {
    currentUser$: BehaviorSubject<User | null>;
    isAuthenticated: Mock<() => boolean>;
  };
  const apiUrl = `${environment.apiBaseUrl}/onboarding`;

  beforeEach(() => {
    authStub = {
      currentUser$: new BehaviorSubject<User | null>(null),
      isAuthenticated: vi.fn<() => boolean>().mockReturnValue(false)
    };

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: authStub }
      ]
    });

    service = TestBed.inject(OnboardingStateService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  describe('loadState()', () => {
    it('skips the GET when the caller is unauthenticated and resolves to null', () => {
      authStub.isAuthenticated.mockReturnValue(false);

      let result: OnboardingState | null | undefined;
      service.loadState().subscribe(value => (result = value));

      httpMock.expectNone(`${apiUrl}/state`);
      expect(result).toBeNull();
      expect(service.getPersistedState()).toBeNull();
    });

    it('GETs /api/onboarding/state and caches the response when authenticated', () => {
      authStub.isAuthenticated.mockReturnValue(true);

      let result: OnboardingState | null | undefined;
      service.loadState().subscribe(value => (result = value));

      const req = httpMock.expectOne(`${apiUrl}/state`);
      expect(req.request.method).toBe('GET');
      req.flush({ state: 'role_pending' });

      expect(result).toBe('role_pending');
      expect(service.getPersistedState()).toBe('role_pending');
    });

    it('collapses a non-401 backend error to null and leaves cache untouched', () => {
      authStub.isAuthenticated.mockReturnValue(true);

      // Seed cache with a known value via a successful first load.
      service.loadState().subscribe();
      httpMock.expectOne(`${apiUrl}/state`).flush({ state: 'mfa_complete' });
      expect(service.getPersistedState()).toBe('mfa_complete');

      let result: OnboardingState | null | undefined = 'sentinel' as OnboardingState;
      service.loadState().subscribe(value => (result = value));

      const req = httpMock.expectOne(`${apiUrl}/state`);
      req.flush({ error: 'boom', code: 'INTERNAL_ERROR' }, { status: 500, statusText: 'Server Error' });

      expect(result).toBeNull();
      // Cache should not be wiped by a failed reload.
      expect(service.getPersistedState()).toBe('mfa_complete');
    });
  });

  describe('completeStep(step)', () => {
    it('POSTs to /api/onboarding/state/:step/complete and updates cached state', () => {
      let result: OnboardingState | undefined;
      service
        .completeStep('identity_complete')
        .subscribe(value => (result = value));

      const req = httpMock.expectOne(`${apiUrl}/state/identity_complete/complete`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});
      req.flush({ state: 'identity_complete' });

      expect(result).toBe('identity_complete');
      expect(service.getPersistedState()).toBe('identity_complete');
    });

    it('surfaces ONBOARDING_INVALID_TRANSITION through the error channel without updating cache', () => {
      // Pre-seed the cache with a known value.
      authStub.isAuthenticated.mockReturnValue(true);
      service.loadState().subscribe();
      httpMock.expectOne(`${apiUrl}/state`).flush({ state: 'identity_pending' });

      let errored = false;
      service.completeStep('role_complete').subscribe({
        next: () => undefined,
        error: () => (errored = true)
      });

      const req = httpMock.expectOne(`${apiUrl}/state/role_complete/complete`);
      req.flush(
        { error: 'not adjacent', code: 'ONBOARDING_INVALID_TRANSITION' },
        { status: 409, statusText: 'Conflict' }
      );

      expect(errored).toBe(true);
      // Cache must remain at the previously persisted state on transition error.
      expect(service.getPersistedState()).toBe('identity_pending');
    });
  });

  describe('resumeRoute()', () => {
    const cases: Array<{ state: OnboardingState; route: string }> = [
      { state: 'identity_pending', route: '/auth/onboarding/identity' },
      { state: 'identity_complete', route: '/auth/onboarding/mfa' },
      { state: 'mfa_pending', route: '/auth/onboarding/mfa' },
      { state: 'mfa_complete', route: '/auth/onboarding/role' },
      { state: 'role_pending', route: '/auth/onboarding/role' },
      { state: 'role_complete', route: '/auth/onboarding/workspace' },
      { state: 'workspace_pending', route: '/auth/onboarding/workspace' },
      { state: 'workspace_complete', route: '/auth/onboarding/activation' },
      { state: 'activated', route: '/auth/onboarding/activation' }
    ];

    for (const { state, route } of cases) {
      it(`maps ${state} → ${route}`, () => {
        // Drive the cache through the public completeStep path so we
        // exercise the same code path the runtime uses.
        const req = service.completeStep(state);
        let resolved: OnboardingState | undefined;
        req.subscribe(value => (resolved = value));
        httpMock.expectOne(`${apiUrl}/state/${state}/complete`).flush({ state });
        expect(resolved).toBe(state);
        expect(service.resumeRoute()).toBe(route);
      });
    }

    it('defaults to the identity step when no state has been loaded', () => {
      expect(service.resumeRoute()).toBe('/auth/onboarding/identity');
    });
  });

  describe('auth-driven auto-fetch', () => {
    it('fetches state when currentUser$ emits a logged-in user', () => {
      authStub.isAuthenticated.mockReturnValue(true);

      authStub.currentUser$.next({
        id: 'u1',
        email: 'inv@example.com',
        role: 'investigator',
        firstName: 'Inv',
        lastName: 'One'
      });

      const req = httpMock.expectOne(`${apiUrl}/state`);
      expect(req.request.method).toBe('GET');
      req.flush({ state: 'workspace_pending' });

      expect(service.getPersistedState()).toBe('workspace_pending');
    });

    it('clears the persisted cache when currentUser$ transitions to logged-out', () => {
      // First, simulate a logged-in load.
      authStub.isAuthenticated.mockReturnValue(true);
      authStub.currentUser$.next({
        id: 'u1',
        email: 'inv@example.com',
        role: 'investigator',
        firstName: 'Inv',
        lastName: 'One'
      });
      httpMock.expectOne(`${apiUrl}/state`).flush({ state: 'mfa_pending' });
      expect(service.getPersistedState()).toBe('mfa_pending');

      // Then transition to logged out — no GET should fire and cache wipes.
      authStub.isAuthenticated.mockReturnValue(false);
      authStub.currentUser$.next(null);

      httpMock.expectNone(`${apiUrl}/state`);
      expect(service.getPersistedState()).toBeNull();
    });
  });
});
