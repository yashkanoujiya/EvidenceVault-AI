import { Injectable, inject, signal } from '@angular/core';
import { Observable, Subscription, EMPTY } from 'rxjs';
import { catchError, finalize, tap, timeout } from 'rxjs/operators';
import { ApiService, ApiError } from './api.service';
import { AuthService } from './auth.service';
import { NotificationListItem } from './types';

export type { NotificationListItem } from './types';

interface NotificationListResponse {
  notifications: NotificationListItem[];
}

interface UnreadCountResponse {
  unreadCount: number;
}

/**
 * NotificationService — backs the notification bell + panel.
 *
 *   - Polls /api/notifications/unread-count every 30–60 s (jittered) while the
 *     user is authenticated. Single-flight via inFlightRefresh.
 *   - Initial fetch on auth complete with 1000ms timeout; failure leaves
 *     unreadCount at 0 and retries on the next tick (Requirement 6.1, 6.8).
 *   - markAsRead decrements unreadCount by 1 only when the prior client-side
 *     readAt was null (Requirement 7.8).
 *   - markAllAsRead resets unreadCount to 0 and stamps readAt on every
 *     previously-unread item within 500 ms (Requirement 7.7).
 *   - Logout clears all state and stops the timer (Requirement 6.7).
 */
@Injectable({ providedIn: 'root' })
export class NotificationService {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);

  /** Current unread notification count for the authenticated user */
  readonly unreadCount = signal(0);

  /** Most recently fetched list of notifications */
  readonly recentNotifications = signal<NotificationListItem[]>([]);

  /** True while a refreshList call is in flight */
  readonly loading = signal(false);

  /** Last error from refreshList, null when the last call succeeded */
  readonly listError = signal<ApiError | null>(null);

  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlightRefresh = false;
  private authSubscription: Subscription | null = null;

  constructor() {
    this.authSubscription = this.auth.currentUser$.subscribe(user => {
      if (user) {
        this.start();
      } else {
        this.stop();
      }
    });
  }

  /**
   * Start polling. Invoked when authService.currentUser$ emits a non-null user.
   * Performs the initial unread-count fetch with a 1000ms timeout, then
   * schedules recursive polling.
   */
  start(): void {
    this.stop();
    this.unreadCount.set(0);
    this.refreshUnreadCountInternal(1000);
    this.scheduleNext();
  }

  /**
   * Stop polling and clear all state. Invoked on logout.
   */
  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.unreadCount.set(0);
    this.recentNotifications.set([]);
    this.listError.set(null);
    this.loading.set(false);
    this.inFlightRefresh = false;
  }

  /**
   * Schedule the next unread-count poll with jitter in [30s, 60s].
   * Uses recursive setTimeout so each tick gets an independent jitter value.
   */
  private scheduleNext(): void {
    if (this.timer) clearTimeout(this.timer);
    const delay = 30000 + Math.floor(Math.random() * 30001);
    this.timer = setTimeout(() => {
      this.refreshUnreadCountInternal();
      this.scheduleNext();
    }, delay);
  }

  /**
   * Refresh the unread count from the backend.
   * Guarded by inFlightRefresh to ensure at most one request at a time.
   * On success, replaces unreadCount; on failure, retains the last value.
   */
  refreshUnreadCount(): void {
    this.refreshUnreadCountInternal();
  }

  /**
   * Internal implementation that optionally applies a timeout to the request.
   * The initial fetch uses 1000ms timeout per Requirement 6.1/6.8.
   */
  private refreshUnreadCountInternal(timeoutMs?: number): void {
    if (this.inFlightRefresh) return;
    this.inFlightRefresh = true;

    let request$ = this.api.get<UnreadCountResponse>('/notifications/unread-count');

    if (timeoutMs) {
      request$ = request$.pipe(timeout(timeoutMs));
    }

    request$
      .pipe(
        catchError(() => EMPTY),
        finalize(() => {
          this.inFlightRefresh = false;
        })
      )
      .subscribe(res => {
        if (res && typeof res.unreadCount === 'number') {
          this.unreadCount.set(res.unreadCount);
        }
      });
  }

  /**
   * Fetch the notification list from the backend.
   * Sets loading=true, clears listError. On success, writes recentNotifications.
   * On error, sets listError.
   */
  refreshList(limit = 20): void {
    this.loading.set(true);
    this.listError.set(null);
    this.api
      .get<NotificationListResponse>('/notifications', { limit })
      .pipe(
        catchError((err: ApiError) => {
          this.listError.set(err);
          this.loading.set(false);
          return EMPTY;
        })
      )
      .subscribe(res => {
        if (res && Array.isArray(res.notifications)) {
          this.recentNotifications.set(res.notifications);
        }
        this.loading.set(false);
      });
  }

  /**
   * Mark a single notification as read.
   * On success: replaces the item in recentNotifications with the server response
   * and decrements unreadCount by 1 if the prior client-side readAt was null.
   *
   * @param id The notification ID to mark as read
   */
  markAsRead(id: string): Observable<NotificationListItem> {
    const currentList = this.recentNotifications();
    const existingItem = currentList.find(n => n.id === id);
    const wasUnread = existingItem ? existingItem.readAt == null : true;

    return this.api.post<NotificationListItem>(`/notifications/${id}/read`).pipe(
      tap(updated => {
        this.recentNotifications.update(list =>
          list.map(n => (n.id === updated.id ? updated : n))
        );
        if (wasUnread && this.unreadCount() > 0) {
          this.unreadCount.update(n => Math.max(0, n - 1));
        }
      })
    );
  }

  /**
   * Mark all unread notifications as read.
   * On success: sets unreadCount to 0 and stamps readAt on every previously-unread
   * item in recentNotifications using the current timestamp.
   */
  markAllAsRead(): Observable<{ updated: number }> {
    const now = new Date().toISOString();
    return this.api
      .post<{ updated: number }>('/notifications/read-all', {})
      .pipe(
        tap(() => {
          this.unreadCount.set(0);
          this.recentNotifications.update(list =>
            list.map(n => (n.readAt ? n : { ...n, readAt: now }))
          );
        })
      );
  }
}
