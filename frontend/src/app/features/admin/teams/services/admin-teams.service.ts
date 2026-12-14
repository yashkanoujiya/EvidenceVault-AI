import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiService } from '../../../../core/services/api.service';
import {
  Investigation,
  InvestigationUser
} from '../../../investigations/models/investigation.model';

/**
 * Body shape for `POST /api/investigations/:id/team`. The same endpoint
 * handles both add and remove operations, selected by the `action` field —
 * see Requirement 4.11 ("supports adding and removing members through the
 * existing endpoint without introducing new backend routes").
 */
export interface TeamMembershipChangeRequest {
  /** The user identifier being added or removed. */
  userId: string;
  /** Defaults to `'add'` when omitted. */
  action?: 'add' | 'remove';
  /** Optional role label recorded in the audit entry; ignored on `remove`. */
  role?: string;
}

export interface TeamMembershipChangeResponse {
  success: boolean;
  message?: string;
  investigation?: Investigation;
}

/**
 * Service backing the `/admin/teams` surface. Lists investigations along
 * with their current team membership and applies add/remove operations
 * through the existing investigation team endpoint.
 *
 * Requirements: 4.11, 4.13, 5.5
 */
@Injectable({
  providedIn: 'root'
})
export class AdminTeamsService {
  private readonly basePath = '/investigations';

  constructor(private api: ApiService) {}

  /**
   * Lists investigations for the admin teams surface. Admin users always
   * see every non-archived investigation per the existing
   * {@link `listInvestigations`} backend service.
   *
   * The backend wraps its response in `{ investigations, total }`; this
   * service unwraps to a plain `Investigation[]` so consumers stay
   * decoupled from the wire shape. A defensive fallback to `[]` covers
   * legacy callers that returned the array directly.
   */
  listInvestigations(): Observable<Investigation[]> {
    return this.api
      .get<Investigation[] | { investigations: Investigation[]; total: number }>(
        this.basePath
      )
      .pipe(
        map(response => {
          if (Array.isArray(response)) return response;
          if (response && Array.isArray(response.investigations)) {
            return response.investigations;
          }
          return [] as Investigation[];
        })
      );
  }

  /**
   * Adds a team member to the supplied investigation. Backed by
   * `POST /api/investigations/:id/team` with `action: 'add'` (default).
   */
  addMember(investigationId: string, userId: string, role: string = 'investigator'):
    Observable<TeamMembershipChangeResponse> {
    const body: TeamMembershipChangeRequest = { userId, action: 'add', role };
    return this.api.post<TeamMembershipChangeResponse>(
      `${this.basePath}/${investigationId}/team`,
      body
    );
  }

  /**
   * Removes a team member from the supplied investigation. Backed by the
   * same `POST /api/investigations/:id/team` endpoint with
   * `action: 'remove'`. The investigation creator cannot be removed —
   * the backend returns HTTP 409 in that case.
   */
  removeMember(investigationId: string, userId: string):
    Observable<TeamMembershipChangeResponse> {
    const body: TeamMembershipChangeRequest = { userId, action: 'remove' };
    return this.api.post<TeamMembershipChangeResponse>(
      `${this.basePath}/${investigationId}/team`,
      body
    );
  }
}

export type { Investigation, InvestigationUser };
