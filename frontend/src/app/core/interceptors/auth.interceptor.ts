import {
  HttpInterceptorFn,
  HttpRequest,
  HttpHandlerFn,
  HttpEvent,
  HttpErrorResponse
} from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  Observable,
  throwError,
  BehaviorSubject,
  filter,
  take,
  switchMap,
  catchError,
  timeout,
  TimeoutError
} from 'rxjs';
import { AuthService } from '../services/auth.service';

let isRefreshing = false;
const refreshTokenSubject = new BehaviorSubject<string | null>(null);

/**
 * Maximum time a queued request will wait for the in-flight refresh to
 * publish a fresh token before failing fast. Without this guard a single
 * aborted refresh (e.g. user navigates away mid-refresh) would leave
 * `isRefreshing` stuck at `true` forever and every subsequent 401
 * response would queue silently — the symptom is an indefinitely
 * spinning loading state on every page that touches the API.
 *
 * 15s is generous enough that a real refresh round-trip on a slow
 * connection still completes inside the window, but short enough that
 * a wedge unwedges itself before the user files a bug.
 */
const REFRESH_QUEUE_TIMEOUT_MS = 15_000;

/** Path fragment that identifies the refresh-token endpoint. */
const REFRESH_PATH = '/auth/refresh';

/** Backend error code returned when the user has been administratively disabled. */
const ACCOUNT_DISABLED_CODE = 'ACCOUNT_DISABLED';

/**
 * Reset the refresh lock. Called whenever the in-flight refresh either
 * succeeds, fails, or times out — guaranteeing that no path leaves the
 * lock permanently engaged. Idempotent.
 */
function clearRefreshLock(): void {
  isRefreshing = false;
  refreshTokenSubject.next(null);
}

export const authInterceptor: HttpInterceptorFn = (
  req: HttpRequest<unknown>,
  next: HttpHandlerFn
): Observable<HttpEvent<unknown>> => {
  const authService = inject(AuthService);
  const router = inject(Router);

  // Skip auth header for auth endpoints (login, register, refresh)
  if (isAuthEndpoint(req.url)) {
    return next(req).pipe(
      catchError((error: HttpErrorResponse) => {
        // A 401 from /auth/refresh means our refresh token has been revoked
        // (Requirement 3.7) — there is no recoverable path. Clear the local
        // session and route to the terminated screen with reason=revoked.
        if (error.status === 401 && isRefreshEndpoint(req.url)) {
          authService.clearLocalSession();
          void router.navigate(['/auth/session-terminated'], {
            queryParams: { reason: 'revoked' }
          });
        }
        return throwError(() => error);
      })
    );
  }

  const token = authService.getAccessToken();
  if (token) {
    req = addTokenToRequest(req, token);
  }

  return next(req).pipe(
    catchError((error: HttpErrorResponse) => {
      // ACCOUNT_DISABLED is a terminal state — administrative action has
      // disabled the user. Clear local tokens and route to terminated screen
      // with reason=forced_logout. Checked before the generic 401 branch so
      // we never attempt a refresh for a disabled account.
      if (error.status === 401 && getErrorCode(error) === ACCOUNT_DISABLED_CODE) {
        authService.clearLocalSession();
        void router.navigate(['/auth/session-terminated'], {
          queryParams: { reason: 'forced_logout' }
        });
        return throwError(() => error);
      }

      if (error.status === 401 && !isAuthEndpoint(req.url)) {
        return handleUnauthorizedError(req, next, authService, router);
      }
      return throwError(() => error);
    })
  );
};

function addTokenToRequest(req: HttpRequest<unknown>, token: string): HttpRequest<unknown> {
  return req.clone({
    setHeaders: {
      Authorization: `Bearer ${token}`
    }
  });
}

function handleUnauthorizedError(
  req: HttpRequest<unknown>,
  next: HttpHandlerFn,
  authService: AuthService,
  router: Router
): Observable<HttpEvent<unknown>> {
  if (!isRefreshing) {
    isRefreshing = true;
    refreshTokenSubject.next(null);

    return authService.refreshToken().pipe(
      switchMap(response => {
        isRefreshing = false;
        refreshTokenSubject.next(response.accessToken);
        return next(addTokenToRequest(req, response.accessToken));
      }),
      catchError(err => {
        // Always clear the lock — a failed refresh must not leave queued
        // requests waiting indefinitely. Subsequent 401s will start a
        // fresh refresh attempt.
        clearRefreshLock();
        // refreshToken() failed — the AuthService has already cleared the
        // session; route the user to the terminated screen with the same
        // reason emitted by the /auth/refresh-direct branch above.
        if (err instanceof HttpErrorResponse && err.status === 401) {
          void router.navigate(['/auth/session-terminated'], {
            queryParams: { reason: 'revoked' }
          });
        }
        return throwError(() => err);
      })
    );
  }

  // If already refreshing, wait for the new token. The `timeout` guard
  // prevents this branch from blocking forever when an in-flight refresh
  // is aborted (e.g. component teardown unsubscribed before the response
  // arrived). On timeout we drop the lock and let the original error
  // propagate, so the caller can render a normal failure state instead
  // of a perpetual spinner.
  return refreshTokenSubject.pipe(
    filter(token => token !== null),
    take(1),
    timeout(REFRESH_QUEUE_TIMEOUT_MS),
    switchMap(token => next(addTokenToRequest(req, token!))),
    catchError(err => {
      if (err instanceof TimeoutError) {
        clearRefreshLock();
        return throwError(
          () =>
            new HttpErrorResponse({
              status: 401,
              statusText: 'Unauthorized',
              error: {
                error: 'Session refresh timed out. Please retry.',
                code: 'REFRESH_TIMEOUT'
              }
            })
        );
      }
      return throwError(() => err);
    })
  );
}

function isAuthEndpoint(url: string): boolean {
  const authPaths = ['/auth/login', '/auth/register', '/auth/refresh'];
  return authPaths.some(path => url.includes(path));
}

function isRefreshEndpoint(url: string): boolean {
  return url.includes(REFRESH_PATH);
}

/**
 * Extracts the backend error code from a {@link HttpErrorResponse}. The
 * backend's standard error envelope is `{ error, code, details? }`; the code
 * is what the interceptor switches on for terminal-state handling.
 */
function getErrorCode(error: HttpErrorResponse): string | undefined {
  const body = error.error;
  if (body && typeof body === 'object' && 'code' in body) {
    const code = (body as { code: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}
