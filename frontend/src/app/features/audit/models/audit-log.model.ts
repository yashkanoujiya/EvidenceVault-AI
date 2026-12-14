export interface AuditLogEntry {
  _id: string;
  userId: string;
  userEmail?: string;
  userName?: string;
  actionType: AuditActionType;
  resourceType: AuditResourceType;
  resourceId: string;
  outcome: 'success' | 'failure';
  details?: Record<string, unknown>;
  timestamp: string;
}

export type AuditActionType =
  | 'upload'
  | 'encrypt'
  | 'hash'
  | 'store'
  | 'analyze'
  | 'register'
  | 'verify'
  | 'access'
  | 'download'
  | 'delete'
  | 'login'
  | 'logout'
  | 'login_failed'
  | 'account_locked'
  | 'create'
  | 'update';

export type AuditResourceType =
  | 'evidence'
  | 'investigation'
  | 'user'
  | 'report'
  | 'system';

export interface AuditLogFilter {
  actionType?: AuditActionType;
  userId?: string;
  resourceType?: AuditResourceType;
  resourceId?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
  pageSize?: number;
}

export interface AuditLogResponse {
  data: AuditLogEntry[];
  total: number;
  page: number;
  pageSize: number;
}
