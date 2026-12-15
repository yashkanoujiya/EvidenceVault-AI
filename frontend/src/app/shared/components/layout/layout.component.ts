import {
  Component, OnInit, OnDestroy, signal, computed, ChangeDetectionStrategy,
  HostListener, inject, ViewChild
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  RouterModule, Router, NavigationStart, NavigationEnd,
  NavigationCancel, NavigationError
} from '@angular/router';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatMenuModule } from '@angular/material/menu';
import { MatDividerModule } from '@angular/material/divider';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { Subject, takeUntil } from 'rxjs';
import { AuthService, User } from '../../../core/services/auth.service';
import { NotificationService } from '../../../core/services/notification.service';
import { PlatformDetectorService } from '../../../core/services/platform-detector.service';
import { HeaderSearchBarComponent } from './header-search-bar/header-search-bar.component';
import { StatusClusterComponent } from './status-cluster/status-cluster.component';
import { NotificationBellComponent } from './notification-bell/notification-bell.component';
import { NotificationPanelComponent } from './notification-panel/notification-panel.component';
import { GlobalSearchOverlayComponent } from './global-search-overlay/global-search-overlay.component';

interface NavItem {
  label: string;
  icon: string;
  route: string;
  roles: string[];
}

@Component({
  selector: 'app-layout',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    MatIconModule,
    MatButtonModule,
    MatMenuModule,
    MatDividerModule,
    MatProgressBarModule,
    HeaderSearchBarComponent,
    StatusClusterComponent,
    NotificationBellComponent,
    NotificationPanelComponent
  ],
  templateUrl: './layout.component.html',
  styleUrl: './layout.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class LayoutComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();

  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly breakpointObserver = inject(BreakpointObserver);
  private readonly notificationService = inject(NotificationService);
  private readonly platformDetector = inject(PlatformDetectorService);
  private readonly dialog = inject(MatDialog);

  @ViewChild(HeaderSearchBarComponent) headerSearchBar?: HeaderSearchBarComponent;
  @ViewChild(NotificationBellComponent) notificationBellRef?: NotificationBellComponent;

  /** Track the open overlay dialog ref to prevent double-open */
  private searchOverlayRef: MatDialogRef<GlobalSearchOverlayComponent> | null = null;

  currentUser = signal<User | null>(null);
  isMobile = signal(false);
  sidenavOpened = signal(true);
  routeLoading = signal(false);

  private readonly allNavItems: NavItem[] = [
    { label: 'Dashboard',      icon: 'dashboard',             route: '/dashboard',      roles: ['investigator', 'reviewer', 'admin'] },
    { label: 'Investigations', icon: 'folder_managed',        route: '/investigations', roles: ['investigator', 'admin'] },
    { label: 'Evidence',       icon: 'inventory_2',           route: '/evidence',       roles: ['investigator', 'admin'] },
    { label: 'Analysis',       icon: 'psychology',            route: '/analysis',       roles: ['investigator', 'admin'] },
    { label: 'Reports',        icon: 'description',           route: '/reports',        roles: ['investigator', 'reviewer', 'admin'] },
    { label: 'Audit Trail',    icon: 'history_edu',           route: '/audit',          roles: ['reviewer', 'admin'] },
    { label: 'Admin',          icon: 'admin_panel_settings', route: '/admin',          roles: ['admin'] }
  ];

  visibleNavItems = computed(() => {
    const user = this.currentUser();
    if (!user) return [];
    return this.allNavItems.filter(item => item.roles.includes(user.role));
  });

  // ===========================================================================
  // Interactive header controls — wired to real backend services.
  // ===========================================================================

  readonly isMac: boolean = this.platformDetector.isMac();

  /** Platform-appropriate modifier key label for the search shortcut */
  readonly modifierLabel = computed(() => this.platformDetector.isMac() ? '⌘K' : 'Ctrl+K');

  // --- Search overlay -------------------------------------------------------
  // --- Notifications --------------------------------------------------------
  readonly notificationOpen = signal(false);

  ngOnInit(): void {
    this.authService.currentUser$
      .pipe(takeUntil(this.destroy$))
      .subscribe(user => this.currentUser.set(user));

    this.breakpointObserver
      .observe([Breakpoints.Handset, Breakpoints.TabletPortrait])
      .pipe(takeUntil(this.destroy$))
      .subscribe(result => {
        this.isMobile.set(result.matches);
        this.sidenavOpened.set(!result.matches);
      });

    this.router.events
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        if (event instanceof NavigationStart) this.routeLoading.set(true);
        else if (
          event instanceof NavigationEnd ||
          event instanceof NavigationCancel ||
          event instanceof NavigationError
        ) this.routeLoading.set(false);
      });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  toggleSidenav(): void {
    this.sidenavOpened.update(v => !v);
  }

  logout(): void {
    this.authService.logout().subscribe({
      next: () => this.router.navigate(['/auth/login']),
      error: () => this.router.navigate(['/auth/login'])
    });
  }

  getUserDisplayName(): string {
    const user = this.currentUser();
    if (!user) return '';
    return [user.firstName, user.lastName].filter(Boolean).join(' ') || this.getUserRoleLabel() || 'Account';
  }

  getUserRoleLabel(): string {
    const user = this.currentUser();
    return user ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : '';
  }

  // --- Search ---------------------------------------------------------------
  openSearch(): void {
    if (this.searchOverlayRef || !this.currentUser()) return;
    this.searchOverlayRef = this.dialog.open(GlobalSearchOverlayComponent, {
      panelClass: 'ev-search-dialog',
      autoFocus: false,
      restoreFocus: false,
      hasBackdrop: true,
      width: '640px',
      maxWidth: '90vw'
    });
    this.searchOverlayRef.afterClosed().subscribe(() => {
      this.searchOverlayRef = null;
      // Restore focus to search bar or fallback to body (Requirement 10.3)
      this.restoreFocusToSearchBar();
    });
  }

  closeSearch(): void {
    if (this.searchOverlayRef) {
      this.searchOverlayRef.close();
    }
  }

  /** Restore focus to the search bar trigger within 100ms, fallback to body */
  private restoreFocusToSearchBar(): void {
    setTimeout(() => {
      if (this.headerSearchBar) {
        this.headerSearchBar.focus();
      } else {
        document.body.focus();
      }
    }, 0);
  }

  // --- Notifications --------------------------------------------------------
  toggleNotificationPanel(): void {
    const next = !this.notificationOpen();
    this.notificationOpen.set(next);
    if (next) this.notificationService.refreshList(20);
  }
  closeNotificationPanel(): void {
    this.notificationOpen.set(false);
    // Restore focus to the bell within 100ms (Requirement 10.3)
    setTimeout(() => {
      if (this.notificationBellRef) {
        this.notificationBellRef.focus();
      } else {
        document.body.focus();
      }
    }, 0);
  }

  // --- Global keybindings ---------------------------------------------------
  @HostListener('window:keydown', ['$event'])
  onWindowKeydown(event: KeyboardEvent): void {
    if (!this.currentUser()) return;

    const target = event.target as HTMLElement | null;
    const tag = target?.tagName?.toLowerCase();
    const isEditable =
      tag === 'input' ||
      tag === 'textarea' ||
      target?.isContentEditable === true;

    const modifier = this.isMac ? event.metaKey : event.ctrlKey;
    const isCmdK = modifier && event.key.toLowerCase() === 'k';

    // Non-Cmd+K events: never consume (no preventDefault/stopPropagation) — Requirement 12.6
    if (!isCmdK) {
      // Only handle Escape for closing open elements (no preventDefault needed for Escape)
      if (event.key === 'Escape') {
        if (this.searchOverlayRef) {
          this.closeSearch();
        } else if (this.notificationOpen()) {
          this.closeNotificationPanel();
        }
      }
      return;
    }

    // Cmd+K: skip if focus is in a text input/textarea/contenteditable — Requirement 1.3
    if (isEditable) return;

    // Prevent browser default for Cmd+K — Requirement 1.3
    event.preventDefault();

    // Toggle overlay open/close — Requirements 1.2, 1.5
    if (this.searchOverlayRef) {
      this.closeSearch();
    } else {
      this.openSearch();
    }
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (
      this.notificationOpen() &&
      !target.closest('app-notification-bell') &&
      !target.closest('app-notification-panel')
    ) {
      this.closeNotificationPanel();
    }
  }
}
