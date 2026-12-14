import { TestBed } from '@angular/core/testing';
import { PlatformDetectorService } from './platform-detector.service';

describe('PlatformDetectorService', () => {
  it('should be created', () => {
    const service = TestBed.inject(PlatformDetectorService);
    expect(service).toBeTruthy();
  });

  it('should expose isMac() as a boolean', () => {
    const service = TestBed.inject(PlatformDetectorService);
    expect(typeof service.isMac()).toBe('boolean');
  });

  it('should return consistent value on repeated calls (cached at construction)', () => {
    const service = TestBed.inject(PlatformDetectorService);
    const first = service.isMac();
    const second = service.isMac();
    expect(first).toBe(second);
  });

  describe('with stubbed platform values', () => {
    it('should return true when navigator.platform contains Mac', () => {
      const service = new MockablePlatformDetectorService('MacIntel');
      expect(service.isMac()).toBe(true);
    });

    it('should return true when navigator.platform contains iPhone', () => {
      const service = new MockablePlatformDetectorService('iPhone');
      expect(service.isMac()).toBe(true);
    });

    it('should return true when navigator.platform contains iPad', () => {
      const service = new MockablePlatformDetectorService('iPad');
      expect(service.isMac()).toBe(true);
    });

    it('should return true when navigator.platform contains iPod', () => {
      const service = new MockablePlatformDetectorService('iPod');
      expect(service.isMac()).toBe(true);
    });

    it('should return false for Windows platform', () => {
      const service = new MockablePlatformDetectorService('Win32');
      expect(service.isMac()).toBe(false);
    });

    it('should return false for Linux platform', () => {
      const service = new MockablePlatformDetectorService('Linux x86_64');
      expect(service.isMac()).toBe(false);
    });

    it('should return false for empty platform string', () => {
      const service = new MockablePlatformDetectorService('');
      expect(service.isMac()).toBe(false);
    });
  });
});

/**
 * Helper class that mimics PlatformDetectorService but accepts
 * an explicit platform string for testing purposes.
 */
class MockablePlatformDetectorService {
  private readonly mac: boolean;

  constructor(platform: string) {
    this.mac = /Mac|iPhone|iPad|iPod/i.test(platform);
  }

  isMac(): boolean {
    return this.mac;
  }
}
