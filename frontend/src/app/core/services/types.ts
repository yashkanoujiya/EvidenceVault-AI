/**
 * Shared TypeScript types for the interactive header controls feature.
 * Centralizes interfaces used across SearchService, SessionInfoService,
 * and NotificationService so that components can import from a single location.
 */

/**
 * The four entity kinds searchable via the global search overlay.
 * Matches the backend Search_API `types` parameter values.
 * @see Requirements 3.10
 */
export type SearchableEntity = 'evidence' | 'investigation' | 'report' | 'audit_log';

/**
 * A single search result item returned by Search_API.
 * Each item includes enough context to render in the overlay and navigate on activation.
 * @see Requirements 3.10
 */
export interface SearchResultItem {
  /** Unique identifier of the matched entity */
  id: string;
  /** Entity type matching the containing group key */
  type: SearchableEntity;
  /** Display title (up to 200 characters) */
  title: string;
  /** Contextual subtitle (up to 200 characters, may be empty) */
  subtitle: string;
  /** Relative navigation path beginning with `/` */
  route: string;
}

/**
 * Grouped search results returned by the Search_API.
 * Keys are the requested SearchableEntity types; each group contains
 * an array of items (capped at `limit`) and a `total` count of authorized
 * matches before truncation.
 * @see Requirements 3.10
 */
export interface SearchResults {
  results: Partial<Record<SearchableEntity, SearchResultItem[]>>;
  totals: Partial<Record<SearchableEntity, number>>;
}

/**
 * Session information returned by the Session_API (`GET /api/session/info`).
 * Populates the Status Cluster indicators with clearance, node, and encryption data.
 * @see Requirements 5.3
 */
export interface SessionInfo {
  /** Integer 1–5 derived from the user's role */
  clearanceLevel: number;
  /** Human-readable clearance label (e.g. RESTRICTED, CONFIDENTIAL, SECRET, TOP SECRET, COSMIC) */
  clearanceLabel: string;
  /** Backend instance identifier (hostname or configured node ID) */
  activeNode: string;
  /** Encryption algorithm in use (AES-256 or AES-128) */
  encryptionMode: string;
  /** Plain-text description of cipher suite and key rotation policy */
  encryptionDetails: string;
}

/**
 * A notification list item as returned by the Notifications_API.
 * Used in both the notification panel rendering and the badge count logic.
 * @see Requirements 8.12
 */
export interface NotificationListItem {
  /** Unique notification identifier */
  id: string;
  /** Notification title */
  title: string;
  /** Notification body content */
  body: string;
  /** Navigation route (null when no associated page) */
  route: string | null;
  /** ISO-8601 timestamp of when the notification was created */
  createdAt: string;
  /** ISO-8601 timestamp of when the notification was read, or null if unread */
  readAt: string | null;
}
