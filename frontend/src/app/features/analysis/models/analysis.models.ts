/**
 * TypeScript interfaces for AI Analysis data models.
 * Maps to the backend AIAnalysis schema and the design's Analysis Result Schema.
 */

export type ConfidenceLevel = 'present' | 'inferred' | 'absent';

export interface MetadataField<T = unknown> {
  value: T | null;
  confidence: ConfidenceLevel;
}

export interface AnalysisMetadata {
  creationDate: MetadataField<string>;
  modificationHistory: MetadataField<unknown[]>;
  deviceInfo: MetadataField<string>;
  geolocation: MetadataField<{ lat: number; lng: number } | null>;
}

export type AnomalyType = 'pixel_inconsistency' | 'compression_artifact' | 'editing_tool_signature';

export interface AnomalyRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Anomaly {
  type: AnomalyType;
  description: string;
  region: AnomalyRegion;
}

export type EvidenceClassification =
  | 'document'
  | 'screenshot'
  | 'image'
  | 'video'
  | 'audio'
  | 'email'
  | 'chat_log';

export type AnalysisStatus = 'complete' | 'timeout' | 'error' | 'pending';

export interface SummaryMetadata {
  provider: 'groq' | 'template';
  generatedAt: string;
  model: string | null;
}

export interface AnalysisResult {
  _id: string;
  evidenceId: string;
  extractedText: string | null;
  metadata: AnalysisMetadata;
  anomalies: Anomaly[];
  authenticityScore: number;
  classifications: EvidenceClassification[];
  forensicSummary: string;
  summaryMetadata?: SummaryMetadata;
  status: AnalysisStatus;
  analyzedAt: string | null;
  processingTimeMs: number | null;
}
