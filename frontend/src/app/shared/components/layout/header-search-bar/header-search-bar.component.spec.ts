import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { HeaderSearchBarComponent } from './header-search-bar.component';
import { BreakpointObserver, BreakpointState } from '@angular/cdk/layout';
import { Subject } from 'rxjs';

describe('HeaderSearchBarComponent', () => {
  let component: HeaderSearchBarComponent;
  let fixture: ComponentFixture<HeaderSearchBarComponent>;
  let breakpointSubject: Subject<BreakpointState>;

  beforeEach(async () => {
    breakpointSubject = new Subject<BreakpointState>();

    const mockBreakpointObserver = {
      observe: () => breakpointSubject.asObservable()
    };

    await TestBed.configureTestingModule({
      imports: [HeaderSearchBarComponent],
      providers: [
        { provide: BreakpointObserver, useValue: mockBreakpointObserver }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(HeaderSearchBarComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('aria attributes (Req 10.5)', () => {
    it('should render button with type="button"', () => {
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('type')).toBe('button');
    });

    it('should have aria-label="Search metadata"', () => {
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('aria-label')).toBe('Search metadata');
    });

    it('should have role="button"', () => {
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('role')).toBe('button');
    });
  });

  describe('disabled state (Req 1.8, 10.5)', () => {
    it('should set disabled attribute when disabled=true', () => {
      fixture.componentRef.setInput('disabled', true);
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('button');
      expect(button.disabled).toBe(true);
    });

    it('should set aria-disabled when disabled=true', () => {
      fixture.componentRef.setInput('disabled', true);
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('aria-disabled')).toBe('true');
    });

    it('should not have aria-disabled when disabled=false', () => {
      fixture.componentRef.setInput('disabled', false);
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('aria-disabled')).toBeNull();
    });

    it('should not emit open event when disabled and clicked', () => {
      fixture.componentRef.setInput('disabled', true);
      fixture.detectChanges();
      const spy = vi.fn();
      component.open.subscribe(spy);
      const button = fixture.nativeElement.querySelector('button');
      button.click();
      expect(spy).not.toHaveBeenCalled();
    });

    it('should not emit open event when disabled and Enter pressed', () => {
      fixture.componentRef.setInput('disabled', true);
      fixture.detectChanges();
      const spy = vi.fn();
      component.open.subscribe(spy);
      const button = fixture.nativeElement.querySelector('button');
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('keyboard navigation (Req 10.1, 10.2)', () => {
    it('should emit open event on click when enabled', () => {
      const spy = vi.fn();
      component.open.subscribe(spy);
      const button = fixture.nativeElement.querySelector('button');
      button.click();
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('should emit open event on Enter keydown', () => {
      const spy = vi.fn();
      component.open.subscribe(spy);
      const button = fixture.nativeElement.querySelector('button');
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('should emit open event on Space keydown', () => {
      const spy = vi.fn();
      component.open.subscribe(spy);
      const button = fixture.nativeElement.querySelector('button');
      button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  describe('focus management (Req 10.3)', () => {
    it('should focus the button when focus() is called', () => {
      component.focus();
      const button = fixture.nativeElement.querySelector('button');
      expect(document.activeElement).toBe(button);
    });
  });

  describe('modifier label display', () => {
    it('should display modifier label on desktop', () => {
      fixture.componentRef.setInput('modifierLabel', '⌘K');
      fixture.detectChanges();
      const badge = fixture.nativeElement.querySelector('.modifier-badge');
      expect(badge).toBeTruthy();
      expect(badge.textContent.trim()).toBe('⌘K');
    });

    it('should have aria-hidden on modifier badge', () => {
      fixture.componentRef.setInput('modifierLabel', 'Ctrl+K');
      fixture.detectChanges();
      const badge = fixture.nativeElement.querySelector('.modifier-badge');
      expect(badge.getAttribute('aria-hidden')).toBe('true');
    });
  });

  describe('mobile responsive behavior (Req 11.2)', () => {
    it('should hide text content on mobile viewport', () => {
      breakpointSubject.next({ matches: true, breakpoints: {} });
      fixture.detectChanges();
      const text = fixture.nativeElement.querySelector('.search-text');
      expect(text).toBeNull();
    });

    it('should show text content on desktop viewport', () => {
      breakpointSubject.next({ matches: false, breakpoints: {} });
      fixture.detectChanges();
      const text = fixture.nativeElement.querySelector('.search-text');
      expect(text).toBeTruthy();
    });

    it('should preserve aria-label on mobile viewport', () => {
      breakpointSubject.next({ matches: true, breakpoints: {} });
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector('button');
      expect(button.getAttribute('aria-label')).toBe('Search metadata');
    });
  });
});
