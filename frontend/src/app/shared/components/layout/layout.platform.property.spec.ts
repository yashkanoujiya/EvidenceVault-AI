/**
 * Property 15: Cmd/Ctrl+K platform invariant
 *
 * For any sequence of modifierLabel reads, the value never changes within
 * a session. PlatformDetectorService.isMac() returns a consistent value
 * across multiple calls.
 *
 * **Validates: Requirements 1.7**
 */
import { TestBed } from '@angular/core/testing';
import * as fc from 'fast-check';
import { PlatformDetectorService } from '../../../core/services/platform-detector.service';

describe('Property 15: Cmd/Ctrl+K platform invariant', () => {
  let service: PlatformDetectorService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [PlatformDetectorService]
    });
    service = TestBed.inject(PlatformDetectorService);
  });

  it('isMac() returns the same value across any number of sequential calls within a session', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 500 }), // number of reads in the sequence
        (numReads) => {
          // Read the value once as the reference
          const firstValue = service.isMac();

          // Assert all subsequent reads return the same value
          for (let i = 1; i < numReads; i++) {
            if (service.isMac() !== firstValue) {
              return false;
            }
          }

          return true;
        }
      ),
      { numRuns: 100 }
    );
  });

  it('modifierLabel derived from isMac() is stable across reads', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 500 }), // number of reads
        (numReads) => {
          // Derive the modifier label as the LayoutComponent does
          const getModifierLabel = () => service.isMac() ? '⌘K' : 'Ctrl+K';

          const firstLabel = getModifierLabel();

          // Assert all subsequent derivations return the same label
          for (let i = 1; i < numReads; i++) {
            if (getModifierLabel() !== firstLabel) {
              return false;
            }
          }

          // Verify the label is one of the two valid values
          if (firstLabel !== '⌘K' && firstLabel !== 'Ctrl+K') {
            return false;
          }

          return true;
        }
      ),
      { numRuns: 100 }
    );
  });
});
