export interface Evidence {
  _id: string;
  investigationId: string;
  originalFilename: string;
  fileType: string;
  category: EvidenceCategory;
  fileSize: number;
  sha256Hash: string;
  status: EvidenceStatus;
  workPending?: boolean;
  analysisStatus?: string;
  registrationStatus?: string;
  uploadedBy: string | { firstName?: string; lastName?: string } | null;
  uploadedAt: string;
}

export type EvidenceCategory =
  | 'document'
  | 'screenshot'
  | 'image'
  | 'video'
  | 'audio'
  | 'email'
  | 'chat_log';

export type EvidenceStatus =
  | 'uploaded'
  | 'encrypting'
  | 'encrypted'
  | 'hashed'
  | 'stored'
  | 'analyzing'
  | 'analyzed'
  | 'registering'
  | 'verified'
  | 'pending_verification'
  | 'pending_analysis'
  | 'manual_review'
  | 'rejected'
  | 'registration_failed';

export interface SummaryMetadata {
  provider: 'groq' | 'template';
  generatedAt: string;
  model: string | null;
}

export interface AIAnalysis {
  _id: string;
  evidenceId: string;
  extractedText: string | null;
  metadata: AnalysisMetadata;
  anomalies: Anomaly[];
  authenticityScore: number;
  classifications: EvidenceCategory[];
  forensicSummary: string;
  summaryMetadata?: SummaryMetadata;
  status: 'complete' | 'timeout' | 'error' | 'pending';
  analyzedAt: string | null;
  processingTimeMs: number | null;
}

export interface AnalysisMetadata {
  creationDate: MetadataField<string>;
  modificationHistory: MetadataField<string[]>;
  deviceInfo: MetadataField<string>;
  geolocation: MetadataField<{ lat: number; lng: number }>;
}

export interface MetadataField<T> {
  value: T | null;
  confidence: 'present' | 'inferred' | 'absent';
}

export interface Anomaly {
  type: 'pixel_inconsistency' | 'compression_artifact' | 'editing_tool_signature';
  description: string;
  region: { x: number; y: number; w: number; h: number };
}

export interface IntegrityProof {
  _id: string;
  evidenceId: string;
  sha256Hash: string;
  txHash: string;
  blockNumber: number;
  registeredAt: string;
  status: 'confirmed' | 'pending' | 'failed';
}

export interface ChainOfCustodyEntry {
  _id: string;
  evidenceId: string;
  action: string;
  actorId: string;
  timestamp: string;
  details: Record<string, unknown>;
  previousEntryHash: string;
}

export interface VerificationResult {
  status: 'verified' | 'tampered';
  timestamp: string;
  currentHash: string;
  originalHash: string;
  txHash?: string;
  blockNumber?: number;
  details?: string;
}

export interface UploadResponse {
  evidenceId: string;
  status: string;
}

export const ACCEPTED_FILE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/bmp',
  'image/tiff',
  'image/webp',
  'application/pdf',
  'video/mp4',
  'video/avi',
  'video/quicktime',
  'video/x-msvideo',
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  'text/plain',
  'message/rfc822'
];

export const MAX_FILE_SIZE_MB = 500;
export const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
