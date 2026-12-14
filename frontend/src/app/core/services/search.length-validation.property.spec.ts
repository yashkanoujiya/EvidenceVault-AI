/**
 * Property 2: Search query length validation
 *
 * For any arbitrary string, the SearchService only calls the API
 * when the trimmed length is in [2, 200].
 *
 * **Validates: Requirements 2.2, 2.3, 2.4, 3.5**
 */
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import * as fc from 'fast-check';
import { SearchService } from './search.service';
import { ApiService } from './api.service';

describe('Property 2: Search query length validation', () => {
  let searchService: SearchService;
  let apiGetSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();

    apiGetSpy = vi.fn().mockReturnValue(new Subject().asObservable());

    TestBed.configureTestingModule({
      providers: [
        SearchService,
        { provide: ApiService, useValue: { get: apiGetSpy } }
      ]
    });

    searchService = TestBed.inject(SearchService);
  });

  afterEach(() => {
    searchService.reset();
    vi.useRealTimers();
  });

  it('API is called iff trimmed query length is in [2, 200]', () => {
    // Generate test cases up front, then run them sequentially with fake timers
    const testCases = fc.sample(fc.string({ minLength: 0, maxLength: 250 }), 200);

    for (const rawQuery of testCases) {
      // Reset spy for each test case
      apiGetSpy.mockClear();
      apiGetSpy.mockReturnValue(new Subject().asObservable());

      // Reset service state and create a fresh input subject
      searchService.reset();
      const input$ = new Subject<string>();
      searchService.query(input$);

      // Emit the raw query
      input$.next(rawQuery);

      // Advance past the 250ms debounce
      vi.advanceTimersByTime(300);

      const trimmedLength = rawQuery.trim().length;
      const shouldCallApi = trimmedLength >= 2 && trimmedLength <= 200;

      if (shouldCallApi) {
        // API should be called with the trimmed query
        expect(apiGetSpy).toHaveBeenCalledTimes(1);
        expect(apiGetSpy).toHaveBeenCalledWith('/search', expect.objectContaining({ q: rawQuery.trim() }));
      } else {
        // API should NOT be called
        expect(apiGetSpy).not.toHaveBeenCalled();
      }

      // Clean up
      input$.complete();
    }
  });
});
