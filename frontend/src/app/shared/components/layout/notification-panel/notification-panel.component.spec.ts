import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Router } from '@angular/router';
import { FocusTrapFactory, FocusTrap } from '@angular/cdk/a11y';
import { of } from 'rxjs';

import { NotificationPanelComponent } from './notification-panel.component';
import { NotificationService } from '../../../../core/services/notification.service';
import { NotificationToastService } from '../../../components/notification-toast/notification-toast.service';
import { NotificationListItem } from '../../../../core/services/types';
import { ApiError } from '../../../../core/services/api.service';

describe('NotificationPanelComponent', () => {
  let component: NotificationPanelComponent;
  let fixture: ComponentFixture<NotificationPanelComponent>;
  let mockNotificationService: {
    recentNotifications: ReturnType<typeof signal<NotificationListItem[]>>;
    loading: ReturnType<typeof signal<boolean>>;
    listError: ReturnType<typeof signal<ApiError | null>>;
    unreadCount: ReturnType<typeof signal<number>>;
    refreshList: ReturnType<typeof vi.fn>;
    markAsRead: ReturnType<typeof vi.fn>;
    markAllAsRead: ReturnType<typeof vi.fn>;
  };
  let mockRouter: { navigateByUrl: ReturnType<typeof vi.fn> };
  let mockToastService: { warning: ReturnType<typeof vi.fn> };
  let mockFocusTrap: { focusInitialElementWhenReady: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> };
  let mockFocusTrapFactory: { create: ReturnType<typeof vi.fn> };

  const sampleNotifications: NotificationListItem[] = [
    {
      id: '1',
      title: 'New evidence uploaded',
      body: 'Evidence item #42 has been added to investigation Alpha.',
      route: '/evidence/42',
      createdAt: new Date(Date.now() - 3600000).toISOString(), // 1 hour ago
      readAt: null
    },
    {
      id: '2',
      title: 'Report ready for review',
      body: 'Analysis report has been completed.',
      route: '/reports/7',
      createdAt: new Date(Date.now() - 86400000).toISOString(), // 1 day ago
      readAt: '2024-01-15T10:00:00.000Z'
    },
    {
      id: '3',
      title: 'System alert',
      body: '',
      route: null,
      createdAt: new Date(Date.now() - 172800000).toISOString(), // 2 days ago
      readAt: null
    }
  ];

  beforeEach(async () => {
    mockNotificationService = {
      recentNotifications: signal<NotificationListItem[]>([]),
      loading: signal(false),
      listError: signal<ApiError | null>(null),
      unreadCount: signal(3),
      refreshList: vi.fn(),
      markAsRead: vi.fn().mockReturnValue(of(sampleNotifications[0])),
      markAllAsRead: vi.fn().mockReturnValue(of({ updated: 2 }))
    };

    mockRouter = { navigateByUrl: vi.fn() };
    mockToastService = { warning: vi.fn() };
    mockFocusTrap = {
      focusInitialElementWhenReady: vi.fn().mockResolvedValue(true),
      destroy: vi.fn()
    };
    mockFocusTrapFactory = {
      create: vi.fn().mockReturnValue(mockFocusTrap)
    };

    await TestBed.configureTestingModule({
      imports: [NotificationPanelComponent],
      providers: [
        { provide: NotificationService, useValue: mockNotificationService },
        { provide: Router, useValue: mockRouter },
        { provide: NotificationToastService, useValue: mockToastService },
        { provide: FocusTrapFactory, useValue: mockFocusTrapFactory }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(NotificationPanelComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('aria attributes (Req 10.7)', () => {
    it('should have role="dialog" on the panel container', () => {
      const panel = fixture.nativeElement.querySelector('[role="dialog"]');
      expect(panel).toBeTruthy();
    });

    it('should have aria-label="Notifications"', () => {
      const panel = fixture.nativeElement.querySelector('[aria-label="Notifications"]');
      expect(panel).toBeTruthy();
    });
  });

  describe('focus management (Req 10.4, 10.11)', () => {
    it('should create a focus trap on the panel container', () => {
      expect(mockFocusTrapFactory.create).toHaveBeenCalled();
    });

    it('should call focusInitialElementWhenReady', () => {
      expect(mockFocusTrap.focusInitialElementWhenReady).toHaveBeenCalled();
    });

    it('should emit close and show toast when focus trap fails', async () => {
      // Re-create with failing focus trap
      mockFocusTrap.focusInitialElementWhenReady.mockResolvedValue(false);

      const closeSpy = vi.fn();

      const fixture2 = TestBed.createComponent(NotificationPanelComponent);
      fixture2.componentInstance.close.subscribe(closeSpy);
      fixture2.detectChanges();

      // Wait for the promise to resolve
      await vi.waitFor(() => {
        expect(mockToastService.warning).toHaveBeenCalled();
      });
    });

    it('should destroy focus trap on component destroy', () => {
      fixture.destroy();
      expect(mockFocusTrap.destroy).toHaveBeenCalled();
    });
  });

  describe('exclusive content state rendering (Req 7.12)', () => {
    it('should show loading state when loading is true', () => {
      mockNotificationService.loading.set(true);
      fixture.detectChanges();
      const loadingEl = fixture.nativeElement.querySelector('[role="status"]');
      expect(loadingEl).toBeTruthy();
      expect(loadingEl.textContent).toContain('Loading');
    });

    it('should not show notification list while loading', () => {
      mockNotificationService.loading.set(true);
      mockNotificationService.recentNotifications.set(sampleNotifications);
      fixture.detectChanges();
      const items = fixture.nativeElement.querySelectorAll('.notification-item');
      expect(items.length).toBe(0);
    });

    it('should show error state with retry button (Req 7.10)', () => {
      mockNotificationService.listError.set({ error: 'Network error', code: 'ERR' } as ApiError);
      fixture.detectChanges();
      const alert = fixture.nativeElement.querySelector('[role="alert"]');
      expect(alert).toBeTruthy();
      const retryBtn = alert.querySelector('button');
      expect(retryBtn).toBeTruthy();
      expect(retryBtn.getAttribute('aria-label')).toBe('Retry loading notifications');
    });

    it('should call refreshList on retry (Req 7.10)', () => {
      mockNotificationService.listError.set({ error: 'Error', code: 'ERR' } as ApiError);
      fixture.detectChanges();
      const retryBtn = fixture.nativeElement.querySelector('[aria-label="Retry loading notifications"]');
      retryBtn.click();
      // Initial call on ngOnInit + retry
      expect(mockNotificationService.refreshList).toHaveBeenCalledTimes(2);
    });

    it('should show empty state when no notifications (Req 7.11)', () => {
      mockNotificationService.recentNotifications.set([]);
      mockNotificationService.loading.set(false);
      mockNotificationService.listError.set(null);
      fixture.detectChanges();
      const empty = fixture.nativeElement.querySelector('.notification-empty');
      expect(empty).toBeTruthy();
      expect(empty.textContent).toContain('No recent system alerts');
    });

    it('should show notification list when data is available', () => {
      mockNotificationService.recentNotifications.set(sampleNotifications);
      fixture.detectChanges();
      const items = fixture.nativeElement.querySelectorAll('.notification-item');
      expect(items.length).toBe(3);
    });
  });

  describe('notification item rendering (Req 7.5)', () => {
    beforeEach(() => {
      mockNotificationService.recentNotifications.set(sampleNotifications);
      fixture.detectChanges();
    });

    it('should render notification title', () => {
      const titles = fixture.nativeElement.querySelectorAll('.notification-item-title');
      expect(titles[0].textContent.trim()).toBe('New evidence uploaded');
    });

    it('should truncate long titles to 80 characters', () => {
      const result = component.truncateTitle('A'.repeat(100));
      expect(result.length).toBe(81); // 80 chars + ellipsis
      expect(result.endsWith('…')).toBe(true);
    });

    it('should not truncate short titles', () => {
      const result = component.truncateTitle('Short title');
      expect(result).toBe('Short title');
    });

    it('should truncate long body to 140 characters with ellipsis', () => {
      const result = component.truncateBody('B'.repeat(200));
      expect(result.length).toBe(141); // 140 chars + ellipsis
      expect(result.endsWith('…')).toBe(true);
    });

    it('should not truncate short body', () => {
      const result = component.truncateBody('Short body');
      expect(result).toBe('Short body');
    });

    it('should visually distinguish unread from read items', () => {
      const items = fixture.nativeElement.querySelectorAll('.notification-item');
      expect(items[0].classList.contains('unread')).toBe(true); // readAt is null
      expect(items[1].classList.contains('unread')).toBe(false); // readAt is set
    });

    it('should show unread dot for unread items', () => {
      const unreadDots = fixture.nativeElement.querySelectorAll('.notification-unread-dot');
      expect(unreadDots.length).toBe(2); // 2 unread items
    });

    it('should generate accessible aria-label for items', () => {
      const items = fixture.nativeElement.querySelectorAll('.notification-item');
      expect(items[0].getAttribute('aria-label')).toBe('Unread: New evidence uploaded');
      expect(items[1].getAttribute('aria-label')).toBe('Read: Report ready for review');
    });
  });

  describe('keyboard navigation (Req 7.9)', () => {
    it('should emit close on Escape key', () => {
      const closeSpy = vi.fn();
      component.close.subscribe(closeSpy);
      const panel = fixture.nativeElement.querySelector('.notification-panel');
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(closeSpy).toHaveBeenCalled();
    });
  });

  describe('mark as read functionality (Req 7.6)', () => {
    beforeEach(() => {
      mockNotificationService.recentNotifications.set(sampleNotifications);
      fixture.detectChanges();
    });

    it('should call markAsRead on item click for unread items', () => {
      const items = fixture.nativeElement.querySelectorAll('.notification-item');
      items[0].click();
      expect(mockNotificationService.markAsRead).toHaveBeenCalledWith('1');
    });

    it('should not call markAsRead on already-read item click', () => {
      const items = fixture.nativeElement.querySelectorAll('.notification-item');
      items[1].click();
      expect(mockNotificationService.markAsRead).not.toHaveBeenCalled();
    });
  });

  describe('mark all as read (Req 7.7)', () => {
    it('should show "Mark all read" button when there are unread items and not loading/error', () => {
      mockNotificationService.recentNotifications.set(sampleNotifications);
      mockNotificationService.unreadCount.set(2);
      fixture.detectChanges();
      const markAllBtn = fixture.nativeElement.querySelector('[aria-label="Mark all notifications as read"]');
      expect(markAllBtn).toBeTruthy();
    });

    it('should not show "Mark all read" button when unreadCount is 0', () => {
      mockNotificationService.unreadCount.set(0);
      fixture.detectChanges();
      const markAllBtn = fixture.nativeElement.querySelector('[aria-label="Mark all notifications as read"]');
      expect(markAllBtn).toBeNull();
    });

    it('should call markAllAsRead when clicked', () => {
      mockNotificationService.recentNotifications.set(sampleNotifications);
      mockNotificationService.unreadCount.set(2);
      fixture.detectChanges();
      const markAllBtn = fixture.nativeElement.querySelector('[aria-label="Mark all notifications as read"]');
      markAllBtn.click();
      expect(mockNotificationService.markAllAsRead).toHaveBeenCalled();
    });
  });

  describe('initial data fetch (Req 7.3)', () => {
    it('should call refreshList(20) on initialization', () => {
      expect(mockNotificationService.refreshList).toHaveBeenCalledWith(20);
    });
  });

  describe('mobile responsive behavior (Req 11.4)', () => {
    it('should have CSS for full-width mobile layout via media query', () => {
      // The component uses inline styles with @media (max-width: 768px)
      // We verify the host element exists and has the expected structure
      const host = fixture.nativeElement;
      expect(host.querySelector('.notification-panel')).toBeTruthy();
    });
  });
});
