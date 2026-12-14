import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, catchError, map, of, tap } from 'rxjs';
import { environment } from '../../../../environments/environment';
import { AuthService } from '../../../core/services/auth.service';

// ---------------------------------------------------------------------------
// Local in-memory state (preserved from the original frontend-only flow)
// ---------------------------------------------------------------------------

export interface IdentityData {
  firstName: string;
  lastName: string;
  email: string;
  agency: string;
  department: string;
}

export interface RoleData {
  role: string;
  specializations: string[];
  region: string;
}

export interface WorkspaceData {
  workspaceName: string;
  timezone: string;
  notifications: boolean;
  darkMode: boolean;
}

// ---------------------------------------------------------------------------
// Backend persisted state (Requirement 5.3)
// ---------------------------------------------------------------------------

/**
 * The exact set of persisted onboarding states defined by the design's
 * adjacency graph:
 *
 *   identity_pending → identity_complete →
 *   mfa_pending      → mfa_complete      →
 *   role_pending     → role_complete     →
 *   workspace_pending→ workspace_complete→
 *   activated
 */
export type OnboardingState =
  | 'identity_pending'
  | 'identity_complete'
  | 'mfa_pending'
  | 'mfa_complete'
  | 'role_pending'
  | 'role_complete'
  | 'workspace_pending'
  | 'workspace_complete'
  | 'activated';

/**
 * Map from backend state to the frontend route the user should land on
 * when resuming onboarding mid-flow. Every `_complete` terminal of a
 * pair routes to the next pending step's view per the backend
 * adjacency graph (identity → mfa → role → workspace → activated);
 * `activated` resolves to the activation screen.
 *
 * Note: the visual order in `OnboardingShellComponent` (identity →
 * role → workspace → mfa → activation) differs from the persistence
 * order. The persisted state is the source of truth for resume, so
 * this map follows the backend adjacency.
 */
const STATE_TO_ROUTE: Record<OnboardingState, string> = {
  identity_pending: '/auth/onboarding/identity',
  identity_complete: '/auth/onboarding/mfa',
  mfa_pending: '/auth/onboarding/mfa',
  mfa_complete: '/auth/onboarding/role',
  role_pending: '/auth/onboarding/role',
  role_complete: '/auth/onboarding/workspace',
  workspace_pending: '/auth/onboarding/workspace',
  workspace_complete: '/auth/onboarding/activation',
  activated: '/auth/onboarding/activation'
};

/**
 * Adjacency graph identical to the backend's. Used by the service to
 * pick the right `:step` value when callers provide only the conceptual
 * step they just completed.
 */
const NEXT_STATE: Partial<Record<OnboardingState, OnboardingState>> = {
  identity_pending: 'identity_complete',
  identity_complete: 'mfa_pending',
  mfa_pending: 'mfa_complete',
  mfa_complete: 'role_pending',
  role_pending: 'role_complete',
  role_complete: 'workspace_pending',
  workspace_pending: 'workspace_complete',
  workspace_complete: 'activated'
};

/**
 * Stateful service for the multi-step onboarding flow.
 *
 * Responsibilities (Requirement 5.3):
 *
 *   1. Cache the local form data captured by each step component (identity,
 *      role, workspace, mfa-verified flag) so the user can navigate forward
 *      and backward without losing input.
 *   2. Persist the canonical onboarding state machine through the backend
 *      `/api/onboarding/state*` endpoints. The backend is the source of
 *      truth: on service init / after login, the service fetches the
 *      persisted state via {@code GET /api/onboarding/state} so the user
 *      resumes at the correct step on reload. Each completed step posts to
 *      {@code POST /api/onboarding/state/:step/complete} and updates the
 *      local signal-based state from the response.
 *   3. Treat the unauthenticated state cleanly: when no access token is
 *      present (e.g. on the very first identity-verification page render
 *      before registration completes) the service skips the network call
 *      and falls back to the in-memory state. The 401-from-refresh path is
 *      already handled by the global auth interceptor.
 *
 * The persisted state is exposed as a signal so existing consumers continue
 * to read it synchronously without changing call sites.
 */
