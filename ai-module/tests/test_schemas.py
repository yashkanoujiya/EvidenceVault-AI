"""Tests for Pydantic models and schemas."""

import pytest
from pydantic import ValidationError

from app.models.schemas import (
    AnalysisMetadata,
    AnalysisResult,
    AnalysisStatus,
    AnomalyEntry,
    AnomalyRegion,
    AnomalyType,
    ConfidenceLevel,
    EvidenceClassification,
    HealthResponse,
    MetadataField,
)


class TestMetadataField:
    """Tests for MetadataField model."""

    def test_metadata_field_with_present_confidence(self):
        field = MetadataField(value="2024-01-15T10:30:00", confidence=ConfidenceLevel.present)
        assert field.value == "2024-01-15T10:30:00"
        assert field.confidence == ConfidenceLevel.present

    def test_metadata_field_with_inferred_confidence(self):
        field = MetadataField(value="iPhone 15", confidence=ConfidenceLevel.inferred)
        assert field.value == "iPhone 15"
        assert field.confidence == ConfidenceLevel.inferred

    def test_metadata_field_with_absent_confidence(self):
        field = MetadataField(value=None, confidence=ConfidenceLevel.absent)
        assert field.value is None
        assert field.confidence == ConfidenceLevel.absent

    def test_metadata_field_requires_confidence(self):
        with pytest.raises(ValidationError):
            MetadataField(value="test")

    def test_metadata_field_rejects_invalid_confidence(self):
        with pytest.raises(ValidationError):
            MetadataField(value="test", confidence="unknown")


class TestAnomalyEntry:
    """Tests for AnomalyEntry model."""

    def test_valid_anomaly_entry(self):
        entry = AnomalyEntry(
            type=AnomalyType.pixel_inconsistency,
            description="Detected pixel manipulation in region",
            region=AnomalyRegion(x=10, y=20, w=100, h=50),
        )
        assert entry.type == AnomalyType.pixel_inconsistency
        assert entry.description == "Detected pixel manipulation in region"
        assert entry.region.x == 10
        assert entry.region.y == 20
        assert entry.region.w == 100
        assert entry.region.h == 50

    def test_all_anomaly_types(self):
        for anomaly_type in AnomalyType:
            entry = AnomalyEntry(
                type=anomaly_type,
                description=f"Test {anomaly_type.value}",
                region=AnomalyRegion(x=0, y=0, w=1, h=1),
            )
            assert entry.type == anomaly_type

    def test_anomaly_region_rejects_negative_values(self):
        with pytest.raises(ValidationError):
            AnomalyRegion(x=-1, y=0, w=10, h=10)

    def test_anomaly_entry_requires_all_fields(self):
        with pytest.raises(ValidationError):
            AnomalyEntry(type=AnomalyType.pixel_inconsistency, description="test")


