import {
  Component,
  ChangeDetectionStrategy,
  inject,
  computed,
  input,
  output,
  signal,
  ElementRef,
  viewChild
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { NotificationService } from '../../../../core/services/notification.service';

/**
 * NotificationBellComponent — header button displaying an unread badge
 * and toggling the notification panel.
 *
 * Responsibilities:
 * - Render a button with the `notifications_none` Material icon
 * - Show a badge overlay with the unread count (hidden when 0, "99+" for >99)
 * - Provide accessible aria-label reflecting the unread count
 * - Manage aria-expanded / aria-controls for panel association
 * - Emit a toggle event on click/Enter/Space activation
 * - Expose a focus() method so the parent can restore focus on panel close
 *
 * Requirements: 6.2, 6.3, 6.4, 6.5, 7.1, 7.2, 7.14, 10.9
 */
@Component({
  selector: 'app-notification-bell',
  standalone: true,
  imports: [CommonModule, MatIconModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      #bellButton
      type="button"
      class="notification-bell-btn"
      [attr.aria-label]="ariaLabel()"
      [attr.aria-expanded]="panelOpen()"
      [attr.aria-controls]="panelId"
      (click)="onActivate()"
      (keydown.enter)="onActivate(); $event.preventDefault()"
      (keydown.space)="onActivate(); $event.preventDefault()"
    >
      <mat-icon class="bell-icon">notifications_none</mat-icon>
      @if (badgeText()) {
        <span class="notification-badge" aria-hidden="true">{{ badgeText() }}</span>
      }
    </button>
  `,
  styles: [`
    :host {
      display: inline-flex;
      align-items: center;
    }

    .notification-bell-btn {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      border: none;
      cursor: pointer;
      padding: 8px;
      border-radius: 50%;
      color: inherit;
      transition: background-color 0.2s ease;
    }

    .notification-bell-btn:hover {
      background-color: rgba(255, 255, 255, 0.08);
    }

    .notification-bell-btn:focus-visible {
      outline: 2px solid #90caf9;
      outline-offset: 2px;
    }

    .bell-icon {
      font-size: 24px;
      width: 24px;
      height: 24px;
    }

    .notification-badge {
      position: absolute;
      top: 4px;
      right: 2px;
      min-width: 18px;
      height: 18px;
      padding: 0 4px;
      border-radius: 9px;
      background-color: #ef4444;
      color: #ffffff;
      font-size: 11px;
      font-weight: 600;
      line-height: 18px;
      text-align: center;
      pointer-events: none;
    }
  `]
})
export class NotificationBellComponent {
  private readonly notificationService = inject(NotificationService);

  /** Whether the associated notification panel is currently open */
  readonly panelOpen = input<boolean>(false);

  /** Emitted when the bell is activated (click, Enter, Space) to toggle the panel */
  readonly toggle = output<void>();

  /** Stable ID for aria-controls pointing at the panel container */
  readonly panelId = 'notification-panel';

  /** Reference to the button element for programmatic focus restoration */
  private readonly bellButtonRef = viewChild<ElementRef<HTMLButtonElement>>('bellButton');

  /** The current unread count from NotificationService */
  readonly unreadCount = this.notificationService.unreadCount;

  /**
   * Badge display text:
   * - Empty string when count is 0 (badge hidden)
   * - "99+" when count exceeds 99
   * - The numeric string otherwise
   */
  readonly badgeText = computed(() => {
    const n = this.unreadCount();
    if (n <= 0) return '';
    if (n > 99) return '99+';
    return String(n);
  });

  /**
   * Accessible label announcing the unread count:
   * - "Notifications, no unread" when 0
   * - "Notifications, 99+ unread" when > 99
   * - "Notifications, N unread" otherwise
   */
  readonly ariaLabel = computed(() => {
    const n = this.unreadCount();
    if (n === 0) return 'Notifications, no unread';
    if (n > 99) return 'Notifications, 99+ unread';
    return `Notifications, ${n} unread`;
  });

  /**
   * Handle button activation — emits the toggle event so the parent
   * can open or close the notification panel.
   */
  onActivate(): void {
    this.toggle.emit();
  }

  /**
   * Programmatically focus the bell button.
   * Called by the parent when the notification panel closes to restore focus.
   */
  focus(): void {
    const ref = this.bellButtonRef();
    if (ref) {
      ref.nativeElement.focus();
    }
  }
}
