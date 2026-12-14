import { Injectable } from '@angular/core';
import { HttpClient, HttpEvent, HttpEventType, HttpRequest } from '@angular/common/http';
import { Observable, map } from 'rxjs';
import { ApiService } from '../../../core/services/api.service';
import { environment } from '../../../../environments/environment';
import {
  Evidence,
  AIAnalysis,
  IntegrityProof,
  ChainOfCustodyEntry,
  VerificationResult,
  UploadResponse
} from '../models/evidence.models';

export interface UploadProgress {
  state: 'pending' | 'in_progress' | 'done' | 'error';
  progress: number;
  evidenceId?: string;
  error?: string;
}

@Injectable({
  providedIn: 'root'
})
export class EvidenceService {
  private readonly basePath = '/evidence';

  constructor(
    private api: ApiService,
    private http: HttpClient
  ) {}

  uploadEvidence(file: File, investigationId: string, metadata?: Record<string, string>): Observable<UploadProgress> {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('investigationId', investigationId);
    if (metadata) {
      formData.append('metadata', JSON.stringify(metadata));
    }

    const req = new HttpRequest('POST', `${environment.apiBaseUrl}${this.basePath}/upload`, formData, {
      reportProgress: true
    });

    return this.http.request(req).pipe(
      map((event: HttpEvent<unknown>) => {
        switch (event.type) {
          case HttpEventType.UploadProgress:
            const progress = event.total ? Math.round((100 * event.loaded) / event.total) : 0;
            return { state: 'in_progress' as const, progress };
          case HttpEventType.Response:
            const body = event.body as UploadResponse;
            return { state: 'done' as const, progress: 100, evidenceId: body?.evidenceId };
          default:
            return { state: 'pending' as const, progress: 0 };
        }
      })
    );
  }

  getEvidence(id: string): Observable<Evidence> {
    return this.api.get<{ evidence: Evidence }>(`${this.basePath}/${id}`).pipe(
      map(res => res.evidence)
    );
  }

  getEvidenceList(params?: Record<string, string | number | boolean>): Observable<Evidence[]> {
    return this.api.get<Evidence[]>(this.basePath, params);
  }

  downloadEvidence(id: string): Observable<Blob> {
    return this.api.download(`${this.basePath}/${id}/download`);
  }

  verifyEvidence(id: string): Observable<VerificationResult> {
    return this.api.post<VerificationResult>(`${this.basePath}/${id}/verify`);
  }

  getChainOfCustody(id: string): Observable<ChainOfCustodyEntry[]> {
    return this.api.get<{ evidenceId: string; chainOfCustody: ChainOfCustodyEntry[] }>(`${this.basePath}/${id}/chain`).pipe(
      map(res => res.chainOfCustody)
    );
  }

  getAnalysis(evidenceId: string): Observable<AIAnalysis> {
    return this.api.get<AIAnalysis>(`/analysis/${evidenceId}`);
  }

  getIntegrityProof(evidenceId: string): Observable<IntegrityProof> {
    return this.api.get<IntegrityProof>(`/blockchain/proof/${evidenceId}`);
  }
}
