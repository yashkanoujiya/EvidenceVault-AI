import { Injectable, inject, signal } from '@angular/core';
import { ApiService, ApiError } from './api.service';
import { AuthService } from './auth.service';
import { SessionInfo } from './types';

export type { SessionInfo } from './types';

/**
 * SessionInfoService — backs the StatusCluster.
 *
 * Loads /api/session/info once per authenticated session. While the request is
 * in flight or has errored, `info()` stays null so the UI keeps rendering its
 * placeholder labels.
 */
@Injectable({ providedIn: 'root' })
export class SessionInfoService {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);

  readonly info = signal<SessionInfo | null>(null);
  readonly error = signal<ApiError | null>(null);

  constructor() {
    this.auth.currentUser$.subscribe(user => {
      if (user) {
        this.load();
      } else {
        this.info.set(null);
        this.error.set(null);
      }
    });
  }

  load(): void {
    this.error.set(null);
    this.api.get<SessionInfo>('/session/info').subscribe({
      next: data => {
        this.info.set(data);
        this.error.set(null);
      },
      error: (err: ApiError) => {
        this.info.set(null);
        this.error.set(err);
      }
    });
  }
}