class TestAnalysisResult:
    """Tests for AnalysisResult model."""

    def test_minimal_valid_result(self):
        result = AnalysisResult(
            evidenceId="ev-123",
            authenticityScore=85,
            processingTimeMs=4500,
            status=AnalysisStatus.complete,
        )
        assert result.evidenceId == "ev-123"
        assert result.extractedText is None
        assert result.authenticityScore == 85
        assert result.processingTimeMs == 4500
        assert result.status == AnalysisStatus.complete
        assert result.anomalies == []
        assert result.classifications == []
        assert result.forensicSummary == ""

    def test_full_analysis_result(self):
        result = AnalysisResult(
            evidenceId="ev-456",
            extractedText="Extracted document text",
            metadata=AnalysisMetadata(
                creationDate=MetadataField(
                    value="2024-01-15T10:30:00", confidence=ConfidenceLevel.present
                ),
                modificationHistory=MetadataField(
                    value=["2024-01-15", "2024-01-16"], confidence=ConfidenceLevel.present
                ),
                deviceInfo=MetadataField(
                    value="iPhone 15 Pro", confidence=ConfidenceLevel.inferred
                ),
                geolocation=MetadataField(
                    value={"lat": 40.7128, "lon": -74.0060},
                    confidence=ConfidenceLevel.present,
                ),
            ),
            anomalies=[
                AnomalyEntry(
                    type=AnomalyType.compression_artifact,
                    description="JPEG compression inconsistency",
                    region=AnomalyRegion(x=50, y=100, w=200, h=150),
                )
            ],
            authenticityScore=72,
            classifications=[
                EvidenceClassification.screenshot,
                EvidenceClassification.document,
            ],
            forensicSummary="Evidence shows signs of compression artifacts.",
            processingTimeMs=3200,
            status=AnalysisStatus.complete,
        )
        assert result.extractedText == "Extracted document text"
        assert result.metadata.creationDate.confidence == ConfidenceLevel.present
        assert len(result.anomalies) == 1
        assert result.anomalies[0].type == AnomalyType.compression_artifact
        assert len(result.classifications) == 2
        assert result.forensicSummary == "Evidence shows signs of compression artifacts."

    def test_authenticity_score_bounds_lower(self):
        with pytest.raises(ValidationError):
            AnalysisResult(
                evidenceId="ev-1",
                authenticityScore=-1,
                processingTimeMs=100,
                status=AnalysisStatus.complete,
            )

    def test_authenticity_score_bounds_upper(self):
        with pytest.raises(ValidationError):
            AnalysisResult(
                evidenceId="ev-1",
                authenticityScore=101,
                processingTimeMs=100,
                status=AnalysisStatus.complete,
            )

    def test_authenticity_score_boundary_zero(self):
        result = AnalysisResult(
            evidenceId="ev-1",
            authenticityScore=0,
            processingTimeMs=100,
            status=AnalysisStatus.complete,
        )
        assert result.authenticityScore == 0

    def test_authenticity_score_boundary_hundred(self):
        result = AnalysisResult(
            evidenceId="ev-1",
            authenticityScore=100,
            processingTimeMs=100,
            status=AnalysisStatus.complete,
        )
        assert result.authenticityScore == 100

    def test_processing_time_rejects_negative(self):
        with pytest.raises(ValidationError):
            AnalysisResult(
                evidenceId="ev-1",
                authenticityScore=50,
                processingTimeMs=-1,
                status=AnalysisStatus.complete,
            )

    def test_all_status_values(self):
        for status in AnalysisStatus:
            result = AnalysisResult(
                evidenceId="ev-1",
                authenticityScore=50,
                processingTimeMs=100,
                status=status,
            )
            assert result.status == status

    def test_all_classification_values(self):
        result = AnalysisResult(
            evidenceId="ev-1",
            authenticityScore=50,
            processingTimeMs=100,
            status=AnalysisStatus.complete,
            classifications=list(EvidenceClassification),
        )
        assert len(result.classifications) == 7

    def test_serialization_roundtrip(self):
        result = AnalysisResult(
            evidenceId="ev-789",
            extractedText="Hello world",
            authenticityScore=90,
            processingTimeMs=1500,
            status=AnalysisStatus.complete,
            classifications=[EvidenceClassification.document],
        )
        json_data = result.model_dump()
        restored = AnalysisResult(**json_data)
        assert restored == result


class TestHealthResponse:
    """Tests for HealthResponse model."""

    def test_health_response(self):
        response = HealthResponse(
            status="healthy",
            service="evidencevault-ai-module",
            version="1.0.0",
        )
        assert response.status == "healthy"
        assert response.service == "evidencevault-ai-module"
        assert response.version == "1.0.0"
        assert response.timestamp is not None

    def test_health_response_default_service(self):
        response = HealthResponse(status="healthy", version="1.0.0")
        assert response.service == "evidencevault-ai-module"


class TestConfidenceLevel:
    """Tests for ConfidenceLevel enum."""

    def test_all_confidence_levels(self):
        assert ConfidenceLevel.present == "present"
        assert ConfidenceLevel.inferred == "inferred"
        assert ConfidenceLevel.absent == "absent"

    def test_confidence_level_count(self):
        assert len(ConfidenceLevel) == 3


class TestAnalysisMetadata:
    """Tests for AnalysisMetadata model."""

    def test_default_metadata(self):
        metadata = AnalysisMetadata()
        assert metadata.creationDate.confidence == ConfidenceLevel.absent
        assert metadata.modificationHistory.confidence == ConfidenceLevel.absent
        assert metadata.deviceInfo.confidence == ConfidenceLevel.absent
        assert metadata.geolocation.confidence == ConfidenceLevel.absent

    def test_metadata_with_values(self):
        metadata = AnalysisMetadata(
            creationDate=MetadataField(
                value="2024-01-15", confidence=ConfidenceLevel.present
            ),
            deviceInfo=MetadataField(
                value="Canon EOS R5", confidence=ConfidenceLevel.present
            ),
        )
        assert metadata.creationDate.value == "2024-01-15"
        assert metadata.deviceInfo.value == "Canon EOS R5"
