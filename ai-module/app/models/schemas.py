"""Pydantic models for the EvidenceVault AI Module.

Defines the data schemas for analysis results, anomaly entries,
metadata fields, and health responses matching the design's
Analysis Result Schema.
"""

from datetime import UTC, datetime
from enum import Enum
from typing import Any, Optional

from pydantic import BaseModel, Field


class ConfidenceLevel(str, Enum):
    """Confidence indicator for metadata fields."""

    present = "present"
    inferred = "inferred"
    absent = "absent"


class AnomalyType(str, Enum):
    """Types of anomalies detected during analysis."""

    pixel_inconsistency = "pixel_inconsistency"
    compression_artifact = "compression_artifact"
    editing_tool_signature = "editing_tool_signature"


class EvidenceClassification(str, Enum):
    """Predefined evidence classification categories."""

    document = "document"
    screenshot = "screenshot"
    image = "image"
    video = "video"
    audio = "audio"
    email = "email"
    chat_log = "chat_log"


class AnalysisStatus(str, Enum):
    """Status of the analysis process."""

    complete = "complete"
    timeout = "timeout"
    error = "error"


class AnomalyRegion(BaseModel):
    """Region coordinates for a detected anomaly."""

    x: int = Field(..., ge=0, description="X coordinate of the region")
    y: int = Field(..., ge=0, description="Y coordinate of the region")
    w: int = Field(..., ge=0, description="Width of the region")
    h: int = Field(..., ge=0, description="Height of the region")


class AnomalyEntry(BaseModel):
    """A single anomaly detected during analysis."""

    type: AnomalyType = Field(..., description="Type of anomaly detected")
    description: str = Field(..., description="Description of the anomaly finding")
    region: AnomalyRegion = Field(
        ..., description="Affected region within the image"
    )


class MetadataField(BaseModel):
    """A metadata field with its value and confidence indicator."""

    value: Any = Field(None, description="The metadata field value")
    confidence: ConfidenceLevel = Field(
        ..., description="Confidence level: present, inferred, or absent"
    )


class AnalysisMetadata(BaseModel):
    """Extracted metadata from an evidence item."""

    creationDate: MetadataField = Field(
        default_factory=lambda: MetadataField(value=None, confidence=ConfidenceLevel.absent),
        description="File creation date with confidence",
    )
    modificationHistory: MetadataField = Field(
        default_factory=lambda: MetadataField(value=[], confidence=ConfidenceLevel.absent),
        description="Modification history with confidence",
    )
    deviceInfo: MetadataField = Field(
        default_factory=lambda: MetadataField(value=None, confidence=ConfidenceLevel.absent),
        description="Device information with confidence",
    )
    geolocation: MetadataField = Field(
        default_factory=lambda: MetadataField(value=None, confidence=ConfidenceLevel.absent),
        description="Geolocation data with confidence",
    )


class SummaryMetadata(BaseModel):
    """Provenance metadata for the forensic summary.

    Tracks which provider generated the summary, when, and which model was used.
    """

    provider: str = Field(..., description="Provider that generated the summary: 'groq' or 'template'")
    generatedAt: str = Field(..., description="ISO-8601 UTC generation timestamp")
    model: Optional[str] = Field(None, description="Model id when provider is 'groq'")


class AnalysisResult(BaseModel):
    """Complete analysis result for an evidence item.

    Matches the design's Analysis Result Schema.
    """

    evidenceId: str = Field(..., description="Unique identifier of the evidence item")
    extractedText: Optional[str] = Field(
        None, description="OCR-extracted text content"
    )
    metadata: AnalysisMetadata = Field(
        default_factory=AnalysisMetadata,
        description="Extracted metadata with confidence indicators",
    )
    anomalies: list[AnomalyEntry] = Field(
        default_factory=list, description="List of detected anomalies"
    )
    authenticityScore: int = Field(
        ...,
        ge=0,
        le=100,
        description="Confidence score (0-100) that the evidence is genuine",
    )
    classifications: list[EvidenceClassification] = Field(
        default_factory=list,
        description="Evidence type classifications",
    )
    forensicSummary: str = Field(
        "", description="Natural language summary of findings"
    )
    summaryMetadata: Optional[SummaryMetadata] = Field(
        None, description="Provenance metadata for the forensic summary"
    )
    processingTimeMs: int = Field(
        ..., ge=0, description="Total processing time in milliseconds"
    )
    status: AnalysisStatus = Field(
        ..., description="Status of the analysis process"
    )


class HealthResponse(BaseModel):
    """Response model for the health check endpoint."""

    status: str = Field(..., description="Service health status")
    service: str = Field(
        default="evidencevault-ai-module", description="Service name"
    )
    version: str = Field(..., description="Service version")
    timestamp: Optional[datetime] = Field(
        default_factory=lambda: datetime.now(UTC),
        description="Current server timestamp",
    )