@Injectable({ providedIn: 'root' })
export class OnboardingStateService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly apiUrl = `${environment.apiBaseUrl}/onboarding`;

  // Local form state (legacy)
  private identity = signal<IdentityData | null>(null);
  private role = signal<RoleData | null>(null);
  private workspace = signal<WorkspaceData | null>(null);
  private mfaVerified = signal<boolean>(false);

  /**
   * Backend-persisted onboarding state. {@code null} means either:
   *   - the user is unauthenticated, or
   *   - {@link loadState} has not yet completed.
   * Consumers that depend on a valid value should call {@link loadState}
   * and subscribe to the returned observable, or read the value lazily
   * via {@link getPersistedState} once the auth-driven auto-fetch fires.
   */
  private persistedState = signal<OnboardingState | null>(null);

  constructor() {
    // Auto-fetch state whenever the auth state transitions to a logged-in
    // user, and reset the cached state on logout. Using takeUntilDestroyed
    // tied to the root injector keeps this subscription alive for the app
    // lifetime without leaking outside test fixtures.
    this.auth.currentUser$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(user => {
        if (user) {
          // Fire-and-forget: callers that need to await the load can call
          // loadState() directly. catchError inside loadState() guarantees
          // this never escapes.
          this.loadState().subscribe();
        } else {
          this.persistedState.set(null);
        }
      });
  }

  // -------------------------------------------------------------------------
  // Local form caches (existing API)
  // -------------------------------------------------------------------------

  setIdentity(data: IdentityData): void { this.identity.set(data); }
  getIdentity(): IdentityData | null { return this.identity(); }

  setRole(data: RoleData): void { this.role.set(data); }
  getRole(): RoleData | null { return this.role(); }

  setWorkspace(data: WorkspaceData): void { this.workspace.set(data); }
  getWorkspace(): WorkspaceData | null { return this.workspace(); }

  setMfaVerified(verified: boolean): void { this.mfaVerified.set(verified); }
  isMfaVerified(): boolean { return this.mfaVerified(); }

  reset(): void {
    this.identity.set(null);
    this.role.set(null);
    this.workspace.set(null);
    this.mfaVerified.set(false);
    this.persistedState.set(null);
  }

  // -------------------------------------------------------------------------
  // Backend-persisted state (Requirement 5.3)
  // -------------------------------------------------------------------------

  /**
   * Returns the most recently observed persisted state, or {@code null}
   * if {@link loadState} has not yet run or the caller is unauthenticated.
   */
  getPersistedState(): OnboardingState | null {
    return this.persistedState();
  }

  /**
   * GET /api/onboarding/state — fetches the user's current onboarding
   * state and caches it in memory.
   *
   * Behaviour:
   *   - Unauthenticated callers (no access token): the request is skipped
   *     entirely and the observable resolves to {@code null}. The cached
   *     state remains whatever it already was (typically {@code null}).
   *   - Authenticated callers: a single GET is issued. On any error
   *     (network failure, 401, 500, ...) the cached state is left as-is
   *     and the observable resolves to {@code null} so the UI can keep
   *     flowing through the local form caches without surfacing an error.
   *
   * 401 responses are handled by the global {@code authInterceptor}:
   *   - if the access token has merely expired, the interceptor refreshes
   *     it and the request is retried transparently;
   *   - if the refresh fails, the interceptor navigates the user to the
   *     session-terminated screen, which short-circuits anything we'd do
   *     here.
   *
   * @returns observable that emits the loaded state, or {@code null} when
   *          the load was skipped or failed.
   */
  loadState(): Observable<OnboardingState | null> {
    if (!this.auth.isAuthenticated()) {
      // Skip the fetch entirely so we never trigger a refresh attempt
      // for an unauthenticated visitor (e.g. the initial onboarding
      // visit before register/login completes).
      return of<OnboardingState | null>(null);
    }

    return this.http.get<{ state: OnboardingState }>(`${this.apiUrl}/state`).pipe(
      tap(response => this.persistedState.set(response.state)),
      map(response => response.state as OnboardingState | null),
      // Errors here are non-fatal — the user can still navigate the UI.
      // The interceptor handles the unrecoverable 401 case (revoked
      // session) on its own, so we just collapse to null here.
      catchError((_err: HttpErrorResponse) => of<OnboardingState | null>(null))
    );
  }

  /**
   * POST /api/onboarding/state/:step/complete — advances the user's
   * persisted onboarding state to {@code step} if and only if it is the
   * adjacent successor of the user's current state.
   *
   * On success the local signal is updated so {@link getPersistedState}
   * reflects the new value immediately. The structured backend error
   * envelope (e.g. {@code ONBOARDING_INVALID_TRANSITION}) is surfaced
   * through the observable's error channel so callers can react.
   */
  completeStep(step: OnboardingState): Observable<OnboardingState> {
    return this.http
      .post<{ state: OnboardingState }>(`${this.apiUrl}/state/${step}/complete`, {})
      .pipe(
        tap(response => this.persistedState.set(response.state)),
        map(response => response.state)
      );
  }

  /**
   * Convenience: advance the state machine by completing whatever step
   * is currently the unique successor of the cached state. Returns
   * {@code null} when the cache is unset or the current state has no
   * successor (i.e. {@code activated}).
   */
  advance(): Observable<OnboardingState> | null {
    const current = this.persistedState();
    if (!current) return null;
    const next = NEXT_STATE[current];
    if (!next) return null;
    return this.completeStep(next);
  }

  /**
   * Returns the route the user should be navigated to in order to resume
   * the onboarding flow at their current persisted step. Defaults to the
   * identity step when the state has not yet been loaded.
   */
  resumeRoute(): string {
    const state = this.persistedState();
    if (!state) return '/auth/onboarding/identity';
    return STATE_TO_ROUTE[state];
  }
}
