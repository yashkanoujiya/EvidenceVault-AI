/**
 * Property 9: Notification badge mapping
 *
 * For any integer n in [0, 100000]:
 * - badgeText is '' when n ≤ 0, '99+' when n > 99, String(n) otherwise
 * - aria-label follows the same deterministic mapping
 *
 * **Validates: Requirements 6.2, 6.3, 6.4, 6.5, 10.9**
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import * as fc from 'fast-check';
import { NotificationBellComponent } from './notification-bell.component';
import { NotificationService } from '../../../../core/services/notification.service';

describe('Property 9: Notification badge mapping', () => {
  let fixture: ComponentFixture<NotificationBellComponent>;
  let component: NotificationBellComponent;
  let mockUnreadCount: WritableSignal<number>;

  beforeEach(async () => {
    mockUnreadCount = signal(0);

    await TestBed.configureTestingModule({
      imports: [NotificationBellComponent],
      providers: [
        { provide: NotificationService, useValue: { unreadCount: mockUnreadCount } }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(NotificationBellComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('badgeText and aria-label match the deterministic mapping for any integer in [0, 100000]', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100000 }), (n) => {
        // Update the unread count signal
        mockUnreadCount.set(n);
        fixture.detectChanges();

        // Verify badgeText mapping
        const expectedBadgeText = n <= 0 ? '' : n > 99 ? '99+' : String(n);
        const actualBadgeText = component.badgeText();
        if (actualBadgeText !== expectedBadgeText) {
          return false;
        }

        // Verify aria-label mapping
        let expectedAriaLabel: string;
        if (n === 0) {
          expectedAriaLabel = 'Notifications, no unread';
        } else if (n > 99) {
          expectedAriaLabel = 'Notifications, 99+ unread';
        } else {
          expectedAriaLabel = `Notifications, ${n} unread`;
        }
        const actualAriaLabel = component.ariaLabel();
        if (actualAriaLabel !== expectedAriaLabel) {
          return false;
        }

        // Verify DOM rendering: badge element presence/absence
        const badge = fixture.nativeElement.querySelector('.notification-badge');
        if (n <= 0) {
          // Badge should not be rendered
          if (badge !== null) return false;
        } else {
          // Badge should be rendered with correct text
          if (badge === null) return false;
          if (badge.textContent.trim() !== expectedBadgeText) return false;
          // Badge must have aria-hidden="true" (Requirement 10.9)
          if (badge.getAttribute('aria-hidden') !== 'true') return false;
        }

        // Verify button aria-label in DOM
        const button = fixture.nativeElement.querySelector('button');
        if (button.getAttribute('aria-label') !== expectedAriaLabel) return false;

        return true;
      }),
      { numRuns: 200 }
    );
  });
});
