import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { forkJoin, of } from 'rxjs';
import { catchError, finalize } from 'rxjs/operators';

import { ApiService } from '../../../core/services/api.service';

/**
 * Shape of the `GET /api/users/stats/overview` response. See
 * `backend/src/controllers/users.controller.js#getOverviewStats`.
 */
interface AdminOverviewStats {
  users: { total: number; active: number; disabled: number; mfaEnabled: number };
  evidence: { total: number; verified: number; pending: number };
  investigations: {
    total: number;
    open: number;
    inProgress: number;
    closed: number;
  };
  audit: { last24h: number };
}

/**
 * Shape of a single audit event returned by
 * `GET /api/users/stats/recent-audit`. The backend renames the underlying
 * `timestamp` field to `createdAt` on the wire.
 */
interface AuditEventOperator {
  _id?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
}

interface AuditEvent {
  _id: string;
  actionType: string;
  outcome: 'success' | 'failure' | string;
  userId: AuditEventOperator | string | null;
  resourceType: string;
  createdAt: string;
  details?: Record<string, unknown>;
}

interface RecentAuditResponse {
  events: AuditEvent[];
}

interface KpiCard {
  icon: string;
  label: string;
  badge: string;
  value: string;
  hint: string;
}

interface SystemHealthBar {
  label: string;
  status: string;
  percent: number;
  warning?: boolean;
}

interface QuickAction {
  icon: string;
  title: string;
  hint: string;
  route: string;
  warning?: boolean;
}

/**
 * `/admin` (default) — Admin Command Center overview page.
 *
 * Pulls `GET /api/users/stats/overview` and
 * `GET /api/users/stats/recent-audit?limit=8` in parallel via `forkJoin`,
 * then renders four KPI cards, a live audit feed, a static system-
 * telemetry panel, and four quick-action tiles.
 *
 * Visual language is the existing forensic-teal palette
 * (`var(--ev-accent-primary)` etc.) sourced from `src/styles/_tokens.scss`
 * — no new design tokens are introduced.
 */
