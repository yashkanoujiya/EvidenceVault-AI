import {
  Component,
  ChangeDetectionStrategy,
  inject,
  signal,
  computed,
  AfterViewInit,
  OnInit,
  OnDestroy,
  ViewChild,
  ElementRef,
  QueryList,
  ViewChildren
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormControl } from '@angular/forms';
import { MatDialogRef, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { Router } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';

import { SearchService } from '../../../../core/services/search.service';
import { SearchResultItem, SearchableEntity } from '../../../../core/services/types';

/** Group definition for rendering results in a fixed order. */
interface ResultGroup {
  key: SearchableEntity;
  label: string;
  icon: string;
  items: SearchResultItem[];
}

/**
 * GlobalSearchOverlayComponent — Full-screen search overlay opened as a MatDialog.
 *
 * Responsibilities:
 * - Provide a search input bound to SearchService via reactive form control
 * - Display grouped results (evidence → investigations → reports → audit_log), omitting empty groups
 * - Implement keyboard navigation: ArrowDown/ArrowUp across groups, Enter to navigate, Escape to close
 * - Show loading indicator, empty-state (plain text), error message (preserving previous results)
 * - Show hints for < 2 chars or > 200 chars
 * - Focus input on open within 100ms via requestAnimationFrame
 * - Responsive: full-width on mobile via BreakpointObserver
 *
 * Requirements: 1.4, 1.5, 1.6, 2.1, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.13, 2.14, 2.15, 10.2, 10.6, 11.3, 11.5, 11.6
 */
@Component({
  selector: 'app-global-search-overlay',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatDialogModule,
    MatIconModule,
    MatProgressSpinnerModule
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './global-search-overlay.component.html',
  styleUrl: './global-search-overlay.component.scss'
})
export class GlobalSearchOverlayComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly dialogRef = inject(MatDialogRef<GlobalSearchOverlayComponent>);
  private readonly searchService = inject(SearchService);
  private readonly router = inject(Router);
  private readonly breakpointObserver = inject(BreakpointObserver);
  private readonly destroy$ = new Subject<void>();

  /** The search input's reactive form control */
  readonly searchControl = new FormControl('', { nonNullable: true });

  /** Internal subject piping form control values into SearchService */
  private readonly input$ = new Subject<string>();

  @ViewChild('searchInput') searchInputRef!: ElementRef<HTMLInputElement>;
  @ViewChildren('resultItem') resultItems!: QueryList<ElementRef<HTMLElement>>;

  /** Heading ID for aria-labelledby */
  readonly headingId = 'global-search-overlay-heading';

  /** Whether the viewport is mobile */
  readonly isMobile = signal(false);

  /** Active result index for keyboard navigation (-1 means input is focused) */
  readonly activeIndex = signal(-1);

  // --- Delegate signals from SearchService ---
  readonly loading = this.searchService.loading;
  readonly error = this.searchService.error;

  /** Trimmed query for display purposes */
  readonly trimmedQuery = computed(() => this.searchControl.value.trim());

  readonly tooShort = computed(() => {
    const len = this.trimmedQuery().length;
    return len > 0 && len < 2;
  });

  readonly tooLong = computed(() => this.trimmedQuery().length > 200);

  /** All result groups in display order, omitting empty ones */
  readonly resultGroups = computed<ResultGroup[]>(() => {
    const results = this.searchService.results();
    const groups: ResultGroup[] = [];

    const defs: { key: SearchableEntity; label: string; icon: string }[] = [
      { key: 'evidence', label: 'Evidence', icon: 'inventory_2' },
      { key: 'investigation', label: 'Investigations', icon: 'folder_managed' },
      { key: 'report', label: 'Reports', icon: 'description' },
      { key: 'audit_log', label: 'Audit Log', icon: 'history_edu' }
    ];

    for (const def of defs) {
      const items = results.results[def.key];
      if (items && items.length > 0) {
        groups.push({ ...def, items });
      }
    }
    return groups;
  });

  /** Flat list of all result items for keyboard navigation indexing */
  readonly flatResults = computed<SearchResultItem[]>(() => {
    return this.resultGroups().flatMap(g => g.items);
  });

  /** Whether there are zero results across all groups (after a successful search) */
  readonly isEmpty = computed(() => {
    const trimmed = this.trimmedQuery();
    return (
      trimmed.length >= 2 &&
      trimmed.length <= 200 &&
      !this.loading() &&
      !this.error() &&
      this.flatResults().length === 0
    );
  });

  /** Whether to show the hint message */
  readonly showHint = computed(() => this.tooShort() || this.tooLong());

  /** Hint message text */
  readonly hintMessage = computed(() => {
    if (this.tooShort()) return 'Type at least 2 characters to search.';
    if (this.tooLong()) return 'Query is too long. Maximum 200 characters.';
    return '';
  });

  ngOnInit(): void {
    // Wire search service pipeline
    this.searchService.query(this.input$.asObservable());

    // Subscribe to form control value changes and pipe into input$
    this.searchControl.valueChanges
      .pipe(takeUntil(this.destroy$))
      .subscribe(value => {
        this.input$.next(value);
        // Reset active index when query changes
        this.activeIndex.set(-1);
      });

    // Responsive breakpoint observation
    this.breakpointObserver
      .observe([Breakpoints.Handset, Breakpoints.TabletPortrait])
      .pipe(takeUntil(this.destroy$))
      .subscribe(result => this.isMobile.set(result.matches));
  }

  ngAfterViewInit(): void {
    // Req 1.6: Focus input within 100ms via requestAnimationFrame
    requestAnimationFrame(() => {
      this.searchInputRef?.nativeElement?.focus();
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.input$.complete();
  }

  // --- Keyboard navigation ---

  onInputKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const flat = this.flatResults();
      if (flat.length > 0) {
        this.activeIndex.set(0);
        this.focusResultAt(0);
      }
    } else if (event.key === 'Escape') {
      this.close();
    }
  }

  onResultKeydown(event: KeyboardEvent, index: number): void {
    const flat = this.flatResults();

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (index < flat.length - 1) {
        this.activeIndex.set(index + 1);
        this.focusResultAt(index + 1);
      }
      // Req 2.8: At last item, retain focus (no-op)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (index === 0) {
        // Req 2.9: Back to search input from first item
        this.activeIndex.set(-1);
        this.searchInputRef?.nativeElement?.focus();
      } else {
        this.activeIndex.set(index - 1);
        this.focusResultAt(index - 1);
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.activateResult(flat[index]);
    } else if (event.key === 'Escape') {
      this.close();
    }
  }

  /** Navigate to a result item's route and close the dialog */
  activateResult(item: SearchResultItem): void {
    this.close();
    if (item.route) {
      this.router.navigateByUrl(item.route);
    }
  }

  /** Close the dialog (Escape or programmatic) */
  close(): void {
    this.dialogRef.close();
  }

  /** Get the icon for a specific entity type */
  getEntityIcon(type: SearchableEntity): string {
    switch (type) {
      case 'evidence': return 'inventory_2';
      case 'investigation': return 'folder_managed';
      case 'report': return 'description';
      case 'audit_log': return 'history_edu';
      default: return 'search';
    }
  }

  /**
   * Compute a flat index from a group index and item index within that group.
   * Used for keyboard navigation tracking.
   */
  getFlatIndex(groupIndex: number, itemIndex: number): number {
    const groups = this.resultGroups();
    let flatIdx = 0;
    for (let i = 0; i < groupIndex; i++) {
      flatIdx += groups[i].items.length;
    }
    return flatIdx + itemIndex;
  }

  /** Track by function for result groups */
  trackByGroup(_index: number, group: ResultGroup): string {
    return group.key;
  }

  /** Track by function for result items */
  trackByItem(_index: number, item: SearchResultItem): string {
    return item.id;
  }

  private focusResultAt(index: number): void {
    // Use setTimeout to allow Angular to render the DOM before focusing
    setTimeout(() => {
      const items = this.resultItems?.toArray();
      if (items && items[index]) {
        items[index].nativeElement.focus();
      }
    }, 0);
  }
}
