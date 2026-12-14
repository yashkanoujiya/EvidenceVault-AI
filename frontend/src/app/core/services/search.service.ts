import { Injectable, inject, signal } from '@angular/core';
import { Observable, Subject, of } from 'rxjs';
import {
  catchError,
  debounceTime,
  distinctUntilChanged,
  map,
  switchMap,
  takeUntil,
  tap,
  timeout
} from 'rxjs/operators';
import { ApiService } from './api.service';
import { SearchResults } from './types';

export type { SearchableEntity, SearchResultItem, SearchResults } from './types';

const EMPTY_RESULTS: SearchResults = { results: {}, totals: {} };

/**
 * SearchService — backs GlobalSearchOverlay.
 *
 * Public API:
 *   - results(): latest successful results (kept on transient error)
 *   - loading(): true while a request is in flight
 *   - error():   non-null when the most recent request failed
 *   - query(input$): wire an Observable of keystrokes into the debounce/cancel pipeline
 *
 * Behaviour:
 *   - 250 ms debounce, distinct-until-changed on the trimmed value
 *   - skips API calls when trimmed length is outside [2, 200]
 *   - switchMap cancels in-flight requests on new keystrokes
 *   - 10 s timeout per request
 *   - on error, retains the previous results value (Requirement 2.13)
 */
@Injectable({ providedIn: 'root' })
export class SearchService {
  private readonly api = inject(ApiService);

  /** Latest successful search results. Preserved across errors (Req 2.13). */
  readonly results = signal<SearchResults>(EMPTY_RESULTS);

  /** True while a Search_API request is in flight (Req 2.15). */
  readonly loading = signal(false);

  /** Non-null when the most recent request failed or query is invalid (Req 2.13, 2.14). */
  readonly error = signal<string | null>(null);

  private readonly cancel$ = new Subject<void>();

  /**
   * Subscribe to `input$` and drive the search pipeline. Idempotent — calling
   * with a fresh subject cancels any prior subscription via cancel$.
   *
   * Pipeline: debounce(250ms) → trim → distinctUntilChanged → length gate → switchMap(API)
   *
   * Requirements: 2.1, 2.2, 2.3, 2.4, 2.13, 2.14, 2.15, 2.16
   */
  query(input$: Observable<string>): void {
    this.cancel$.next();

    input$
      .pipe(
        takeUntil(this.cancel$),
        debounceTime(250),                 // Req 2.1: 250ms debounce
        map(s => s.trim()),                // Trim whitespace
        distinctUntilChanged(),            // Skip duplicate trimmed values
        tap(trimmed => {
          if (trimmed.length === 0) {
            // Empty input: clear everything
            this.error.set(null);
            this.loading.set(false);
            this.results.set(EMPTY_RESULTS);
          } else if (trimmed.length < 2) {
            // Req 2.3: too short — hint is shown by component, don't call API
            this.error.set(null);
            this.loading.set(false);
          } else if (trimmed.length > 200) {
            // Req 2.4: too long — set error, don't call API, retain input
            this.error.set('Query is too long. Maximum 200 characters.');
            this.loading.set(false);
          } else {
            // Req 2.15: valid length — show loading, clear error
            this.error.set(null);
            this.loading.set(true);
          }
        }),
        switchMap(trimmed => {             // Req 2.16: cancel-previous via switchMap
          if (trimmed.length < 2 || trimmed.length > 200) {
            return of(null);               // Length gate: skip API call
          }
          return this.api
            .get<SearchResults>('/search', { q: trimmed, limit: 10 }) // Req 2.2
            .pipe(
              timeout(10_000),             // Req 2.14: 10s timeout
              catchError(err => {
                const message = this.extractErrorMessage(err);
                this.error.set(message);   // Req 2.13: set error, preserve results
                this.loading.set(false);
                return of(null);
              })
            );
        })
      )
      .subscribe(response => {
        if (response) {
          this.results.set(response);
          this.error.set(null);
          this.loading.set(false);
        }
        // null response (from length gate or error) — results preserved (Req 2.13)
      });
  }

  /** Reset service state and cancel active subscription. */
  reset(): void {
    this.cancel$.next();
    this.results.set(EMPTY_RESULTS);
    this.error.set(null);
    this.loading.set(false);
  }

  /**
   * Extract a user-friendly error message from the caught error.
   * Handles RxJS TimeoutError (name === 'TimeoutError') and ApiError shapes.
   */
  private extractErrorMessage(err: unknown): string {
    if (err && typeof err === 'object') {
      // RxJS timeout operator throws an error with name 'TimeoutError'
      if ('name' in err && (err as { name: string }).name === 'TimeoutError') {
        return 'Search timed out. Please try again.';
      }
      const apiErr = err as { error?: string; message?: string };
      if (apiErr.error) {
        return apiErr.error;
      }
      if (apiErr.message) {
        return apiErr.message;
      }
    }
    return 'Search could not be completed.';
  }
}
