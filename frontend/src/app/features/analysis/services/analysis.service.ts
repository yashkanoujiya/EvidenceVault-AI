import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { AnalysisResult } from '../models/analysis.models';

@Injectable({
  providedIn: 'root'
})
export class AnalysisService {
  private readonly basePath = '/evidence';

  constructor(private api: ApiService) {}

  /**
   * Fetch AI analysis results for a specific evidence item.
   */
  getAnalysis(evidenceId: string): Observable<AnalysisResult> {
    return this.api.get<AnalysisResult>(`${this.basePath}/${evidenceId}/analysis`);
  }
}
