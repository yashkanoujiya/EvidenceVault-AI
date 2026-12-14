import { Injectable } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import {
  Investigation,
  InvestigationDetail,
  CreateInvestigationRequest,
  UpdateInvestigationRequest,
  AddTeamMemberRequest,
  InvestigationUser
} from '../models/investigation.model';

@Injectable({
  providedIn: 'root'
})
export class InvestigationService {
  private readonly basePath = '/investigations';

  constructor(private api: ApiService) {}

  getInvestigations(params?: {
    status?: string;
    search?: string;
    sortBy?: string;
    sortOrder?: string;
  }): Observable<Investigation[]> {
    const queryParams: Record<string, string> = {};
    if (params?.status) queryParams['status'] = params.status;
    if (params?.search) queryParams['search'] = params.search;
    if (params?.sortBy) queryParams['sortBy'] = params.sortBy;
    if (params?.sortOrder) queryParams['sortOrder'] = params.sortOrder;
    return this.api.get<{ investigations: Investigation[]; total: number }>(this.basePath, queryParams).pipe(
      map(res => res.investigations)
    );
  }

  getInvestigation(id: string): Observable<InvestigationDetail> {
    return this.api.get<InvestigationDetail>(`${this.basePath}/${id}`);
  }

  createInvestigation(data: CreateInvestigationRequest): Observable<Investigation> {
    return this.api.post<{ investigation: Investigation }>(this.basePath, data).pipe(
      map(res => res.investigation)
    );
  }

  updateInvestigation(id: string, data: UpdateInvestigationRequest): Observable<Investigation> {
    return this.api.put<{ investigation: Investigation }>(`${this.basePath}/${id}`, data).pipe(
      map(res => res.investigation)
    );
  }

  addTeamMember(investigationId: string, data: AddTeamMemberRequest): Observable<{ success: boolean }> {
    return this.api.post<{ success: boolean }>(`${this.basePath}/${investigationId}/team`, data);
  }

  deleteInvestigation(id: string): Observable<{ success: boolean }> {
    return this.api.delete<{ success: boolean }>(`${this.basePath}/${id}`);
  }
}
