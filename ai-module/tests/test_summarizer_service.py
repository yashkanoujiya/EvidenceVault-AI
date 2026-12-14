"""Tests for the forensic summarizer service."""

import pytest

from app.models.schemas import (
    AnalysisMetadata,
    AnomalyEntry,
    AnomalyRegion,
    AnomalyType,
    ConfidenceLevel,
    EvidenceClassification,
    MetadataField,
)
from app.services.summarizer_service import generate_summary


def _default_metadata() -> AnalysisMetadata:
    """Create a default AnalysisMetadata with all fields absent."""
    return AnalysisMetadata()


class TestGenerateSummaryBasic:
    """Tests for basic summary generation."""

    def test_returns_non_empty_string(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert isinstance(result, str)
        assert len(result) > 0

    def test_includes_classification(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.document],
        )
        assert "document" in result

    def test_includes_authenticity_score(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=72,
            classifications=[EvidenceClassification.image],
        )
        assert "72/100" in result


class TestClassificationSummary:
    """Tests for classification section of the summary."""

    def test_single_classification(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.screenshot],
        )
        assert "screenshot" in result

    def test_multiple_classifications(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[
                EvidenceClassification.image,
                EvidenceClassification.screenshot,
            ],
        )
        assert "image" in result
        assert "screenshot" in result

    def test_empty_classifications(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[],
        )
        assert "could not be determined" in result

    def test_chat_log_classification_formatted(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.chat_log],
        )
        assert "chat log" in result


class TestTextExtractionSummary:
    """Tests for text extraction section of the summary."""

    def test_no_text_extracted(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "No text content was extracted" in result

    def test_empty_text_extracted(self):
        result = generate_summary(
            extracted_text="",
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "No text content was extracted" in result

    def test_whitespace_only_text(self):
        result = generate_summary(
            extracted_text="   \n\n  ",
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "No text content was extracted" in result

    def test_text_with_word_count(self):
        result = generate_summary(
            extracted_text="Hello world this is a test document",
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.document],
        )
        assert "7 words" in result

    def test_single_word_text(self):
        result = generate_summary(
            extracted_text="Hello",
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.document],
        )
        assert "1 word" in result

    def test_text_includes_character_count(self):
        text = "Hello world"
        result = generate_summary(
            extracted_text=text,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.document],
        )
        assert "11 characters" in result


class TestMetadataSummary:
    """Tests for metadata section of the summary."""

    def test_no_metadata_found(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "No significant metadata" in result

    def test_creation_date_present(self):
        metadata = AnalysisMetadata(
            creationDate=MetadataField(
                value="2024-01-15T10:30:00", confidence=ConfidenceLevel.present
            ),
        )
        result = generate_summary(
            extracted_text=None,
            metadata=metadata,
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "creation date" in result
        assert "2024-01-15T10:30:00" in result

    def test_creation_date_inferred(self):
        metadata = AnalysisMetadata(
            creationDate=MetadataField(
                value="2024-01-15T10:30:00", confidence=ConfidenceLevel.inferred
            ),
        )
        result = generate_summary(
            extracted_text=None,
            metadata=metadata,
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "creation date" in result
        assert "inferred" in result

    def test_device_info_present(self):
        metadata = AnalysisMetadata(
            deviceInfo=MetadataField(
                value="Apple iPhone 14 Pro", confidence=ConfidenceLevel.present
            ),
        )
        result = generate_summary(
            extracted_text=None,
            metadata=metadata,
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "device information" in result
        assert "Apple iPhone 14 Pro" in result

    def test_geolocation_present(self):
        metadata = AnalysisMetadata(
            geolocation=MetadataField(
                value={"lat": 40.7128, "lon": -74.0060},
                confidence=ConfidenceLevel.present,
            ),
        )
        result = generate_summary(
            extracted_text=None,
            metadata=metadata,
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "geolocation" in result

    def test_modification_history_present(self):
        metadata = AnalysisMetadata(
            modificationHistory=MetadataField(
                value=["2024-01-15T10:30:00", "2024-01-16T14:00:00"],
                confidence=ConfidenceLevel.present,
            ),
        )
        result = generate_summary(
            extracted_text=None,
            metadata=metadata,
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "modification history" in result
        assert "2 entries" in result

    def test_single_modification_entry(self):
        metadata = AnalysisMetadata(
            modificationHistory=MetadataField(
                value=["2024-01-15T10:30:00"],
                confidence=ConfidenceLevel.present,
            ),
        )
        result = generate_summary(
            extracted_text=None,
            metadata=metadata,
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "1 entry" in result

    def test_multiple_metadata_fields(self):
        metadata = AnalysisMetadata(
            creationDate=MetadataField(
                value="2024-01-15T10:30:00", confidence=ConfidenceLevel.present
            ),
            deviceInfo=MetadataField(
                value="Canon EOS R5", confidence=ConfidenceLevel.present
            ),
            geolocation=MetadataField(
                value={"lat": 51.5074, "lon": -0.1278},
                confidence=ConfidenceLevel.present,
            ),
        )
        result = generate_summary(
            extracted_text=None,
            metadata=metadata,
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "creation date" in result
        assert "device information" in result
        assert "geolocation" in result


class TestAnomalySummary:
    """Tests for anomaly section of the summary."""

    def test_no_anomalies(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=85,
            classifications=[EvidenceClassification.image],
        )
        assert "No anomalies were detected" in result

    def test_single_anomaly(self):
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.pixel_inconsistency,
                description="Region shows high error levels",
                region=AnomalyRegion(x=10, y=20, w=100, h=50),
            )
        ]
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=anomalies,
            authenticity_score=60,
            classifications=[EvidenceClassification.image],
        )
        assert "1 anomaly" in result
        assert "pixel inconsistency" in result

    def test_multiple_anomalies_same_type(self):
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.compression_artifact,
                description="Block compression inconsistency",
                region=AnomalyRegion(x=0, y=0, w=50, h=50),
            ),
            AnomalyEntry(
                type=AnomalyType.compression_artifact,
                description="Another compression issue",
                region=AnomalyRegion(x=100, y=100, w=50, h=50),
            ),
        ]
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=anomalies,
            authenticity_score=45,
            classifications=[EvidenceClassification.image],
        )
        assert "2 anomalies" in result
        assert "compression artifact" in result

    def test_multiple_anomaly_types(self):
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.pixel_inconsistency,
                description="Pixel issue",
                region=AnomalyRegion(x=10, y=20, w=100, h=50),
            ),
            AnomalyEntry(
                type=AnomalyType.editing_tool_signature,
                description="Editing tool detected",
                region=AnomalyRegion(x=200, y=200, w=32, h=32),
            ),
        ]
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=anomalies,
            authenticity_score=35,
            classifications=[EvidenceClassification.image],
        )
        assert "2 anomalies" in result
        assert "pixel inconsistency" in result
        assert "editing tool signature" in result

    def test_anomalies_mention_manipulation(self):
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.pixel_inconsistency,
                description="Suspicious region",
                region=AnomalyRegion(x=0, y=0, w=100, h=100),
            )
        ]
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=anomalies,
            authenticity_score=50,
            classifications=[EvidenceClassification.image],
        )
        assert "manipulation" in result