@Component({
  selector: 'app-admin-overview',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './admin-overview.component.html',
  styleUrl: './admin-overview.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AdminOverviewComponent implements OnInit {
  private readonly api = inject(ApiService);

  readonly stats = signal<AdminOverviewStats | null>(null);
  readonly auditEvents = signal<AuditEvent[]>([]);
  readonly isLoading = signal<boolean>(true);
  readonly errorMessage = signal<string | null>(null);

  /**
   * Four KPI cards in display order. The numeric values are pulled from
   * the stats signal so the cells stay reactive as the request settles.
   */
  readonly kpiCards = computed<KpiCard[]>(() => {
    const s = this.stats();
    const u = s?.users;
    const e = s?.evidence;
    const inv = s?.investigations;
    const aud = s?.audit;

    return [
      {
        icon: 'manage_accounts',
        label: 'Total Operatives',
        badge: 'Live Status',
        value: this.formatNumber(u?.total),
        hint: u
          ? `${this.formatNumber(u.active)} Active / ${this.formatNumber(u.disabled)} Dis`
          : '—'
      },
      {
        icon: 'inventory_2',
        label: 'Evidence Indexed',
        badge: 'Storage',
        value: this.formatNumber(e?.total),
        hint: e
          ? `${this.formatNumber(e.verified)} Verified / ${this.formatNumber(e.pending)} Pending`
          : '—'
      },
      {
        icon: 'folder_managed',
        label: 'Open Investigations',
        badge: 'Cases',
        value: this.formatNumber(inv?.open),
        hint: inv
          ? `${this.formatNumber(inv.inProgress)} In Progress / ${this.formatNumber(inv.closed)} Closed`
          : '—'
      },
      {
        icon: 'history_edu',
        label: 'Audit Events (24H)',
        badge: 'Metrics',
        value: this.formatNumber(aud?.last24h),
        hint: 'Events Logged'
      }
    ];
  });

  /**
   * Static system-telemetry health bars. These values are intentionally
   * decorative — they mirror the Stitch HTML and do not call any backend
   * health endpoints. A future iteration could swap this signal out for a
   * live `/api/health` polling result.
   */
  readonly systemHealth: SystemHealthBar[] = [
    { label: 'Backend API Cluster', status: '12ms latency', percent: 94 },
    { label: 'MongoDB Shards', status: 'Healthy', percent: 88 },
    { label: 'Blockchain Node v2.1', status: '99.9% Sync', percent: 99 },
    { label: 'AI Analyzer Core', status: 'High Load', percent: 72, warning: true }
  ];

  /** Bottom-row quick-action tiles. */
  readonly quickActions: QuickAction[] = [
    {
      icon: 'person_add',
      title: 'Create Operative',
      hint: 'Provision New Access',
      route: '/admin/users'
    },
    {
      icon: 'groups',
      title: 'Manage Teams',
      hint: 'Hierarchy & Roles',
      route: '/admin/teams'
    },
    {
      icon: 'troubleshoot',
      title: 'Audit Trail',
      hint: 'Deep Log Export',
      route: '/audit'
    },
    {
      icon: 'logout',
      title: 'Force Logout',
      hint: 'Terminate Active Sessions',
      route: '/admin/users',
      warning: true
    }
  ];

  ngOnInit(): void {
    this.loadOverview();
  }

  /**
   * Fires both backend reads in parallel. A failure on either side flips
   * `errorMessage`; the panel still renders so the operator can retry.
   */
  loadOverview(): void {
    this.isLoading.set(true);
    this.errorMessage.set(null);

    const stats$ = this.api
      .get<AdminOverviewStats>('/users/stats/overview')
      .pipe(
        catchError(() => {
          this.errorMessage.set('Failed to load overview metrics');
          return of(null);
        })
      );

    const events$ = this.api
      .get<RecentAuditResponse>('/users/stats/recent-audit', { limit: 8 })
      .pipe(
        catchError(() => {
          this.errorMessage.set(
            this.errorMessage() || 'Failed to load recent audit events'
          );
          return of({ events: [] as AuditEvent[] });
        })
      );

    forkJoin({ stats: stats$, audit: events$ })
      .pipe(finalize(() => this.isLoading.set(false)))
      .subscribe({
        next: ({ stats, audit }) => {
          this.stats.set(stats);
          this.auditEvents.set((audit && audit.events) || []);
        }
      });
  }

  // ---------------------------------------------------------------------------
  // Template helpers
  // ---------------------------------------------------------------------------

  /**
   * Localised thousands-separator formatting that gracefully handles
   * `null` / `undefined` (rendered as `—`) and `NaN` (rendered as `0`).
   */
  formatNumber(value: number | null | undefined): string {
    if (value === null || value === undefined) {
      return '—';
    }
    const n = Number(value);
    if (!Number.isFinite(n)) {
      return '0';
    }
    return n.toLocaleString();
  }

  /**
   * Format an ISO timestamp as `HH:MM:SS.mmm` for the live-feed table.
   * Falls back to the raw input when the value can't be parsed.
   */
  formatTimestamp(value: string | Date): string {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      return typeof value === 'string' ? value : '—';
    }
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    const ss = String(date.getSeconds()).padStart(2, '0');
    const ms = String(date.getMilliseconds()).padStart(3, '0');
    return `${hh}:${mm}:${ss}.${ms}`;
  }

  /**
   * Pretty-print the operator off the populated `userId` reference.
   * Returns `SYSTEM` when no user is attached (system-emitted entries),
   * the email when the name fields are blank, or the full name otherwise.
   */
  getOperatorLabel(event: AuditEvent): string {
    const operator = event.userId;
    if (!operator || typeof operator === 'string') {
      return 'SYSTEM';
    }
    const first = (operator.firstName || '').trim();
    const last = (operator.lastName || '').trim();
    const fullName = `${first} ${last}`.trim();
    if (fullName.length > 0) {
      return fullName;
    }
    return operator.email || 'SYSTEM';
  }

  /**
   * Map a free-form action type to a short, all-caps display label. The
   * backend already enforces an enum so we can collapse multi-word slugs
   * directly without escaping.
   */
  getActionLabel(actionType: string): string {
    if (!actionType) return '—';
    return actionType.toUpperCase();
  }

  /**
   * Outcome → CSS class mapping for the table cell. `success` and the
   * legacy `success`-equivalent values render in teal; everything else
   * (including `failure`) renders with the warm warning accent.
   */
  getOutcomeClass(outcome: string): string {
    if (!outcome) return 'outcome-neutral';
    return outcome.toLowerCase() === 'success' ? 'outcome-success' : 'outcome-warning';
  }

  trackEvent(_index: number, event: AuditEvent): string {
    return event._id;
  }

  trackKpi(_index: number, card: KpiCard): string {
    return card.label;
  }

  trackHealth(_index: number, bar: SystemHealthBar): string {
    return bar.label;
  }

  trackQuickAction(_index: number, action: QuickAction): string {
    return action.title;
  }
}
