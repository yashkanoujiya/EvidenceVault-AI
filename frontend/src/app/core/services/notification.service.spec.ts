import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, throwError, NEVER, Subject } from 'rxjs';
import { NotificationService } from './notification.service';
import { ApiService } from './api.service';
import { AuthService } from './auth.service';
import { NotificationListItem } from './types';

describe('NotificationService', () => {
  let service: NotificationService;
  let apiGet: ReturnType<typeof vi.fn>;
  let apiPost: ReturnType<typeof vi.fn>;
  let currentUser$: BehaviorSubject<{ id: string } | null>;

  beforeEach(() => {
    vi.useFakeTimers();
    apiGet = vi.fn().mockReturnValue(NEVER);
    apiPost = vi.fn().mockReturnValue(NEVER);
    currentUser$ = new BehaviorSubject<{ id: string } | null>(null);

    TestBed.configureTestingModule({
      providers: [
        NotificationService,
        { provide: ApiService, useValue: { get: apiGet, post: apiPost } },
        { provide: AuthService, useValue: { currentUser$ } },
      ],
    });

    service = TestBed.inject(NotificationService);
  });

  afterEach(() => {
    service.stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('polling jitter intervals [30s, 60s] (Requirement 6.6)', () => {
    it('should schedule next poll with delay >= 30000ms (Math.random=0 → 30s)', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      apiGet.mockReturnValue(of({ unreadCount: 0 }));

      currentUser$.next({ id: 'user1' });

      // With Math.random()=0, delay = 30000 + floor(0 * 30001) = 30000
      apiGet.mockClear();
      vi.advanceTimersByTime(29999);
      expect(apiGet).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1); // at 30000ms
      expect(apiGet).toHaveBeenCalledWith('/notifications/unread-count');
    });

    it('should schedule next poll with delay <= 60000ms (Math.random≈1 → 60s)', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.99999);
      apiGet.mockReturnValue(of({ unreadCount: 0 }));

      currentUser$.next({ id: 'user1' });

      // With Math.random()=0.99999, delay = 30000 + floor(0.99999 * 30001) = 30000 + 30000 = 60000
      apiGet.mockClear();
      vi.advanceTimersByTime(59999);
      expect(apiGet).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1); // at 60000ms
      expect(apiGet).toHaveBeenCalledWith('/notifications/unread-count');
    });

    it('should use random jitter for interval (Math.random=0.5 → 45s)', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      apiGet.mockReturnValue(of({ unreadCount: 0 }));

      currentUser$.next({ id: 'user1' });

      // With Math.random()=0.5, delay = 30000 + floor(0.5 * 30001) = 30000 + 15000 = 45000
      apiGet.mockClear();
      vi.advanceTimersByTime(44999);
      expect(apiGet).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1); // at 45000ms
      expect(apiGet).toHaveBeenCalledWith('/notifications/unread-count');
    });
  });

  describe('markAsRead decrement (Requirement 7.8)', () => {
    it('should decrement unreadCount by 1 when marking an unread item as read', () => {
      apiGet.mockReturnValue(of({ unreadCount: 5 }));
      currentUser$.next({ id: 'user1' });

      expect(service.unreadCount()).toBe(5);

      const updatedItem: NotificationListItem = {
        id: 'n1',
        title: 'Test',
        body: 'Body',
        route: '/test',
        createdAt: '2024-01-01T00:00:00Z',
        readAt: '2024-01-02T00:00:00Z',
      };
      apiPost.mockReturnValue(of(updatedItem));

      // Set up recentNotifications with an unread item
      service.recentNotifications.set([
        { id: 'n1', title: 'Test', body: 'Body', route: '/test', createdAt: '2024-01-01T00:00:00Z', readAt: null },
      ]);

      service.markAsRead('n1').subscribe();

      expect(service.unreadCount()).toBe(4);
    });

    it('should NOT decrement unreadCount when marking an already-read item', () => {
      apiGet.mockReturnValue(of({ unreadCount: 5 }));
      currentUser$.next({ id: 'user1' });

      expect(service.unreadCount()).toBe(5);

      const updatedItem: NotificationListItem = {
        id: 'n2',
        title: 'Test',
        body: 'Body',
        route: '/test',
        createdAt: '2024-01-01T00:00:00Z',
        readAt: '2024-01-01T12:00:00Z',
      };
      apiPost.mockReturnValue(of(updatedItem));

      // Set up recentNotifications with an already-read item
      service.recentNotifications.set([
        { id: 'n2', title: 'Test', body: 'Body', route: '/test', createdAt: '2024-01-01T00:00:00Z', readAt: '2024-01-01T10:00:00Z' },
      ]);

      service.markAsRead('n2').subscribe();

      expect(service.unreadCount()).toBe(5);
    });
  });

  describe('markAllAsRead resets unreadCount to 0 (Requirement 7.7)', () => {
    it('should set unreadCount to 0 within 500ms after markAllAsRead succeeds', () => {
      apiGet.mockReturnValue(of({ unreadCount: 10 }));
      currentUser$.next({ id: 'user1' });

      expect(service.unreadCount()).toBe(10);

      apiPost.mockReturnValue(of({ updated: 10 }));
      service.markAllAsRead().subscribe();

      // Must be 0 within 500ms
      vi.advanceTimersByTime(500);
      expect(service.unreadCount()).toBe(0);
    });

    it('should stamp readAt on all previously-unread items in recentNotifications', () => {
      apiGet.mockReturnValue(of({ unreadCount: 2 }));
      currentUser$.next({ id: 'user1' });

      service.recentNotifications.set([
        { id: 'n1', title: 'A', body: 'B', route: null, createdAt: '2024-01-01T00:00:00Z', readAt: null },
        { id: 'n2', title: 'C', body: 'D', route: '/x', createdAt: '2024-01-02T00:00:00Z', readAt: '2024-01-02T12:00:00Z' },
        { id: 'n3', title: 'E', body: 'F', route: null, createdAt: '2024-01-03T00:00:00Z', readAt: null },
      ]);

      apiPost.mockReturnValue(of({ updated: 2 }));
      service.markAllAsRead().subscribe();

      const list = service.recentNotifications();
      expect(list[0].readAt).not.toBeNull(); // was unread, now read
      expect(list[1].readAt).toBe('2024-01-02T12:00:00Z'); // already read, unchanged
      expect(list[2].readAt).not.toBeNull(); // was unread, now read
    });
  });

  describe('initial fetch failure retains unreadCount at 0 (Requirement 6.8)', () => {
    it('should retain unreadCount at 0 when initial fetch fails', () => {
      apiGet.mockReturnValue(throwError(() => ({ error: 'timeout', code: 'TIMEOUT' })));
      currentUser$.next({ id: 'user1' });

      expect(service.unreadCount()).toBe(0);
    });

    it('should retain unreadCount at 0 when initial fetch times out (>1000ms)', () => {
      // Return NEVER so the timeout operator in the service triggers
      apiGet.mockReturnValue(NEVER);
      currentUser$.next({ id: 'user1' });

      // The service applies a 1000ms timeout to the initial fetch
      vi.advanceTimersByTime(1001);

      expect(service.unreadCount()).toBe(0);
    });
  });

  describe('logout teardown (Requirement 6.7)', () => {
    it('should stop polling and reset unreadCount to 0 when user logs out', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      apiGet.mockReturnValue(of({ unreadCount: 3 }));
      currentUser$.next({ id: 'user1' });

      expect(service.unreadCount()).toBe(3);

      // Simulate logout
      currentUser$.next(null);

      // unreadCount should be reset to 0
      expect(service.unreadCount()).toBe(0);

      // No more polling should happen
      apiGet.mockClear();
      vi.advanceTimersByTime(60000);
      expect(apiGet).not.toHaveBeenCalled();
    });

    it('should reset recentNotifications on logout', () => {
      apiGet.mockReturnValue(of({ unreadCount: 1 }));
      currentUser$.next({ id: 'user1' });

      service.recentNotifications.set([
        { id: 'n1', title: 'A', body: 'B', route: null, createdAt: '2024-01-01T00:00:00Z', readAt: null },
      ]);

      currentUser$.next(null);

      expect(service.recentNotifications()).toEqual([]);
    });

    it('should reset listError and loading on logout', () => {
      apiGet.mockReturnValue(of({ unreadCount: 1 }));
      currentUser$.next({ id: 'user1' });

      currentUser$.next(null);

      expect(service.listError()).toBeNull();
      expect(service.loading()).toBe(false);
    });
  });

  describe('poll failure retains last known unreadCount (Requirement 6.9)', () => {
    it('should keep last successful unreadCount when a subsequent poll fails', () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);

      // Initial fetch succeeds
      apiGet.mockReturnValue(of({ unreadCount: 7 }));
      currentUser$.next({ id: 'user1' });

      expect(service.unreadCount()).toBe(7);

      // Next poll fails
      apiGet.mockReturnValue(throwError(() => ({ error: 'fail', code: 'HTTP_500' })));
      vi.advanceTimersByTime(30000);

      // Should retain the last known value
      expect(service.unreadCount()).toBe(7);
    });
  });

  describe('single in-flight refresh guard (Requirement 6.6)', () => {
    it('should not issue a second refresh while one is in flight', () => {
      const subject = new Subject<{ unreadCount: number }>();
      apiGet.mockReturnValue(subject.asObservable());

      currentUser$.next({ id: 'user1' });

      // First call is in flight (the initial fetch)
      expect(apiGet).toHaveBeenCalledTimes(1);

      // Manually invoke refreshUnreadCount while in-flight
      service.refreshUnreadCount();

      // Should still be just 1 call (the guard prevented the second)
      expect(apiGet).toHaveBeenCalledTimes(1);

      // Complete the first request
      subject.next({ unreadCount: 3 });
      subject.complete();

      expect(service.unreadCount()).toBe(3);
    });
  });
});
