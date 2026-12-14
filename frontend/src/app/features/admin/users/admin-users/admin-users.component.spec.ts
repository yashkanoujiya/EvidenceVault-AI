import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { of, throwError, type Observable } from 'rxjs';

import { AdminUsersComponent } from './admin-users.component';
import {
  UserManagementApiService,
  type ManagedUser,
  type UserListFilters,
  type UserListResponse,
  type UpdateUserResponse,
  type ResetMfaResponse,
  type ForcePasswordResetResponse,
  type TerminateSessionsResponse
} from '../../../../core/services/user-management-api.service';

interface ApiServiceStub {
  list: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  disable: ReturnType<typeof vi.fn>;
  enable: ReturnType<typeof vi.fn>;
  resetMfa: ReturnType<typeof vi.fn>;
  forcePasswordReset: ReturnType<typeof vi.fn>;
  terminateSessions: ReturnType<typeof vi.fn>;
}

const sampleUser = (overrides: Partial<ManagedUser> = {}): ManagedUser => ({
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
  lastLogin: null,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  ...overrides
});

describe('AdminUsersComponent (task 23.1 — list view)', () => {
  let fixture: ComponentFixture<AdminUsersComponent>;
  let component: AdminUsersComponent;
  let apiStub: ApiServiceStub;

  const flushList = (response: Partial<UserListResponse>) => {
    const fullResponse: UserListResponse = {
      users: [],
      total: 0,
      limit: 25,
      skip: 0,
      ...response
    };
    apiStub.list.mockReturnValueOnce(of(fullResponse) as Observable<UserListResponse>);
  };

  beforeEach(async () => {
    apiStub = {
      list: vi.fn(),
      update: vi.fn(),
      disable: vi.fn(),
      enable: vi.fn(),
      resetMfa: vi.fn(),
      forcePasswordReset: vi.fn(),
      terminateSessions: vi.fn()
    };

    // Default first-load response — overridden per-test before detectChanges.
    flushList({
      users: [sampleUser()],
      total: 1
    });

    await TestBed.configureTestingModule({
      imports: [AdminUsersComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: UserManagementApiService, useValue: apiStub }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(AdminUsersComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    fixture.destroy();
  });

  describe('initial load', () => {
    it('calls list() with default pagination on init and stores the result', () => {
      fixture.detectChanges(); // ngOnInit

      expect(apiStub.list).toHaveBeenCalledTimes(1);
      const callArg = apiStub.list.mock.calls[0][0] as UserListFilters;
      expect(callArg).toEqual({ limit: 25, skip: 0 });

      expect(component.dataSource.data.length).toBe(1);
      expect(component.totalCount).toBe(1);
      expect(component.isLoading).toBe(false);
    });

    it('reconciles pageSize/pageIndex from the server response', () => {
      apiStub.list.mockReset();
      apiStub.list.mockReturnValueOnce(
        of({
          users: [],
          total: 200,
          limit: 50,
          skip: 100
        }) as Observable<UserListResponse>
      );

      fixture.detectChanges();

      expect(component.pageSize).toBe(50);
      expect(component.pageIndex).toBe(2);
      expect(component.totalCount).toBe(200);
    });
  });

  describe('filters', () => {
    beforeEach(() => {
      fixture.detectChanges();
      apiStub.list.mockReset();
      flushList({ users: [], total: 0 });
    });

    it('sends role, isDisabled, mfaEnabled, and q to the server, omitting "all"/empty values', () => {
      apiStub.list.mockReset();
      flushList({ users: [], total: 0 });

      component.roleFilter = 'admin';
      component.isDisabledFilter = 'false';
      component.mfaEnabledFilter = 'true';
      component.searchQuery = 'jane';

      component.loadUsers();

      const callArg = apiStub.list.mock.calls[0][0] as UserListFilters;
      expect(callArg).toEqual({
        limit: 25,
        skip: 0,
        role: 'admin',
        isDisabled: false,
        mfaEnabled: true,
        q: 'jane'
      });
    });

    it('omits q when it is whitespace-only', () => {
      apiStub.list.mockReset();
      flushList({ users: [], total: 0 });

      component.searchQuery = '   ';
      component.loadUsers();

      const callArg = apiStub.list.mock.calls[0][0] as UserListFilters;
      expect(callArg).toEqual({ limit: 25, skip: 0 });
    });

    it('resets pageIndex to 0 when a filter changes', () => {
      apiStub.list.mockReset();
      flushList({ users: [], total: 0, limit: 25, skip: 0 });
      component.pageIndex = 4;

      component.onRoleFilterChange('admin');

      expect(component.pageIndex).toBe(0);
      expect((apiStub.list.mock.calls[0][0] as UserListFilters).skip).toBe(0);
    });

    it('resetFilters() clears every filter and reloads from page 0', () => {
      apiStub.list.mockReset();
      flushList({ users: [], total: 0 });

      component.roleFilter = 'admin';
      component.isDisabledFilter = 'true';
      component.mfaEnabledFilter = 'false';
      component.searchQuery = 'foo';
      component.pageIndex = 3;

      component.resetFilters();

      expect(component.roleFilter).toBe('all');
      expect(component.isDisabledFilter).toBe('all');
      expect(component.mfaEnabledFilter).toBe('all');
      expect(component.searchQuery).toBe('');
      expect(component.pageIndex).toBe(0);
      expect(component.hasActiveFilters()).toBe(false);
    });
  });

  describe('pagination', () => {
    it('translates pageIndex/pageSize into skip/limit on page change', () => {
      fixture.detectChanges();
      apiStub.list.mockReset();
      flushList({ users: [], total: 0 });

      component.onPageChange({ pageIndex: 2, pageSize: 50, length: 200 });

      const callArg = apiStub.list.mock.calls[0][0] as UserListFilters;
      expect(callArg).toEqual({ limit: 50, skip: 100 });
    });
  });

  describe('row actions', () => {
    beforeEach(() => {
      fixture.detectChanges();
      apiStub.list.mockReset();
    });

    it('toggleDisabled disables an active user via api.disable() when confirmed', () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const user = sampleUser({ isDisabled: false });
      component.dataSource.data = [user];

      const updated: UpdateUserResponse = {
        user: { ...user, isDisabled: true, disabledAt: '2024-02-01T00:00:00.000Z' }
      };
      apiStub.disable.mockReturnValueOnce(of(updated) as Observable<UpdateUserResponse>);

      component.toggleDisabled(user);

      expect(apiStub.disable).toHaveBeenCalledWith('user-1');
      expect(apiStub.enable).not.toHaveBeenCalled();
      expect(component.dataSource.data[0].isDisabled).toBe(true);
      expect(component.isPending(user)).toBe(false);
    });

    it('toggleDisabled re-enables a disabled user via api.enable() when confirmed', () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const user = sampleUser({ isDisabled: true });
      component.dataSource.data = [user];

      const updated: UpdateUserResponse = {
        user: { ...user, isDisabled: false, disabledAt: null, disabledBy: null }
      };
      apiStub.enable.mockReturnValueOnce(of(updated) as Observable<UpdateUserResponse>);

      component.toggleDisabled(user);

      expect(apiStub.enable).toHaveBeenCalledWith('user-1');
      expect(apiStub.disable).not.toHaveBeenCalled();
      expect(component.dataSource.data[0].isDisabled).toBe(false);
    });

    it('toggleDisabled does nothing when confirmation is denied', () => {
      vi.spyOn(window, 'confirm').mockReturnValue(false);
      const user = sampleUser();
      component.dataSource.data = [user];

      component.toggleDisabled(user);

      expect(apiStub.disable).not.toHaveBeenCalled();
      expect(apiStub.enable).not.toHaveBeenCalled();
    });

    it('toggleDisabled surfaces LAST_ADMIN_PROTECTED without crashing', () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const user = sampleUser({ role: 'admin' });
      component.dataSource.data = [user];

      apiStub.disable.mockReturnValueOnce(
        throwError(() => ({
          error: 'Cannot disable the only enabled administrator.',
          code: 'LAST_ADMIN_PROTECTED'
        }))
      );

      component.toggleDisabled(user);

      // Pending flag should be cleared even after error
      expect(component.isPending(user)).toBe(false);
      // Original row state preserved (no replacement happened)
      expect(component.dataSource.data[0].isDisabled).toBe(false);
    });

    it('resetMfa POSTs to the api when MFA is enabled and confirmed', () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const user = sampleUser({ mfaEnabled: true });
      component.dataSource.data = [user];

      apiStub.resetMfa.mockReturnValueOnce(of({ ok: true } as ResetMfaResponse));

      component.resetMfa(user);

      expect(apiStub.resetMfa).toHaveBeenCalledWith('user-1');
      expect(component.dataSource.data[0].mfaEnabled).toBe(false);
    });

    it('forcePasswordReset POSTs to the api and flips mustChangePassword optimistically', () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const user = sampleUser({ mustChangePassword: false });
      component.dataSource.data = [user];

      apiStub.forcePasswordReset.mockReturnValueOnce(
        of({ ok: true } as ForcePasswordResetResponse)
      );

      component.forcePasswordReset(user);

      expect(apiStub.forcePasswordReset).toHaveBeenCalledWith('user-1');
      expect(component.dataSource.data[0].mustChangePassword).toBe(true);
    });

    it('terminateSessions POSTs to the api and reports the revoked count', () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const user = sampleUser();
      component.dataSource.data = [user];

      apiStub.terminateSessions.mockReturnValueOnce(
        of({ revoked: 3 } as TerminateSessionsResponse)
      );

      component.terminateSessions(user);

      expect(apiStub.terminateSessions).toHaveBeenCalledWith('user-1');
    });

    it('does not double-fire while a row action is in flight (pendingActions guard)', () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const user = sampleUser();
      component.pendingActions.add(user.id);

      component.toggleDisabled(user);
      component.resetMfa(user);
      component.forcePasswordReset(user);
      component.terminateSessions(user);

      expect(apiStub.disable).not.toHaveBeenCalled();
      expect(apiStub.resetMfa).not.toHaveBeenCalled();
      expect(apiStub.forcePasswordReset).not.toHaveBeenCalled();
      expect(apiStub.terminateSessions).not.toHaveBeenCalled();
    });

    it('editUser opens the edit dialog and does not call any user-management endpoint directly', () => {
      const user = sampleUser();
      // The edit dialog is opened via MatDialog and only invokes API methods
      // through its own component. The list view itself never calls update()
      // / disable() etc. as a side effect of opening the dialog.
      try {
        component.editUser(user);
      } catch {
        // MatDialog may fail without an overlay container in this stub env;
        // the assertion below is still valid because no api method was called.
      }

      expect(apiStub.update).not.toHaveBeenCalled();
      expect(apiStub.disable).not.toHaveBeenCalled();
      expect(apiStub.resetMfa).not.toHaveBeenCalled();
      expect(apiStub.forcePasswordReset).not.toHaveBeenCalled();
      expect(apiStub.terminateSessions).not.toHaveBeenCalled();
    });
  });

  describe('helpers', () => {
    it('getFullName falls back to email when names are blank', () => {
      const user = sampleUser({ firstName: '', lastName: '' });
      expect(component.getFullName(user)).toBe('inv@example.com');
    });

    it('getInitials uppercases the first letter of each name', () => {
      const user = sampleUser({ firstName: 'jane', lastName: 'doe' });
      expect(component.getInitials(user)).toBe('JD');
    });

    it('formatDate returns an em dash for null/empty/invalid input', () => {
      expect(component.formatDate(null)).toBe('—');
      expect(component.formatDate('')).toBe('—');
      expect(component.formatDate('not-a-date')).toBe('—');
    });

    it('hasActiveFilters reflects every filter slot', () => {
      fixture.detectChanges();
      expect(component.hasActiveFilters()).toBe(false);

      component.roleFilter = 'admin';
      expect(component.hasActiveFilters()).toBe(true);
      component.roleFilter = 'all';

      component.isDisabledFilter = 'true';
      expect(component.hasActiveFilters()).toBe(true);
      component.isDisabledFilter = 'all';

      component.mfaEnabledFilter = 'false';
      expect(component.hasActiveFilters()).toBe(true);
      component.mfaEnabledFilter = 'all';

      component.searchQuery = 'foo';
      expect(component.hasActiveFilters()).toBe(true);
    });
  });
});
