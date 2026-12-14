import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
  computed,
  ElementRef,
  ViewChildren,
  QueryList,
  OnDestroy,
  AfterViewInit,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatTooltipModule, MAT_TOOLTIP_DEFAULT_OPTIONS, MatTooltipDefaultOptions } from '@angular/material/tooltip';
import { MatIconModule } from '@angular/material/icon';
import { Overlay, OverlayRef, OverlayModule, ConnectedPosition } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { Subscription } from 'rxjs';
import { SessionInfoService } from '../../../../core/services/session-info.service';

/** Scoped tooltip options: 500ms hover delay, 100ms focus delay */
const STATUS_TOOLTIP_OPTIONS: MatTooltipDefaultOptions = {
  showDelay: 500,
  hideDelay: 0,
  touchendHideDelay: 0,
};

export type StatusIndicator = 'clearance' | 'node' | 'encryption';

@Component({
  selector: 'app-status-cluster',
  standalone: true,
  imports: [CommonModule, MatTooltipModule, MatIconModule, OverlayModule],
  providers: [
    { provide: MAT_TOOLTIP_DEFAULT_OPTIONS, useValue: STATUS_TOOLTIP_OPTIONS },
  ],
  templateUrl: './status-cluster.component.html',
  styleUrl: './status-cluster.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StatusClusterComponent implements OnDestroy, AfterViewInit {
  private readonly sessionInfoService = inject(SessionInfoService);
  private readonly overlay = inject(Overlay);
  private readonly breakpointObserver = inject(BreakpointObserver);

  @ViewChildren('indicatorBtn') indicatorBtns!: QueryList<ElementRef<HTMLButtonElement>>;

  private overlayRef: OverlayRef | null = null;
  private breakpointSub: Subscription;

  /** Tracks which popover is currently open (single-popover invariant) */
  readonly openPopoverFor = signal<StatusIndicator | null>(null);

  /** Whether we're in mobile viewport */
  readonly isMobile = signal(false);

  /** Session info data */
  private readonly info = this.sessionInfoService.info;
  private readonly error = this.sessionInfoService.error;

  /** Error state: when true, show unavailable message */
  readonly errorState = computed(() => this.error() != null);

  /** Fixed unavailable message for error state */
  private readonly UNAVAILABLE_MSG = 'Session information is currently unavailable.';

  // --- Computed labels (visible text in buttons) ---

  readonly clearanceLabel = computed(() => {
    if (this.errorState()) return 'CLEARANCE: ---';
    const session = this.info();
    return session ? `CLEARANCE: LVL ${session.clearanceLevel}` : 'CLEARANCE: ---';
  });

  readonly activeNodeLabel = computed(() => {
    if (this.errorState()) return 'ACTIVE NODE: ---';
    const session = this.info();
    if (!session) return 'ACTIVE NODE: ---';
    const full = `ACTIVE NODE: ${session.activeNode}`;
    return full.length > 32 ? full.substring(0, 31) + '…' : full;
  });

  readonly encryptionLabel = computed(() => {
    if (this.errorState()) return 'ENCRYPTION: ---';
    const session = this.info();
    return session ? session.encryptionMode : 'ENCRYPTION: ---';
  });

  // --- Computed tooltip texts ---

  readonly clearanceTooltip = computed(() => {
    if (this.errorState()) return this.UNAVAILABLE_MSG;
    const session = this.info();
    return session?.clearanceLabel ?? 'Loading…';
  });

  readonly activeNodeTooltip = computed(() => {
    if (this.errorState()) return this.UNAVAILABLE_MSG;
    const session = this.info();
    return session?.activeNode ?? 'Loading…';
  });

  readonly encryptionTooltip = computed(() => {
    if (this.errorState()) return this.UNAVAILABLE_MSG;
    const session = this.info();
    return session?.encryptionDetails ?? 'Loading…';
  });

  // --- Computed popover body texts ---

  readonly clearancePopoverBody = computed(() => {
    if (this.errorState()) return this.UNAVAILABLE_MSG;
    const session = this.info();
    return session?.clearanceLabel ?? 'Loading…';
  });

  readonly activeNodePopoverBody = computed(() => {
    if (this.errorState()) return this.UNAVAILABLE_MSG;
    const session = this.info();
    return session?.activeNode ?? 'Loading…';
  });

  readonly encryptionPopoverBody = computed(() => {
    if (this.errorState()) return this.UNAVAILABLE_MSG;
    const session = this.info();
    return session?.encryptionDetails ?? 'Loading…';
  });

  // --- Aria labels for popovers ---

  readonly popoverAriaLabels: Record<StatusIndicator, string> = {
    clearance: 'Clearance details',
    node: 'Active node details',
    encryption: 'Encryption details',
  };

  // --- Icon mapping ---

  readonly indicatorIcons: Record<StatusIndicator, string> = {
    clearance: 'verified_user',
    node: 'dns',
    encryption: 'lock',
  };

  constructor() {
    this.breakpointSub = this.breakpointObserver
      .observe([Breakpoints.Handset, Breakpoints.TabletPortrait])
      .subscribe(result => {
        this.isMobile.set(result.matches);
      });
  }

  ngAfterViewInit(): void {
    // no-op, buttons available via ViewChildren
  }

  ngOnDestroy(): void {
    this.breakpointSub.unsubscribe();
    this.disposeOverlay();
  }

  /**
   * Toggle popover for the given indicator. If another popover is open, close it first.
   * Touch tap and click are handled identically.
   */
  togglePopover(indicator: StatusIndicator, event: Event): void {
    event.stopPropagation();

    if (this.openPopoverFor() === indicator) {
      this.closePopover();
    } else {
      this.openPopoverFor.set(indicator);
    }
  }

  /**
   * Handle keyboard activation (Enter/Space) identically to click.
   */
  onKeydown(indicator: StatusIndicator, event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.togglePopover(indicator, event);
    } else if (event.key === 'Escape') {
      if (this.openPopoverFor() !== null) {
        event.preventDefault();
        event.stopPropagation();
        this.closePopoverAndRestoreFocus();
      }
    }
  }

  /**
   * Close the current popover and restore focus to the originating button within 100ms.
   */
  closePopoverAndRestoreFocus(): void {
    const current = this.openPopoverFor();
    this.closePopover();
    if (current) {
      this.restoreFocus(current);
    }
  }

  /**
   * Close popover without explicit focus restore (e.g., when switching indicators).
   */
  closePopover(): void {
    this.openPopoverFor.set(null);
    this.disposeOverlay();
  }

  /**
   * Handle click outside popover to close it.
   */
  onOutsideClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target) return;
    if (
      this.openPopoverFor() !== null &&
      !target.closest('.status-cluster-btn') &&
      !target.closest('.status-popover-content')
    ) {
      this.closePopoverAndRestoreFocus();
    }
  }

  /**
   * Handle escape key at the document level for popover close.
   */
  onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.openPopoverFor() !== null) {
      event.preventDefault();
      this.closePopoverAndRestoreFocus();
    }
  }

  /**
   * Get popover body text for a given indicator.
   */
  getPopoverBody(indicator: StatusIndicator): string {
    switch (indicator) {
      case 'clearance':
        return this.clearancePopoverBody();
      case 'node':
        return this.activeNodePopoverBody();
      case 'encryption':
        return this.encryptionPopoverBody();
    }
  }

  /**
   * Get tooltip text for a given indicator (used for matTooltip binding).
   */
  getTooltipText(indicator: StatusIndicator): string {
    switch (indicator) {
      case 'clearance':
        return this.clearanceTooltip();
      case 'node':
        return this.activeNodeTooltip();
      case 'encryption':
        return this.encryptionTooltip();
    }
  }

  private restoreFocus(indicator: StatusIndicator): void {
    // Restore focus within 100ms
    setTimeout(() => {
      const buttons = this.indicatorBtns?.toArray();
      if (!buttons) return;
      const index = indicator === 'clearance' ? 0 : indicator === 'node' ? 1 : 2;
      buttons[index]?.nativeElement.focus();
    }, 0);
  }

  private disposeOverlay(): void {
    if (this.overlayRef) {
      this.overlayRef.dispose();
      this.overlayRef = null;
    }
  }
}
