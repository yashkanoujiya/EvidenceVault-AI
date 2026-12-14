import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { NotificationBellComponent } from './notification-bell.component';
import { NotificationService } from '../../../../core/services/notification.service';

describe('NotificationBellComponent', () => {
  let component: NotificationBellComponent;
  let fixture: ComponentFixture<NotificationBellComponent>;
  let mockUnreadCount: ReturnType<typeof signal<number>>;

  beforeEach(async () => {
    mockUnreadCount = signal(0);

    const mockNotificationService = {
      unreadCount: mockUnreadCount
    };

    await TestBed.configureTestingModule({
      imports: [NotificationBellComponent],
      providers: [
        { provide: NotificationService, useValue: mockNotificationService }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(NotificationBellComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('badge display', () => {
    it('should not show badge when unreadCount is 0', () => {
      mockUnreadCount.set(0);
      fixture.detectChanges();
      const badge = fixture.nativeElement.querySelector('.notification-badge');
      expect(badge).toBeNull();
    });

    it('should show numeric badge for counts 1–99', () => {
      mockUnreadCount.set(5);
      fixture.detectChanges();
      const badge = fixture.nativeElement.querySelector('.notification-badge');
      expect(badge).toBeTruthy();
      expect(badge.textContent.trim()).toBe('5');
    });

    it('should show "99+" for counts > 99', () => {
      mockUnreadCount.set(150);
      fixture.detectChanges();
      const badge = fixture.nativeElement.querySelector('.notification-badge');
      expect(badge).toBeTruthy();
      expect(badge.textContent.trim()).toBe('99+');
    });

    it('should show exact count at boundary (99)', () => {
      mockUnreadCount.set(99);
      fixture.detectChanges();
      const badge = fixture.nativeElement.querySelector('.notification-badge');
      expect(badge.textContent.trim()).toBe('99');
    });

    it('should show "99+" at boundary (100)', () => {
      mockUnreadCount.set(100);
      fixture.detectChanges();
      const badge = fixture.nativeElement.querySelector('.notification-badge');
      expect(badge.textContent.trim()).toBe('99+');
    });

    it('should have aria-hidden="true" on badge', () => {
      mockUnreadCount.set(3);
      fixture.detectChanges();
      const badge = fixture.nativeElement.querySelector('.notification-badge');
      expect(badge.getAttribute('aria-hidden')).toBe('true');
    });
  });

  describe('aria-label', () => {
    it('should be "Notifications, no unread" when count is 0', () => {
      mockUnreadCount.set(0);
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('aria-label')).toBe('Notifications, no unread');
    });

    it('should be "Notifications, N unread" for counts 1–99', () => {
      mockUnreadCount.set(7);
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('aria-label')).toBe('Notifications, 7 unread');
    });

    it('should be "Notifications, 99+ unread" for counts > 99', () => {
      mockUnreadCount.set(200);
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('aria-label')).toBe('Notifications, 99+ unread');
    });
  });

  describe('aria-expanded and aria-controls', () => {
    it('should have aria-expanded="false" when panelOpen is false', () => {
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('aria-expanded')).toBe('false');
    });

    it('should have aria-expanded="true" when panelOpen is true', () => {
      fixture.componentRef.setInput('panelOpen', true);
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('aria-expanded')).toBe('true');
    });

    it('should have aria-controls pointing to the panel id', () => {
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('aria-controls')).toBe('notification-panel');
    });
  });

  describe('toggle event', () => {
    it('should emit toggle on click', () => {
      const spy = vi.fn();
      component.toggle.subscribe(spy);
      const button = fixture.nativeElement.querySelector('button');
      button.click();
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('should emit toggle on Enter keydown', () => {
      const spy = vi.fn();
      component.toggle.subscribe(spy);
      const button = fixture.nativeElement.querySelector('button');
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
      button.dispatchEvent(event);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('should emit toggle on Space keydown', () => {
      const spy = vi.fn();
      component.toggle.subscribe(spy);
      const button = fixture.nativeElement.querySelector('button');
      const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true });
      button.dispatchEvent(event);
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  describe('focus restoration', () => {
    it('should focus the button when focus() is called', () => {
      component.focus();
      const button = fixture.nativeElement.querySelector('button');
      expect(document.activeElement).toBe(button);
    });
  });

  describe('button rendering', () => {
    it('should render a button with type="button"', () => {
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('type')).toBe('button');
    });

    it('should contain the notifications_none Material icon', () => {
      const icon = fixture.nativeElement.querySelector('mat-icon');
      expect(icon).toBeTruthy();
      expect(icon.textContent.trim()).toBe('notifications_none');
    });
  });
});
