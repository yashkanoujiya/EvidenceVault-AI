import { Pipe, PipeTransform } from '@angular/core';

/**
 * Pure pipe that computes the relative time difference between a given
 * ISO-8601 timestamp and the current time, returning a short human-readable
 * string like "3d ago", "2h ago", "45m ago", etc.
 *
 * Uses thresholds:
 *  - ≥365 days → years
 *  - ≥30 days → months
 *  - ≥1 day → days
 *  - ≥1 hour → hours
 *  - ≥1 minute → minutes
 *  - else → seconds
 *  - Sub-second → "0s ago"
 */
@Pipe({
  name: 'relativeTime',
  standalone: true,
  pure: true
})
export class RelativeTimePipe implements PipeTransform {
  transform(value: string | null | undefined): string {
    if (!value) {
      return '';
    }

    const then = new Date(value).getTime();
    if (isNaN(then)) {
      return '';
    }

    const now = Date.now();
    const diffMs = now - then;

    if (diffMs < 1000) {
      return '0s ago';
    }

    const diffSeconds = Math.floor(diffMs / 1000);
    const diffMinutes = Math.floor(diffSeconds / 60);
    const diffHours = Math.floor(diffMinutes / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffDays >= 365) {
      const years = Math.floor(diffDays / 365);
      return `${years}y ago`;
    }

    if (diffDays >= 30) {
      const months = Math.floor(diffDays / 30);
      return `${months}mo ago`;
    }

    if (diffDays >= 1) {
      return `${diffDays}d ago`;
    }

    if (diffHours >= 1) {
      return `${diffHours}h ago`;
    }

    if (diffMinutes >= 1) {
      return `${diffMinutes}m ago`;
    }

    return `${diffSeconds}s ago`;
  }
}
