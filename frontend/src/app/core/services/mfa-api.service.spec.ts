import { TestBed } from '@angular/core/testing';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';

import { MfaApiService } from './mfa-api.service';
import { environment } from '../../../environments/environment';

describe('MfaApiService', () => {
  let service: MfaApiService;
  let httpMock: HttpTestingController;
  const apiUrl = `${environment.apiBaseUrl}/auth/mfa`;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MfaApiService,
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    service = TestBed.inject(MfaApiService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('enroll() POSTs an empty body to /auth/mfa/enroll and returns the enrollment payload', () => {
    const payload = {
      provisioningUri:
        'otpauth://totp/EvidenceVault:user@example.com?secret=ABC&issuer=EvidenceVault&algorithm=SHA1&digits=6&period=30',
      secretBase32: 'ABCDEFGHIJKLMNOP',
      recoveryCodes: [
        'AAAA-BBBB',
        'CCCC-DDDD',
        'EEEE-FFFF',
        'GGGG-HHHH',
        'IIII-JJJJ',
        'KKKK-LLLL',
        'MMMM-NNNN',
        'OOOO-PPPP',
        'QQQQ-RRRR',
        'SSSS-TTTT'
      ]
    };

    let result: typeof payload | undefined;
    service.enroll().subscribe(r => (result = r));

    const req = httpMock.expectOne(`${apiUrl}/enroll`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({});

    const { provisioningUri, ...rest } = payload;
    req.flush({ ...rest, otpauthUri: provisioningUri });
    expect(result).toEqual(payload);
    expect(result?.recoveryCodes.length).toBe(10);
  });

  it('activate(code) POSTs the code to /auth/mfa/activate', () => {
    let result: { mfaEnabled: true } | undefined;
    service.activate('123456').subscribe(r => (result = r));

    const req = httpMock.expectOne(`${apiUrl}/activate`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ code: '123456' });

    req.flush({ mfaEnabled: true });
    expect(result).toEqual({ mfaEnabled: true });
  });

  it('verify(challengeToken, code) POSTs both fields to /auth/mfa/verify', () => {
    let result: { accessToken: string; refreshToken: string } | undefined;
    service.verify('challenge-jwt', '654321').subscribe(r => (result = r));

    const req = httpMock.expectOne(`${apiUrl}/verify`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ challengeToken: 'challenge-jwt', code: '654321' });

    req.flush({ accessToken: 'a', refreshToken: 'r' });
    expect(result).toEqual({ accessToken: 'a', refreshToken: 'r' });
  });

  it('disable(code) POSTs the code to /auth/mfa/disable', () => {
    let result: { ok: true } | undefined;
    service.disable('111111').subscribe(r => (result = r));

    const req = httpMock.expectOne(`${apiUrl}/disable`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ code: '111111' });

    req.flush({ ok: true });
    expect(result).toEqual({ ok: true });
  });
});
