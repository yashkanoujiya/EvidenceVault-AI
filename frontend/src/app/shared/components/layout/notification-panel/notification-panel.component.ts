import {
  Component, ChangeDetectionStrategy, inject,
  output, OnInit, AfterViewInit, ElementRef, ViewChild, OnDestroy
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { A11yModule, FocusTrapFactory, FocusTrap } from '@angular/cdk/a11y';
import { NotificationService } from '../../../../core/services/notification.service';
import { NotificationListItem } from '../../../../core/services/types';
import { NotificationToastService } from '../../../components/notification-toast/notification-toast.service';
import { RelativeTimePipe } from '../../../pipes/relative-time.pipe';

/**
 * NotificationPanelComponent — standalone panel rendered when the notification
 * bell is toggled open. Shows recent notifications with loading/error/empty
 * states, supports mark-as-read and mark-all-as-read, and manages focus trap.
 *
 * Requirements: 7.3, 7.4, 7.5, 7.6, 7.7, 7.9, 7.10, 7.11, 7.12, 7.13, 10.4, 10.7, 10.11, 11.4
 */
@Component({
  selector: 'app-notification-panel',
  standalone: true,
  imports: [CommonModule, A11yModule, RelativeTimePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      #panelContainer
      class="notification-panel"
      role="dialog"
      aria-label="Notifications"
      (keydown.escape)="onEscape($event)"
    >
      <div class="notification-panel-header">
        <h4 id="notification-panel-title">Operations Feed</h4>
        @if (unreadCount() > 0 && !loading() && !error()) {
          <button
            type="button"
            class="notification-mark-all"
            (click)="onMarkAllAsRead()"
            aria-label="Mark all notifications as read"
          >Mark all read</button>
        }
      </div>
      <div class="notification-panel-body">
        @if (loading()) {
          <div class="notification-empty" role="status" aria-live="polite">
            <span class="material-symbols-outlined">hourglass_empty</span>
            <p>Loading notifications…</p>
          </div>
        } @else if (error()) {
          <div class="notification-empty" role="alert">
            <span class="material-symbols-outlined">error</span>
            <p>Couldn't load notifications.</p>
            <button
              type="button"
              class="notification-mark-all"
              (click)="onRetry()"
              aria-label="Retry loading notifications"
            >Retry</button>
          </div>
        } @else if (notifications().length === 0) {
          <div class="notification-empty">
            <span class="material-symbols-outlined">notifications_off</span>
            <p>No recent system alerts</p>
          </div>
        } @else {
          @for (n of notifications(); track n.id) {
            <button
              type="button"
              class="notification-item"
              [class.unread]="!n.readAt"
              [attr.aria-label]="getItemAriaLabel(n)"
              (click)="onItemClick(n)"
            >
              @if (!n.readAt) {
                <span class="notification-unread-dot" aria-hidden="true"></span>
              }
              <div class="notification-item-content">
                <p class="notification-item-title">{{ truncateTitle(n.title) }}</p>
                @if (n.body) {
                  <p class="notification-item-body">{{ truncateBody(n.body) }}</p>
                }
                <p class="notification-item-timestamp">{{ n.createdAt | relativeTime }}</p>
              </div>
            </button>
          }
        }
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      position: absolute;
      top: calc(100% + 10px);
      right: 0;
      z-index: 60;
      animation: panel-in 150ms ease-out;
    }

    @keyframes panel-in {
      from { opacity: 0; transform: translateY(-4px); }
      to   { opacity: 1; transform: translateY(0); }
    }

    .notification-panel {
      width: 380px;
      max-height: 480px;
      background: rgba(38, 43, 42, 0.95);
      backdrop-filter: blur(20px);
      border: 1px solid var(--ev-border-subtle, rgba(62, 73, 71, 0.5));
      border-radius: 6px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .notification-panel-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 16px;
      background: rgba(49, 54, 53, 0.3);
      border-bottom: 1px solid var(--ev-border-subtle, rgba(62, 73, 71, 0.4));

      h4 {
        margin: 0;
        font-family: 'Inter', sans-serif;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--ev-text-primary, #e0e3e1);
      }
    }

    .notification-mark-all {
      background: none;
      border: none;
      font-family: 'JetBrains Mono', monospace;
      font-size: 10px;
      color: var(--ev-accent-primary, #80d5cb);
      cursor: pointer;

      &:hover { text-decoration: underline; }
      &:focus-visible {
        outline: 2px solid var(--ev-accent-primary, #80d5cb);
        outline-offset: 2px;
        border-radius: 2px;
      }
    }

    .notification-panel-body {
      flex: 1;
      overflow-y: auto;
      padding: 4px 0;
    }

    .notification-item {
      position: relative;
      width: 100%;
      display: flex;
      gap: 12px;
      align-items: flex-start;
      padding: 14px 16px;
      border: none;
      background: transparent;
      text-align: left;
      cursor: pointer;
      border-bottom: 1px solid rgba(62, 73, 71, 0.2);
      color: inherit;
      transition: background var(--ev-duration-fast, 150ms) var(--ev-easing-default, ease);

      &:hover { background: rgba(128, 213, 203, 0.06); }

      &.unread {
        background: rgba(128, 213, 203, 0.04);
        border-left: 3px solid var(--ev-accent-primary, #80d5cb);
      }

      &:not(.unread) {
        opacity: 0.78;
        border-left: 3px solid transparent;
      }

      &:focus-visible {
        outline: 2px solid var(--ev-accent-primary, #80d5cb);
        outline-offset: -2px;
        border-radius: 2px;
      }
    }

    .notification-unread-dot {
      position: absolute;
      left: 6px;
      top: 50%;
      transform: translateY(-50%);
      width: 6px;
      height: 6px;
      background: var(--ev-accent-primary, #80d5cb);
      border-radius: 50%;
      box-shadow: 0 0 6px rgba(128, 213, 203, 0.8);
    }

    .notification-item-content {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      flex: 1;
    }

    .notification-item-title {
      margin: 0;
      font-family: 'Inter', sans-serif;
      font-size: 13px;
      font-weight: 500;
      color: var(--ev-text-primary, #e0e3e1);
      line-height: 1.3;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .notification-item-body {
      margin: 0;
      font-size: 11px;
      color: var(--ev-text-secondary, #bdc9c6);
      line-height: 1.4;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .notification-item-timestamp {
      margin: 4px 0 0;
      font-family: 'JetBrains Mono', monospace;
      font-size: 10px;
      color: rgba(128, 213, 203, 0.7);
    }

    .notification-empty {
      padding: 36px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      opacity: 0.4;

      .material-symbols-outlined { font-size: 32px; }
      p { margin: 0; font-family: 'JetBrains Mono', monospace; font-size: 11px; }
    }

    /* Mobile: full-width anchored below header */
    @media (max-width: 768px) {
      :host {
        position: fixed;
        top: 56px;
        left: 0;
        right: 0;
        width: 100%;
      }

      .notification-panel {
        width: 100%;
        max-height: calc(100vh - 56px);
        border-radius: 0;
        border-left: none;
        border-right: none;
      }
    }
  `]
})
export class NotificationPanelComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly notificationService = inject(NotificationService);
  private readonly router = inject(Router);
  private readonly focusTrapFactory = inject(FocusTrapFactory);
  private readonly toastService = inject(NotificationToastService);

  @ViewChild('panelContainer', { static: true }) panelContainer!: ElementRef<HTMLElement>;

  /** Emits when the panel should close (Escape, outside-click, or programmatic). */
  readonly close = output<void>();

  /** Signals from NotificationService */
  readonly notifications = this.notificationService.recentNotifications;
  readonly loading = this.notificationService.loading;
  readonly error = this.notificationService.listError;
  readonly unreadCount = this.notificationService.unreadCount;

  private focusTrap: FocusTrap | null = null;

  ngOnInit(): void {
    // On open: call refreshList() to fetch latest (Requirement 7.3)
    this.notificationService.refreshList(20);
  }

  ngAfterViewInit(): void {
    // Initialize focus trap (Requirement 10.11)
    try {
      this.focusTrap = this.focusTrapFactory.create(this.panelContainer.nativeElement);
      this.focusTrap.focusInitialElementWhenReady().then(focused => {
        if (!focused) {
          // Fallback: close panel and show toast on trap failure (Requirement 10.11)
          this.toastService.warning('Could not trap focus in notification panel.');
          this.close.emit();
        }
      });
    } catch (_e) {
      // Focus trap initialization failed — close panel and show toast (Requirement 10.11)
      this.toastService.warning('Could not trap focus in notification panel.');
      this.close.emit();
    }
  }

  ngOnDestroy(): void {
    if (this.focusTrap) {
      this.focusTrap.destroy();
      this.focusTrap = null;
    }
  }

  /**
   * Truncate title to 80 characters (Requirement 7.5).
   */
  truncateTitle(title: string): string {
    if (!title) return '';
    if (title.length <= 80) return title;
    return title.slice(0, 80) + '…';
  }

  /**
   * Truncate body to 140 characters with ellipsis (Requirement 7.5).
   */
  truncateBody(body: string): string {
    if (!body) return '';
    if (body.length <= 140) return body;
    return body.slice(0, 140) + '…';
  }

  /**
   * Generate accessible label for a notification item.
   */
  getItemAriaLabel(item: NotificationListItem): string {
    const status = item.readAt ? 'Read' : 'Unread';
    const title = this.truncateTitle(item.title);
    return `${status}: ${title}`;
  }

  /**
   * Handle Escape key: close panel and restore focus to bell (Requirement 7.9).
   */
  onEscape(event: Event): void {
    event.stopPropagation();
    this.close.emit();
  }

  /**
   * Handle notification item click: markAsRead then navigate if route is non-empty (Requirement 7.6).
   */
  onItemClick(item: NotificationListItem): void {
    if (item.readAt) {
      // Already read — navigate if route is set
      if (item.route) {
        this.close.emit();
        this.router.navigateByUrl(item.route);
      }
      return;
    }

    this.notificationService.markAsRead(item.id).subscribe({
      next: (updated) => {
        if (updated.route) {
          this.close.emit();
          this.router.navigateByUrl(updated.route);
        }
      }
    });
  }

  /**
   * Mark all as read with 500ms UI update (Requirement 7.7).
   */
  onMarkAllAsRead(): void {
    this.notificationService.markAllAsRead().subscribe();
  }

  /**
   * Retry loading notifications (Requirement 7.10).
   */
  onRetry(): void {
    this.notificationService.refreshList(20);
  }
}
