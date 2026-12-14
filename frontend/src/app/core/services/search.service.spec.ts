import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { signal } from '@angular/core';
import { Subject, of, throwError, NEVER } from 'rxjs';
import { SearchService } from './search.service';
import { ApiService } from './api.service';
import { SearchResults } from './types';

/**
 * SearchService unit tests.
 *
 * Validates:
 * - Req 2.1: 250ms debounce + cancel-previous
 * - Req 2.13: Error preserves prior results
 * - Req 2.14: 10s timeout
 * - Req 2.16: switchMap cancel-previous behavior
 *
 * Uses vitest fake timers to control RxJS timing (debounceTime, timeout)
 * without requiring zone.js/testing.
 */

describe('SearchService', () => {
  let service: SearchService;
  let apiGetSpy: ReturnType<typeof vi.fn>;
  let input$: Subject<string>;

  const EMPTY_RESULTS: SearchResults = { results: {}, totals: {} };

  const MOCK_RESULTS: SearchResults = {
    results: {
      evidence: [
        { id: '1', type: 'evidence', title: 'Test Evidence', subtitle: 'Sub', route: '/evidence/1' }
      ]
    },
    totals: { evidence: 1 }
  };

  beforeEach(() => {
    vi.useFakeTimers();
    apiGetSpy = vi.fn().mockReturnValue(NEVER);

    // Directly construct SearchService with a mocked ApiService via reflection
    // since the service uses inject() we need to mock it properly
    const mockApiService = { get: apiGetSpy } as unknown as ApiService;

    // Use Object.create to construct the service and manually set dependencies
    service = Object.create(SearchService.prototype);
    // Access private field via bracket notation to inject the mock
    (service as any).api = mockApiService;
    // Re-initialize signals (they are assigned at class field level)
    (service as any).results = signal(EMPTY_RESULTS);
    (service as any).loading = signal(false);
    (service as any).error = signal(null);
    (service as any).cancel$ = new Subject<void>();

    input$ = new Subject<string>();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('debounce + cancel-previous behavior (Req 2.1, 2.16)', () => {
    it('should debounce input by 250ms before invoking API', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      input$.next('test');
      vi.advanceTimersByTime(100);
      expect(apiGetSpy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(150); // Total 250ms elapsed
      expect(apiGetSpy).toHaveBeenCalledTimes(1);
      expect(apiGetSpy).toHaveBeenCalledWith('/search', { q: 'test', limit: 10 });
    });

    it('should cancel pending debounce when a new keystroke arrives', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      input$.next('te');
      vi.advanceTimersByTime(200);
      // New keystroke arrives before 250ms completes
      input$.next('tes');
      vi.advanceTimersByTime(250);

      // Only the second query should have been sent
      expect(apiGetSpy).toHaveBeenCalledTimes(1);
      expect(apiGetSpy).toHaveBeenCalledWith('/search', { q: 'tes', limit: 10 });
    });

    it('should cancel in-flight request when a new valid query is submitted (switchMap)', () => {
      const secondResult: SearchResults = {
        results: { investigation: [{ id: '2', type: 'investigation', title: 'Second', subtitle: '', route: '/i/2' }] },
        totals: { investigation: 1 }
      };

      // First call returns a Subject that never completes (simulates in-flight)
      apiGetSpy
        .mockReturnValueOnce(new Subject<SearchResults>())
        .mockReturnValueOnce(of(secondResult));

      service.query(input$);

      // First query
      input$.next('first');
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).toHaveBeenCalledTimes(1);

      // Second query - should cancel the first via switchMap
      input$.next('second');
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).toHaveBeenCalledTimes(2);

      // Only the second result should be in the service state
      expect(service.results()).toEqual(secondResult);
    });

    it('should use distinctUntilChanged to skip duplicate trimmed values', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      input$.next('test');
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).toHaveBeenCalledTimes(1);

      // Same value after trim — should not trigger again
      input$.next('test');
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).toHaveBeenCalledTimes(1);

      // Different whitespace but same trimmed value
      input$.next('  test  ');
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('length validation gate (Req 2.2, 2.3, 2.4)', () => {
    it('should NOT call API when trimmed query is less than 2 characters', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      input$.next('a');
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).not.toHaveBeenCalled();
      expect(service.loading()).toBe(false);
    });

    it('should NOT call API when trimmed query is empty', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      input$.next('');
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).not.toHaveBeenCalled();
      expect(service.results()).toEqual(EMPTY_RESULTS);
    });

    it('should NOT call API when trimmed query exceeds 200 characters', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      const longQuery = 'a'.repeat(201);
      input$.next(longQuery);
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).not.toHaveBeenCalled();
      expect(service.error()).toBe('Query is too long. Maximum 200 characters.');
      expect(service.loading()).toBe(false);
    });

    it('should call API when trimmed query is exactly 2 characters', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      input$.next('ab');
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).toHaveBeenCalledTimes(1);
    });

    it('should call API when trimmed query is exactly 200 characters', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      const exactQuery = 'a'.repeat(200);
      input$.next(exactQuery);
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).toHaveBeenCalledTimes(1);
    });

    it('should clear results when input becomes empty', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      // First, populate results
      input$.next('test');
      vi.advanceTimersByTime(250);
      expect(service.results()).toEqual(MOCK_RESULTS);

      // Then clear input
      input$.next('');
      vi.advanceTimersByTime(250);
      expect(service.results()).toEqual(EMPTY_RESULTS);
    });

    it('should set loading=true for valid-length queries before API responds', () => {
      apiGetSpy.mockReturnValue(NEVER); // API never responds

      service.query(input$);

      input$.next('valid query');
      vi.advanceTimersByTime(250);
      expect(service.loading()).toBe(true);
    });
  });

  describe('timeout at 10s (Req 2.14)', () => {
    it('should set error when API does not respond within 10 seconds', () => {
      apiGetSpy.mockReturnValue(NEVER); // Never completes

      service.query(input$);

      input$.next('timeout test');
      vi.advanceTimersByTime(250); // debounce
      expect(service.loading()).toBe(true);

      vi.advanceTimersByTime(10_000); // 10s timeout
      expect(service.loading()).toBe(false);
      expect(service.error()).toBe('Search timed out. Please try again.');
    });

    it('should succeed when API responds before 10s', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      input$.next('fast query');
      vi.advanceTimersByTime(250);
      expect(service.results()).toEqual(MOCK_RESULTS);
      expect(service.error()).toBeNull();
      expect(service.loading()).toBe(false);
    });
  });

  describe('error preserves prior results (Req 2.13)', () => {
    it('should retain previous results when a subsequent request fails', () => {
      // First successful request
      apiGetSpy.mockReturnValueOnce(of(MOCK_RESULTS));

      service.query(input$);

      input$.next('success');
      vi.advanceTimersByTime(250);
      expect(service.results()).toEqual(MOCK_RESULTS);

      // Second request fails
      apiGetSpy.mockReturnValueOnce(throwError(() => ({ message: 'Network error' })));

      input$.next('failure');
      vi.advanceTimersByTime(250);

      // Results should still be the previous successful results
      expect(service.results()).toEqual(MOCK_RESULTS);
      expect(service.error()).toBe('Network error');
    });

    it('should clear error on next successful request', () => {
      // First request fails
      apiGetSpy.mockReturnValueOnce(throwError(() => ({ message: 'Error occurred' })));

      service.query(input$);

      input$.next('fail');
      vi.advanceTimersByTime(250);
      expect(service.error()).toBe('Error occurred');

      // Second request succeeds
      apiGetSpy.mockReturnValueOnce(of(MOCK_RESULTS));

      input$.next('succeed');
      vi.advanceTimersByTime(250);
      expect(service.error()).toBeNull();
      expect(service.results()).toEqual(MOCK_RESULTS);
    });

    it('should extract error message from ApiError shape', () => {
      apiGetSpy.mockReturnValueOnce(throwError(() => ({ error: 'Custom API error' })));

      service.query(input$);

      input$.next('test');
      vi.advanceTimersByTime(250);
      expect(service.error()).toBe('Custom API error');
    });

    it('should use fallback error message when error has no recognizable shape', () => {
      apiGetSpy.mockReturnValueOnce(throwError(() => 'string error'));

      service.query(input$);

      input$.next('test');
      vi.advanceTimersByTime(250);
      expect(service.error()).toBe('Search could not be completed.');
    });
  });

  describe('reset()', () => {
    it('should cancel active subscription and reset all state', () => {
      apiGetSpy.mockReturnValue(of(MOCK_RESULTS));

      service.query(input$);

      input$.next('test');
      vi.advanceTimersByTime(250);
      expect(service.results()).toEqual(MOCK_RESULTS);

      service.reset();

      expect(service.results()).toEqual(EMPTY_RESULTS);
      expect(service.error()).toBeNull();
      expect(service.loading()).toBe(false);

      // Further input should not trigger API calls
      input$.next('after reset');
      vi.advanceTimersByTime(250);
      expect(apiGetSpy).toHaveBeenCalledTimes(1); // Only the first call
    });
  });
});
