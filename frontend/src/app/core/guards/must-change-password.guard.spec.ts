import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  Router,
  RouterStateSnapshot,
  UrlTree
} from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';

import { mustChangePasswordGuard } from './must-change-password.guard';
import { AuthService } from '../services/auth.service';

/**
 * Minimal helper that builds a JWT-shaped string with a base64-encoded body
 * carrying the supplied claims. Header and signature are fixed placeholders;
 * the guard only inspects the payload.
 */
function makeToken(claims: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = btoa(JSON.stringify(claims));
  return `${header}.${body}.signature`;
}

const ACCESS_TOKEN_KEY = 'ev_access_token';

describe('mustChangePasswordGuard', () => {
  const dummyRoute = {} as ActivatedRouteSnapshot;
  const dummyState = {} as RouterStateSnapshot;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()]
    });
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  function runGuard(): boolean | UrlTree {
    return TestBed.runInInjectionContext(() =>
      mustChangePasswordGuard(dummyRoute, dummyState) as boolean | UrlTree
    );
  }

  it('allows navigation when no access token is present', () => {
    const result = runGuard();
    expect(result).toBe(true);
  });

  it('allows navigation when the token has no mustChangePassword claim', () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, makeToken({ sub: 'u1', role: 'investigator' }));
    expect(runGuard()).toBe(true);
  });

  it('allows navigation when mustChangePassword is false', () => {
    localStorage.setItem(
      ACCESS_TOKEN_KEY,
      makeToken({ sub: 'u1', mustChangePassword: false })
    );
    expect(runGuard()).toBe(true);
  });

  it('redirects to /auth/change-password when mustChangePassword is true', () => {
    localStorage.setItem(
      ACCESS_TOKEN_KEY,
      makeToken({ sub: 'u1', mustChangePassword: true })
    );

    const result = runGuard();
    const router = TestBed.inject(Router);
    const expected = router.createUrlTree(['/auth/change-password']);

    expect(result).toBeInstanceOf(UrlTree);
    expect((result as UrlTree).toString()).toBe(expected.toString());
  });

  it('allows navigation when already on /auth/change-password even with claim true', () => {
    localStorage.setItem(
      ACCESS_TOKEN_KEY,
      makeToken({ sub: 'u1', mustChangePassword: true })
    );
    const router = TestBed.inject(Router);
    Object.defineProperty(router, 'url', {
      get: () => '/auth/change-password'
    });

    expect(runGuard()).toBe(true);
  });

  it('treats a malformed token as "no claim" and allows navigation', () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'not.a.valid.jwt.value');
    expect(runGuard()).toBe(true);
  });

  it('treats a token with non-JSON payload as "no claim"', () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'aaa.bbb.ccc');
    expect(runGuard()).toBe(true);
  });

  it('treats a non-true value (e.g. truthy string) as "no claim"', () => {
    // The guard requires strict === true to avoid forcing a flow on coerced values.
    localStorage.setItem(
      ACCESS_TOKEN_KEY,
      makeToken({ sub: 'u1', mustChangePassword: 'yes' })
    );
    expect(runGuard()).toBe(true);
  });
});
