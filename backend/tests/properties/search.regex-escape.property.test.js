/**
 * Property Test: Search regex-escape safety (Property 4)
 *
 * Generates arbitrary strings of length [2, 200] including regex meta-characters
 * and asserts that:
 *   1. escapeRegex never throws when constructing a RegExp from the result
 *   2. The search controller never returns HTTP 500 for any valid-length input
 *
 * **Validates: Requirements 3.5, 3.9**
 */

const fc = require('fast-check');
const { escapeRegex } = require('../../src/services/search.service');
const { search } = require('../../src/controllers/search.controller');

// Mock the search service's search function (not escapeRegex) for controller tests
jest.mock('../../src/services/search.service', () => {
  const actual = jest.requireActual('../../src/services/search.service');
  return {
    ...actual,
    search: jest.fn().mockResolvedValue({ results: {}, totals: {} })
  };
});

// Regex meta-characters that should be safely escaped
const REGEX_META_CHARS = '.*+?^${}()|[]\\';

/**
 * Custom arbitrary that generates strings of length [2, 200] with a high
 * density of regex meta-characters mixed with normal characters.
 */
const regexHeavyString = fc.stringOf(
  fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom(...REGEX_META_CHARS.split('')) },
    { weight: 2, arbitrary: fc.char() },
    { weight: 1, arbitrary: fc.unicode() }
  ),
  { minLength: 2, maxLength: 200 }
);

describe('Property 4: Search regex-escape safety', () => {
  // ─── Property 4a: escapeRegex always produces a valid RegExp ────────────────

  it('escapeRegex(q) always produces a string that can construct a valid RegExp without throwing', () => {
    fc.assert(
      fc.property(regexHeavyString, (input) => {
        const escaped = escapeRegex(input);
        // Must not throw
        const regex = new RegExp(escaped, 'i');
        // The regex must be a valid RegExp instance
        expect(regex).toBeInstanceOf(RegExp);
      }),
      { numRuns: 200, verbose: true }
    );
  });

  // ─── Property 4b: escapeRegex output matches the literal input ──────────────

  it('escapeRegex(q) matches the original literal string when used as a regex', () => {
    fc.assert(
      fc.property(regexHeavyString, (input) => {
        const escaped = escapeRegex(input);
        const regex = new RegExp(escaped, 'i');
        // The regex should match the original string as a literal substring
        expect(regex.test(input)).toBe(true);
      }),
      { numRuns: 200, verbose: true }
    );
  });

  // ─── Property 4c: GET /api/search never returns 500 ────────────────────────

  it('GET /api/search never returns 500 for any string of length [2, 200]', async () => {
    await fc.assert(
      fc.asyncProperty(regexHeavyString, async (input) => {
        const req = {
          query: { q: input },
          user: { userId: 'user1', role: 'investigator', email: 'test@test.com' }
        };
        const res = {
          status: jest.fn().mockReturnThis(),
          json: jest.fn().mockReturnThis()
        };
        const next = jest.fn();

        await search(req, res, next);

        // The response should be 200 (valid query) or next called with a 400
        // but NEVER a 500 (unhandled crash from regex construction)
        if (next.called || next.mock.calls.length > 0) {
          const err = next.mock.calls[0][0];
          // If an error was passed to next, it should be a 400 validation error,
          // never a 500 server error
          expect(err.statusCode).not.toBe(500);
          if (err.statusCode) {
            expect(err.statusCode).toBe(400);
          }
        } else {
          expect(res.status).toHaveBeenCalledWith(200);
        }
      }),
      { numRuns: 200, verbose: true }
    );
  });

  // ─── Property 4d: escapeRegex handles pure meta-character strings ───────────

  it('escapeRegex handles strings composed entirely of regex meta-characters', () => {
    const pureMetaString = fc.stringOf(
      fc.constantFrom(...REGEX_META_CHARS.split('')),
      { minLength: 2, maxLength: 200 }
    );

    fc.assert(
      fc.property(pureMetaString, (input) => {
        const escaped = escapeRegex(input);
        // Must not throw
        const regex = new RegExp(escaped, 'i');
        expect(regex).toBeInstanceOf(RegExp);
        // Must match the original literal
        expect(regex.test(input)).toBe(true);
      }),
      { numRuns: 100, verbose: true }
    );
  });
});
