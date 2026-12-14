import { TestBed } from '@angular/core/testing';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';

import { AdminTeamsService } from './admin-teams.service';
import { environment } from '../../../../../environments/environment';

describe('AdminTeamsService', () => {
  let service: AdminTeamsService;
  let httpMock: HttpTestingController;
  const apiUrl = `${environment.apiBaseUrl}/investigations`;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        AdminTeamsService,
        provideHttpClient(),
        provideHttpClientTesting()
      ]
    });
    service = TestBed.inject(AdminTeamsService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('should list investigations via GET /investigations', () => {
    let received: unknown = null;
    service.listInvestigations().subscribe(res => (received = res));

    const req = httpMock.expectOne(apiUrl);
    expect(req.request.method).toBe('GET');
    req.flush([{ _id: 'inv1', title: 'Case 1', teamMembers: [] }]);

    expect(Array.isArray(received)).toBe(true);
  });

  it('should add a team member via POST /investigations/:id/team with action=add', () => {
    service.addMember('inv1', 'user-2', 'investigator').subscribe();

    const req = httpMock.expectOne(`${apiUrl}/inv1/team`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      userId: 'user-2',
      action: 'add',
      role: 'investigator'
    });
    req.flush({ success: true });
  });

  it('should default the role to "investigator" when none is supplied', () => {
    service.addMember('inv1', 'user-2').subscribe();

    const req = httpMock.expectOne(`${apiUrl}/inv1/team`);
    expect(req.request.body).toEqual({
      userId: 'user-2',
      action: 'add',
      role: 'investigator'
    });
    req.flush({ success: true });
  });

  it('should remove a team member via POST /investigations/:id/team with action=remove', () => {
    service.removeMember('inv1', 'user-2').subscribe();

    const req = httpMock.expectOne(`${apiUrl}/inv1/team`);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      userId: 'user-2',
      action: 'remove'
    });
    req.flush({ success: true });
  });

  it('should propagate API errors to subscribers', () => {
    let receivedError: { code?: string; error?: string } | null = null;
    service.removeMember('inv1', 'creator').subscribe({
      next: () => fail('should error'),
      error: (err) => (receivedError = err)
    });

    const req = httpMock.expectOne(`${apiUrl}/inv1/team`);
    req.flush(
      { error: 'Cannot remove the investigation creator from the team', code: 'CONFLICT' },
      { status: 409, statusText: 'Conflict' }
    );

    expect(receivedError).toBeTruthy();
    expect((receivedError as unknown as { code: string }).code).toBe('CONFLICT');
  });
});
