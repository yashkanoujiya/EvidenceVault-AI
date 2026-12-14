import { TestBed } from '@angular/core/testing';
import {
  HttpClient,
  HttpErrorResponse,
  provideHttpClient,
  withInterceptors
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { Router } from '@angular/router';

import { authInterceptor } from './auth.interceptor';
import { AuthService } from '../services/auth.service';
import { environment } from '../../../environments/environment';

const ACCESS_TOKEN_KEY = 'ev_access_token';
const REFRESH_TOKEN_KEY = 'ev_refresh_token';

describe('authInterceptor — session termination branches', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let auth: AuthService;
  let navigateSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    navigateSpy = vi.fn().mockResolvedValue(true);

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: Router, useValue: { navigate: navigateSpy } }
      ]
    });

    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
    auth = TestBed.inject(AuthService);
    localStorage.clear();
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('clears local-storage tokens and navigates to ?reason=revoked on 401 from /auth/refresh', () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'old-access');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'old-refresh');

    let captured: HttpErrorResponse | undefined;
    auth.refreshToken().subscribe({
      next: () => {},
      error: err => (captured = err as HttpErrorResponse)
    });

    const req = httpMock.expectOne(`${environment.apiBaseUrl}/auth/refresh`);
    expect(req.request.method).toBe('POST');
    req.flush(
      { error: 'Session revoked', code: 'SESSION_REVOKED' },
      { status: 401, statusText: 'Unauthorized' }
    );

    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
    expect(navigateSpy).toHaveBeenCalledWith(['/auth/session-terminated'], {
      queryParams: { reason: 'revoked' }
    });
    expect(captured?.status).toBe(401);
  });

  it('clears tokens and navigates to ?reason=forced_logout on 401 with code ACCOUNT_DISABLED', () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'access');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'refresh');

    let captured: HttpErrorResponse | undefined;
    http.get('/api/protected').subscribe({
      next: () => {},
      error: err => (captured = err as HttpErrorResponse)
    });

    const req = httpMock.expectOne('/api/protected');
    expect(req.request.headers.get('Authorization')).toBe('Bearer access');
    req.flush(
      { error: 'Account disabled', code: 'ACCOUNT_DISABLED' },
      { status: 401, statusText: 'Unauthorized' }
    );

    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
    expect(navigateSpy).toHaveBeenCalledWith(['/auth/session-terminated'], {
      queryParams: { reason: 'forced_logout' }
    });
    expect(captured?.status).toBe(401);
  });

  it('does not navigate or clear tokens when ACCOUNT_DISABLED arrives with a non-401 status', () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'access');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'refresh');

    http.get('/api/something').subscribe({ next: () => {}, error: () => {} });

    const req = httpMock.expectOne('/api/something');
    req.flush(
      { error: 'Forbidden', code: 'ACCOUNT_DISABLED' },
      { status: 403, statusText: 'Forbidden' }
    );

    expect(navigateSpy).not.toHaveBeenCalled();
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe('access');
    expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBe('refresh');
  });
});
