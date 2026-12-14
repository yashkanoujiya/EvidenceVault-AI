import { TestBed } from '@angular/core/testing';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';

import { PasswordRecoveryApiService } from './password-recovery-api.service';
import { environment } from '../../../environments/environment';

describe('PasswordRecoveryApiService', () => {
  let service: PasswordRecoveryApiService;
  let httpMock: HttpTestingController;
  const apiUrl = `${environment.apiBaseUrl}/auth`;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        PasswordRecoveryApiService,
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    service = TestBed.inject(PasswordRecoveryApiService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('forgot(email) POSTs the email to /auth/forgot-password', () => {
    let result: { ok: true } | undefined;
    service.forgot('user@example.com').subscribe(r => (result = r));

    const req = httpMock.expectOne(`${apiUrl}/forgot-password`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ email: 'user@example.com' });

    req.flush({ ok: true });
    expect(result).toEqual({ ok: true });
  });

  it('reset(token, newPassword) POSTs both fields to /auth/reset-password', () => {
    let result: { ok: true } | undefined;
    service.reset('raw-token', 'newSecret123').subscribe(r => (result = r));

    const req = httpMock.expectOne(`${apiUrl}/reset-password`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ token: 'raw-token', newPassword: 'newSecret123' });

    req.flush({ ok: true });
    expect(result).toEqual({ ok: true });
  });
});
