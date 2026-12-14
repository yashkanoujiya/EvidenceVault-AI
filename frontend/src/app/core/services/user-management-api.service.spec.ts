import { TestBed } from '@angular/core/testing';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';

import {
  UserManagementApiService,
  ManagedUser,
  UserListResponse
} from './user-management-api.service';
import { environment } from '../../../environments/environment';

describe('UserManagementApiService', () => {
  let service: UserManagementApiService;
  let httpMock: HttpTestingController;
  const apiUrl = `${environment.apiBaseUrl}/users`;

  const sampleUser: ManagedUser = {
    id: 'user-1',
    email: 'inv@example.com',
    firstName: 'Inv',
    lastName: 'Estigator',
    role: 'investigator',
    isDisabled: false,
    disabledAt: null,
    disabledBy: null,
    mfaEnabled: false,
    mustChangePassword: false,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z'
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        UserManagementApiService,
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    service = TestBed.inject(UserManagementApiService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  describe('list', () => {
    it('GETs /users with no query string when filters are empty', () => {
      let result: UserListResponse | undefined;
      service.list().subscribe(r => (result = r));

      const req = httpMock.expectOne(r => r.url === apiUrl);
      expect(req.request.method).toBe('GET');
      expect(req.request.params.keys().length).toBe(0);

      const body: UserListResponse = { users: [sampleUser], total: 1, limit: 25, skip: 0 };
      req.flush(body);
      expect(result).toEqual(body);
    });

    it('GETs /users with the supplied filters serialized as query params', () => {
      service
        .list({
          role: 'admin',
          isDisabled: false,
          mfaEnabled: true,
          q: 'jane',
          limit: 50,
          skip: 25
        })
        .subscribe();

      const req = httpMock.expectOne(r => r.url === apiUrl);
      expect(req.request.method).toBe('GET');
      expect(req.request.params.get('role')).toBe('admin');
      expect(req.request.params.get('isDisabled')).toBe('false');
      expect(req.request.params.get('mfaEnabled')).toBe('true');
      expect(req.request.params.get('q')).toBe('jane');
      expect(req.request.params.get('limit')).toBe('50');
      expect(req.request.params.get('skip')).toBe('25');

      req.flush({ users: [], total: 0, limit: 50, skip: 25 });
    });

    it('omits empty q strings from the query params', () => {
      service.list({ q: '' }).subscribe();

      const req = httpMock.expectOne(r => r.url === apiUrl);
      expect(req.request.params.has('q')).toBe(false);
      req.flush({ users: [], total: 0, limit: 25, skip: 0 });
    });
  });

  describe('create', () => {
    it('POSTs the payload to /users and returns the created user + temporary password', () => {
      const payload = {
        email: 'new@example.com',
        firstName: 'New',
        lastName: 'User',
        role: 'reviewer' as const
      };

      service.create(payload).subscribe();

      const req = httpMock.expectOne(apiUrl);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual(payload);

      req.flush({ user: sampleUser, temporaryPassword: 'AbCdEfGh12345678' });
    });
  });

  describe('update', () => {
    it('PATCHes /users/:id with the supplied partial fields', () => {
      service.update('user-1', { firstName: 'Renamed' }).subscribe();

      const req = httpMock.expectOne(`${apiUrl}/user-1`);
      expect(req.request.method).toBe('PATCH');
      expect(req.request.body).toEqual({ firstName: 'Renamed' });

      req.flush({ user: { ...sampleUser, firstName: 'Renamed' } });
    });
  });

  describe('disable / enable convenience wrappers', () => {
    it('disable(id) PATCHes /users/:id with { isDisabled: true }', () => {
      service.disable('user-1').subscribe();
      const req = httpMock.expectOne(`${apiUrl}/user-1`);
      expect(req.request.method).toBe('PATCH');
      expect(req.request.body).toEqual({ isDisabled: true });
      req.flush({ user: { ...sampleUser, isDisabled: true } });
    });

    it('enable(id) PATCHes /users/:id with { isDisabled: false }', () => {
      service.enable('user-1').subscribe();
      const req = httpMock.expectOne(`${apiUrl}/user-1`);
      expect(req.request.method).toBe('PATCH');
      expect(req.request.body).toEqual({ isDisabled: false });
      req.flush({ user: sampleUser });
    });
  });

  describe('admin actions', () => {
    it('resetMfa(id) POSTs to /users/:id/mfa/reset', () => {
      service.resetMfa('user-1').subscribe();
      const req = httpMock.expectOne(`${apiUrl}/user-1/mfa/reset`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});
      req.flush({ ok: true });
    });

    it('forcePasswordReset(id) POSTs to /users/:id/force-password-reset', () => {
      service.forcePasswordReset('user-1').subscribe();
      const req = httpMock.expectOne(`${apiUrl}/user-1/force-password-reset`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});
      req.flush({ ok: true });
    });

    it('terminateSessions(id) POSTs to /users/:id/sessions/terminate and returns revoked count', () => {
      let result: { revoked: number } | undefined;
      service.terminateSessions('user-1').subscribe(r => (result = r));

      const req = httpMock.expectOne(`${apiUrl}/user-1/sessions/terminate`);
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});

      req.flush({ revoked: 4 });
      expect(result).toEqual({ revoked: 4 });
    });
  });
});
