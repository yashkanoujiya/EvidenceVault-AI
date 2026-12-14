import { TestBed } from '@angular/core/testing';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';

import {
  AuthService,
  isMfaChallenge,
  LoginResponse,
  MfaChallenge
} from './auth.service';
import { environment } from '../../../environments/environment';

describe('AuthService (extended endpoints)', () => {
  let service: AuthService;
  let httpMock: HttpTestingController;
  const apiUrl = `${environment.apiBaseUrl}/auth`;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        AuthService,
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    service = TestBed.inject(AuthService);
    httpMock = TestBed.inject(HttpTestingController);
    localStorage.clear();
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  describe('forgotPassword', () => {
    it('POSTs the email to /auth/forgot-password and returns the ack body', () => {
      let result: { ok: true } | undefined;
      service.forgotPassword('user@example.com').subscribe(r => (result = r));

      const req = httpMock.expectOne(`${apiUrl}/forgot-password`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ email: 'user@example.com' });

      req.flush({ ok: true });
      expect(result).toEqual({ ok: true });
    });
  });

  describe('resetPassword', () => {
    it('POSTs token + newPassword to /auth/reset-password', () => {
      let result: { ok: true } | undefined;
      service.resetPassword('raw-token', 'newSecret123').subscribe(r => (result = r));

      const req = httpMock.expectOne(`${apiUrl}/reset-password`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ token: 'raw-token', newPassword: 'newSecret123' });

      req.flush({ ok: true });
      expect(result).toEqual({ ok: true });
    });
  });

  describe('mfaVerify', () => {
    it('POSTs challengeToken + code to /auth/mfa/verify and stores tokens on success', () => {
      const tokens = {
        accessToken: 'access-token',
        refreshToken: 'refresh-token'
      };

      service.mfaVerify('challenge-jwt', '123456').subscribe();

      const req = httpMock.expectOne(`${apiUrl}/mfa/verify`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ challengeToken: 'challenge-jwt', code: '123456' });

      req.flush(tokens);

      expect(localStorage.getItem('ev_access_token')).toBe('access-token');
      expect(localStorage.getItem('ev_refresh_token')).toBe('refresh-token');
      expect(service.getPendingMfaChallengeToken()).toBeNull();
    });
  });

  describe('logoutAll', () => {
    it('POSTs to /auth/logout-all and clears tokens on success', () => {
      localStorage.setItem('ev_access_token', 'a');
      localStorage.setItem('ev_refresh_token', 'r');

      let result: { revoked: number } | undefined;
      service.logoutAll().subscribe(r => (result = r));

      const req = httpMock.expectOne(`${apiUrl}/logout-all`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});

      req.flush({ revoked: 3 });

      expect(result).toEqual({ revoked: 3 });
      expect(localStorage.getItem('ev_access_token')).toBeNull();
      expect(localStorage.getItem('ev_refresh_token')).toBeNull();
    });
  });

  describe('changePassword', () => {
    it('POSTs current + new passwords to /auth/change-password', () => {
      let result: { ok: true } | undefined;
      service.changePassword('old', 'newSecret123').subscribe(r => (result = r));

      const req = httpMock.expectOne(`${apiUrl}/change-password`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({
        currentPassword: 'old',
        newPassword: 'newSecret123'
      });

      req.flush({ ok: true });
      expect(result).toEqual({ ok: true });
    });
  });

  describe('login flow with MFA', () => {
    it('captures the challengeToken in memory when login returns mfaRequired:true', () => {
      service.login({ email: 'user@example.com', password: 'pw' }).subscribe();

      const req = httpMock.expectOne(`${apiUrl}/login`);
      const challenge: MfaChallenge = {
        mfaRequired: true,
        challengeToken: 'short-lived-jwt'
      };
      req.flush(challenge);

      expect(service.getPendingMfaChallengeToken()).toBe('short-lived-jwt');
      // No tokens should be stored when MFA is required.
      expect(localStorage.getItem('ev_access_token')).toBeNull();
      expect(localStorage.getItem('ev_refresh_token')).toBeNull();
    });

    it('clearPendingMfaChallengeToken resets the in-memory challenge', () => {
      service.login({ email: 'user@example.com', password: 'pw' }).subscribe();
      const req = httpMock.expectOne(`${apiUrl}/login`);
      req.flush({ mfaRequired: true, challengeToken: 'jwt' });

      expect(service.getPendingMfaChallengeToken()).toBe('jwt');
      service.clearPendingMfaChallengeToken();
      expect(service.getPendingMfaChallengeToken()).toBeNull();
    });

    it('isMfaChallenge type guard distinguishes the two response shapes', () => {
      const challenge: LoginResponse = { mfaRequired: true, challengeToken: 'x' };
      const tokens: LoginResponse = { accessToken: 'a', refreshToken: 'r' };
      expect(isMfaChallenge(challenge)).toBe(true);
      expect(isMfaChallenge(tokens)).toBe(false);
    });
  });
});
