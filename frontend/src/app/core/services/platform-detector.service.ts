import { Injectable } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class PlatformDetectorService {
  private readonly mac: boolean;

  constructor() {
    const platform = typeof navigator !== 'undefined' ? navigator.platform || '' : '';
    this.mac = /Mac|iPhone|iPad|iPod/i.test(platform);
  }

  isMac(): boolean {
    return this.mac;
  }
}
