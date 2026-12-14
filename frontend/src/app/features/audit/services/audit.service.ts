import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { AuditLogFilter, AuditLogResponse } from '../models/audit-log.model';

@Injectable({
  providedIn: 'root'
})
export class AuditService {
  private readonly basePath = '/audit';

  constructor(private apiService: ApiService) {}

  getAuditLogs(filter?: AuditLogFilter): Observable<AuditLogResponse> {
    const params: Record<string, string | number | boolean> = {};

    if (filter) {
      if (filter.actionType) params['actionType'] = filter.actionType;
      if (filter.userId) params['userId'] = filter.userId;
      if (filter.resourceType) params['resourceType'] = filter.resourceType;
      if (filter.resourceId) params['resourceId'] = filter.resourceId;
      if (filter.startDate) params['startDate'] = filter.startDate;
      if (filter.endDate) params['endDate'] = filter.endDate;
      if (filter.page !== undefined) params['page'] = filter.page;
      if (filter.pageSize !== undefined) params['pageSize'] = filter.pageSize;
    }

    return this.apiService.get<AuditLogResponse>(this.basePath, params);
  }
}
