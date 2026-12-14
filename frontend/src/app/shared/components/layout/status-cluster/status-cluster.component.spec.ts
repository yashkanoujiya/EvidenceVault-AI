import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { BreakpointObserver, BreakpointState } from '@angular/cdk/layout';
import { Subject } from 'rxjs';

import { StatusClusterComponent } from './status-cluster.component';
import { SessionInfoService } from '../../../../core/services/session-info.service';
import { SessionInfo } from '../../../../core/services/types';
import { ApiError } from '../../../../core/services/api.service';

describe('StatusClusterComponent', () => {
  let component: StatusClusterComponent;
  let fixture: ComponentFixture<StatusClusterComponent>;
  let mockInfo: ReturnType<typeof signal<SessionInfo | null>>;
  let mockError: ReturnType<typeof signal<ApiError | null>>;
  let breakpointSubject: Subject<BreakpointState>;

  const sampleSessionInfo: SessionInfo = {
    clearanceLevel: 3,
    clearanceLabel: 'SECRET',
    activeNode: 'node-alpha-01',
    encryptionMode: 'AES-256',
    encryptionDetails: 'AES-256-GCM, key rotation every 24 hours'
  };

  beforeEach(async () => {
    mockInfo = signal<SessionInfo | null>(null);
    mockError = signal<ApiError | null>(null);
    breakpointSubject = new Subject<BreakpointState>();

    const mockSessionInfoService = {
      info: mockInfo,
      error: mockError,
      load: vi.fn()
    };

    const mockBreakpointObserver = {
      observe: () => breakpointSubject.asObservable()
    };

    await TestBed.configureTestingModule({
      imports: [StatusClusterComponent],
      providers: [
        { provide: SessionInfoService, useValue: mockSessionInfoService },
        { provide: BreakpointObserver, useValue: mockBreakpointObserver }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(StatusClusterComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('aria attributes (Req 10.1, 10.8)', () => {
    it('should render a group with aria-label="Session status"', () => {
      const group = fixture.nativeElement.querySelector('[role="group"]');
      expect(group).toBeTruthy();
      expect(group.getAttribute('aria-label')).toBe('Session status');
    });

    it('should render exactly three buttons with type="button"', () => {
      const buttons = fixture.nativeElement.querySelectorAll('button[type="button"]');
      expect(buttons.length).toBe(3);
    });

    it('should have aria-label on each button matching the visible label', () => {
      const buttons = fixture.nativeElement.querySelectorAll('button.status-cluster-btn');
      expect(buttons[0].getAttribute('aria-label')).toBe('CLEARANCE: ---');
      expect(buttons[1].getAttribute('aria-label')).toBe('ACTIVE NODE: ---');
      expect(buttons[2].getAttribute('aria-label')).toBe('ENCRYPTION: ---');
    });

    it('should have aria-expanded="false" when no popover is open', () => {
      const buttons = fixture.nativeElement.querySelectorAll('button.status-cluster-btn');
      buttons.forEach((btn: HTMLElement) => {
        expect(btn.getAttribute('aria-expanded')).toBe('false');
      });
    });

    it('should set aria-expanded="true" on the active indicator when popover opens', () => {
      component.openPopoverFor.set('clearance');
      fixture.detectChanges();
      const buttons = fixture.nativeElement.querySelectorAll('button.status-cluster-btn');
      expect(buttons[0].getAttribute('aria-expanded')).toBe('true');
      expect(buttons[1].getAttribute('aria-expanded')).toBe('false');
      expect(buttons[2].getAttribute('aria-expanded')).toBe('false');
    });

    it('should render popover with role="dialog" and aria-label (Req 10.8)', () => {
      component.openPopoverFor.set('clearance');
      fixture.detectChanges();
      const popover = fixture.nativeElement.querySelector('.status-popover-content[role="dialog"]');
      expect(popover).toBeTruthy();
      expect(popover.getAttribute('aria-label')).toBe('Clearance details');
    });
  });

  describe('placeholder labels (Req 4.10)', () => {
    it('should show placeholder labels before session info loads', () => {
      const buttons = fixture.nativeElement.querySelectorAll('button.status-cluster-btn');
      expect(buttons[0].textContent).toContain('CLEARANCE: ---');
      expect(buttons[1].textContent).toContain('ACTIVE NODE: ---');
      expect(buttons[2].textContent).toContain('ENCRYPTION: ---');
    });

    it('should update labels when session info arrives', () => {
      mockInfo.set(sampleSessionInfo);
      fixture.detectChanges();
      const buttons = fixture.nativeElement.querySelectorAll('button.status-cluster-btn');
      expect(buttons[0].textContent).toContain('CLEARANCE: LVL 3');
      expect(buttons[1].textContent).toContain('ACTIVE NODE: node-alpha-01');
      expect(buttons[2].textContent).toContain('AES-256');
    });
  });

  describe('label truncation (Req 4.4)', () => {
    it('should truncate active node label to 32 chars with ellipsis', () => {
      mockInfo.set({
        ...sampleSessionInfo,
        activeNode: 'very-long-active-node-identifier-that-exceeds-limit'
      });
      fixture.detectChanges();
      const label = component.activeNodeLabel();
      expect(label.length).toBeLessThanOrEqual(32);
      expect(label.endsWith('…')).toBe(true);
    });

    it('should not truncate short active node labels', () => {
      mockInfo.set(sampleSessionInfo);
      fixture.detectChanges();
      const label = component.activeNodeLabel();
      expect(label).toBe('ACTIVE NODE: node-alpha-01');
      expect(label.endsWith('…')).toBe(false);
    });
  });

  describe('error state (Req 4.11)', () => {
    it('should show placeholder labels on error', () => {
      mockError.set({ error: 'Network error', code: 'NETWORK_ERROR' } as ApiError);
      fixture.detectChanges();
      expect(component.clearanceLabel()).toBe('CLEARANCE: ---');
      expect(component.activeNodeLabel()).toBe('ACTIVE NODE: ---');
      expect(component.encryptionLabel()).toBe('ENCRYPTION: ---');
    });

    it('should show unavailable message in tooltip texts on error', () => {
      mockError.set({ error: 'Error', code: 'ERR' } as ApiError);
      fixture.detectChanges();
      expect(component.clearanceTooltip()).toBe('Session information is currently unavailable.');
      expect(component.activeNodeTooltip()).toBe('Session information is currently unavailable.');
      expect(component.encryptionTooltip()).toBe('Session information is currently unavailable.');
    });

    it('should show unavailable message in popover body on error', () => {
      mockError.set({ error: 'Error', code: 'ERR' } as ApiError);
      fixture.detectChanges();
      expect(component.getPopoverBody('clearance')).toBe('Session information is currently unavailable.');
      expect(component.getPopoverBody('node')).toBe('Session information is currently unavailable.');
      expect(component.getPopoverBody('encryption')).toBe('Session information is currently unavailable.');
    });
  });

  describe('keyboard navigation (Req 4.8, 4.9)', () => {
    it('should toggle popover on Enter key', () => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
      Object.defineProperty(event, 'preventDefault', { value: vi.fn() });
      Object.defineProperty(event, 'stopPropagation', { value: vi.fn() });
      component.onKeydown('clearance', event);
      expect(component.openPopoverFor()).toBe('clearance');
    });

    it('should toggle popover on Space key', () => {
      const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true });
      Object.defineProperty(event, 'preventDefault', { value: vi.fn() });
      Object.defineProperty(event, 'stopPropagation', { value: vi.fn() });
      component.onKeydown('encryption', event);
      expect(component.openPopoverFor()).toBe('encryption');
    });

    it('should close popover on Escape key (Req 4.9)', () => {
      component.openPopoverFor.set('clearance');
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
      Object.defineProperty(event, 'preventDefault', { value: vi.fn() });
      Object.defineProperty(event, 'stopPropagation', { value: vi.fn() });
      component.onKeydown('clearance', event);
      expect(component.openPopoverFor()).toBeNull();
    });

    it('should not close popover on Escape if no popover is open', () => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
      Object.defineProperty(event, 'preventDefault', { value: vi.fn() });
      component.onKeydown('clearance', event);
      expect(component.openPopoverFor()).toBeNull();
    });
  });

  describe('single-popover invariant (Req 4.12)', () => {
    it('should close previous popover when activating a different indicator', () => {
      component.openPopoverFor.set('clearance');
      fixture.detectChanges();

      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
      Object.defineProperty(event, 'preventDefault', { value: vi.fn() });
      Object.defineProperty(event, 'stopPropagation', { value: vi.fn() });
      component.onKeydown('node', event);

      expect(component.openPopoverFor()).toBe('node');
      fixture.detectChanges();
      const popovers = fixture.nativeElement.querySelectorAll('.status-popover-content');
      expect(popovers.length).toBe(1);
      expect(popovers[0].getAttribute('aria-label')).toBe('Active node details');
    });
  });

  describe('popover content (Req 4.8)', () => {
    it('should render clearance popover body from session info', () => {
      mockInfo.set(sampleSessionInfo);
      component.openPopoverFor.set('clearance');
      fixture.detectChanges();
      const body = fixture.nativeElement.querySelector('.status-popover-body-text');
      expect(body.textContent.trim()).toBe('SECRET');
    });

    it('should render active node popover body from session info', () => {
      mockInfo.set(sampleSessionInfo);
      component.openPopoverFor.set('node');
      fixture.detectChanges();
      const body = fixture.nativeElement.querySelector('.status-popover-body-text');
      expect(body.textContent.trim()).toBe('node-alpha-01');
    });

    it('should render encryption popover body from session info', () => {
      mockInfo.set(sampleSessionInfo);
      component.openPopoverFor.set('encryption');
      fixture.detectChanges();
      const body = fixture.nativeElement.querySelector('.status-popover-body-text');
      expect(body.textContent.trim()).toBe('AES-256-GCM, key rotation every 24 hours');
    });
  });

  describe('mobile responsive behavior (Req 11.1)', () => {
    it('should add compact class on mobile viewport', () => {
      breakpointSubject.next({ matches: true, breakpoints: {} });
      fixture.detectChanges();
      const cluster = fixture.nativeElement.querySelector('.status-cluster');
      expect(cluster.classList.contains('compact')).toBe(true);
    });

    it('should not have compact class on desktop viewport', () => {
      breakpointSubject.next({ matches: false, breakpoints: {} });
      fixture.detectChanges();
      const cluster = fixture.nativeElement.querySelector('.status-cluster');
      expect(cluster.classList.contains('compact')).toBe(false);
    });

    it('should preserve aria-label on mobile viewport', () => {
      breakpointSubject.next({ matches: true, breakpoints: {} });
      fixture.detectChanges();
      const buttons = fixture.nativeElement.querySelectorAll('button.status-cluster-btn');
      expect(buttons[0].getAttribute('aria-label')).toBe('CLEARANCE: ---');
    });
  });
});
