/**
 * Report data models matching the backend API response structure.
 * Requirements: 2.5, 3.7
 */

export interface ReportMetadata {
  generatedAt: string;
  generatedBy: string;
  evidenceId: string;
  reportVersion: string;
}

export interface EvidenceUploader {
  email: string;
  firstName: string;
  lastName: string;
  role: string;
}

export interface EvidenceInvestigation {
  id: string;
  title: string;
  status: string;
}

export interface EvidenceSummary {
  id: string;
  originalFilename: string;
  fileType: string;
  category: string;
  fileSize: number;
  sha256Hash: string;
  status: string;
  uploadedBy: EvidenceUploader | null;
  uploadedAt: string;
  investigation: EvidenceInvestigation | null;
}

export interface AnomalyEntry {
  type: 'pixel_inconsistency' | 'compression_artifact' | 'editing_tool_signature';
  description: string;
  region: { x: number; y: number; w: number; h: number };
}

export interface MetadataField {
  value: unknown;
  confidence: 'present' | 'inferred' | 'absent';
}

export interface AnalysisMetadata {
  creationDate?: MetadataField;
  modificationHistory?: MetadataField;
  deviceInfo?: MetadataField;
  geolocation?: MetadataField;
}

export interface SummaryMetadata {
  provider: 'groq' | 'template';
  generatedAt: string;
  model: string | null;
}

export interface AuthenticityAnalysis {
  authenticityScore: number | null;
  extractedText?: string | null;
  metadata?: AnalysisMetadata;
  anomalies?: AnomalyEntry[];
  classifications?: string[];
  forensicSummary?: string;
  summaryMetadata?: SummaryMetadata;
  analysisStatus?: string;
  analyzedAt?: string;
  processingTimeMs?: number;
  status?: string;
  reason?: string;
}

export interface BlockchainMetadata {
  txHash: string;
  blockNumber: number;
  registeredAt: string;
}

export interface VerificationResult {
  status: string;
  error?: string;
  timestamp?: string;
}

export interface IntegrityVerification {
  status: string;
  sha256Hash?: string;
  blockchainMetadata?: BlockchainMetadata;
  verificationResult?: VerificationResult | null;
  reason?: string;
}

export interface ChainOfCustodyEntry {
  action: string;
  actorId: string | null;
  timestamp: string;
  details: Record<string, unknown>;
  previousEntryHash: string;
}

export interface ChainIntegrity {
  valid: boolean;
  entriesVerified: number;
  brokenAt: number | null;
}

export interface CourtReadyReport {
  reportMetadata: ReportMetadata;
  evidenceSummary: EvidenceSummary;
  authenticityAnalysis: AuthenticityAnalysis;
  integrityVerification: IntegrityVerification;
  chainOfCustody: ChainOfCustodyEntry[];
  chainIntegrity: ChainIntegrity;
}

export interface ReportResponse {
  report: CourtReadyReport;
}
