import {
  Component,
  ChangeDetectionStrategy,
  Input,
  Output,
  EventEmitter,
  ViewChild,
  ElementRef,
  inject,
  signal,
  OnInit,
  OnDestroy
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { BreakpointObserver, Breakpoints } from '@angular/cdk/layout';
import { Subject, takeUntil } from 'rxjs';

@Component({
  selector: 'app-header-search-bar',
  standalone: true,
  imports: [CommonModule, MatIconModule],
  templateUrl: './header-search-bar.component.html',
  styleUrl: './header-search-bar.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class HeaderSearchBarComponent implements OnInit, OnDestroy {
  private readonly breakpointObserver = inject(BreakpointObserver);
  private readonly destroy$ = new Subject<void>();

  /** Platform-appropriate shortcut label, e.g. "⌘K" or "Ctrl+K" */
  @Input() modifierLabel = '';

  /** Whether the button is disabled (e.g. user is unauthenticated) */
  @Input() disabled = false;

  /** Emitted when the user activates the search bar (click, Enter, Space) */
  @Output() open = new EventEmitter<void>();

  @ViewChild('searchButton', { static: true })
  private searchButtonRef!: ElementRef<HTMLButtonElement>;

  /** Whether the viewport is mobile (Handset or TabletPortrait) */
  readonly isMobile = signal(false);

  ngOnInit(): void {
    this.breakpointObserver
      .observe([Breakpoints.Handset, Breakpoints.TabletPortrait])
      .pipe(takeUntil(this.destroy$))
      .subscribe(result => this.isMobile.set(result.matches));
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** Public focus method for focus restoration from parent */
  focus(): void {
    this.searchButtonRef?.nativeElement?.focus();
  }

  onActivate(): void {
    if (this.disabled) return;
    this.open.emit();
  }
}
