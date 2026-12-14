import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';
import { CourtReadyReport, ReportResponse } from '../models/report.model';

/**
 * Service for fetching court-ready reports from the backend API.
 * Requirements: 2.5, 3.7
 */
@Injectable({
  providedIn: 'root'
})
export class ReportService {

  constructor(private api: ApiService) {}

  /**
   * Fetch a court-ready report for the given evidence item.
   * Calls GET /api/reports/:evidenceId
   */
  getReport(evidenceId: string): Observable<CourtReadyReport> {
    return this.api.get<ReportResponse>(`/reports/${evidenceId}`).pipe(
      map(response => response.report)
    );
  }
}