class TestAuthenticityAssessment:
    """Tests for authenticity score assessment section."""

    def test_high_score(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=95,
            classifications=[EvidenceClassification.image],
        )
        assert "95/100" in result
        assert "high" in result
        assert "genuine" in result

    def test_moderate_score(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=65,
            classifications=[EvidenceClassification.image],
        )
        assert "65/100" in result
        assert "moderate" in result

    def test_low_score(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=45,
            classifications=[EvidenceClassification.image],
        )
        assert "45/100" in result
        assert "low" in result

    def test_very_low_score(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=20,
            classifications=[EvidenceClassification.image],
        )
        assert "20/100" in result
        assert "very low" in result
        assert "manipulation" in result.lower() or "alteration" in result.lower()

    def test_boundary_score_80(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=80,
            classifications=[EvidenceClassification.image],
        )
        assert "high" in result

    def test_boundary_score_60(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=60,
            classifications=[EvidenceClassification.image],
        )
        assert "moderate" in result

    def test_boundary_score_40(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=40,
            classifications=[EvidenceClassification.image],
        )
        assert "low" in result
        # Should not be "very low"
        assert "very low" not in result

    def test_score_zero(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=0,
            classifications=[EvidenceClassification.image],
        )
        assert "0/100" in result
        assert "very low" in result

    def test_score_100(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=100,
            classifications=[EvidenceClassification.image],
        )
        assert "100/100" in result
        assert "high" in result


class TestFullSummaryIntegration:
    """Integration tests combining all summary sections."""

    def test_complete_analysis_with_all_findings(self):
        metadata = AnalysisMetadata(
            creationDate=MetadataField(
                value="2024-01-15T10:30:00", confidence=ConfidenceLevel.present
            ),
            deviceInfo=MetadataField(
                value="Apple iPhone 14 Pro", confidence=ConfidenceLevel.present
            ),
            geolocation=MetadataField(
                value={"lat": 40.7128, "lon": -74.0060},
                confidence=ConfidenceLevel.present,
            ),
        )
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.pixel_inconsistency,
                description="Suspicious region",
                region=AnomalyRegion(x=50, y=50, w=200, h=100),
            ),
        ]
        result = generate_summary(
            extracted_text="This is a test document with some content.",
            metadata=metadata,
            anomalies=anomalies,
            authenticity_score=55,
            classifications=[
                EvidenceClassification.image,
                EvidenceClassification.screenshot,
            ],
        )
        # All sections should be present
        assert "image" in result
        assert "screenshot" in result
        assert "8 words" in result
        assert "creation date" in result
        assert "device information" in result
        assert "geolocation" in result
        assert "1 anomaly" in result
        assert "55/100" in result

    def test_minimal_analysis_no_findings(self):
        result = generate_summary(
            extracted_text=None,
            metadata=_default_metadata(),
            anomalies=[],
            authenticity_score=90,
            classifications=[EvidenceClassification.audio],
        )
        assert "audio" in result
        assert "No text content" in result
        assert "No significant metadata" in result
        assert "No anomalies" in result
        assert "90/100" in result
        assert "high" in result
