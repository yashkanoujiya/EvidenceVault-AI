"""Unit tests for the authenticity scorer service.

Tests the weighted scoring algorithm that combines OCR confidence,
metadata completeness, and anomaly severity to produce an integer
score in [0, 100].
"""

import pytest

from app.models.schemas import (
    AnalysisMetadata,
    AnomalyEntry,
    AnomalyRegion,
    AnomalyType,
    ConfidenceLevel,
    MetadataField,
)
from app.services.scorer_service import (
    _clamp_score,
    _compute_anomaly_penalty,
    _compute_metadata_bonus,
    _compute_ocr_bonus,
    compute_authenticity_score,
)


class TestComputeAuthenticityScore:
    """Tests for the main compute_authenticity_score function."""

    def test_baseline_score_with_no_signals(self):
        """With no metadata, no text, and no anomalies, should return base score."""
        metadata = AnalysisMetadata()  # All fields absent by default
        result = compute_authenticity_score(metadata, anomalies=[], extracted_text=None)
        assert result == 70  # Base score

    def test_score_is_integer(self):
        """Score should always be an integer."""
        metadata = AnalysisMetadata()
        result = compute_authenticity_score(metadata, anomalies=[], extracted_text=None)
        assert isinstance(result, int)

    def test_score_in_valid_range(self):
        """Score should always be in [0, 100]."""
        metadata = AnalysisMetadata()
        result = compute_authenticity_score(metadata, anomalies=[], extracted_text=None)
        assert 0 <= result <= 100

    def test_metadata_boosts_score(self):
        """Present metadata fields should increase the score."""
        metadata = AnalysisMetadata(
            creationDate=MetadataField(value="2024-01-01", confidence=ConfidenceLevel.present),
            deviceInfo=MetadataField(value="Canon EOS", confidence=ConfidenceLevel.present),
        )
        result = compute_authenticity_score(metadata, anomalies=[], extracted_text=None)
        assert result > 70  # Higher than base

    def test_anomalies_reduce_score(self):
        """Detected anomalies should decrease the score."""
        metadata = AnalysisMetadata()
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.pixel_inconsistency,
                description="Test anomaly",
                region=AnomalyRegion(x=0, y=0, w=50, h=50),
            )
        ]
        result = compute_authenticity_score(metadata, anomalies=anomalies, extracted_text=None)
        assert result < 70  # Lower than base

    def test_ocr_text_boosts_score(self):
        """Presence of extracted text should slightly increase the score."""
        metadata = AnalysisMetadata()
        result_with_text = compute_authenticity_score(
            metadata, anomalies=[], extracted_text="Some extracted text"
        )
        result_without_text = compute_authenticity_score(
            metadata, anomalies=[], extracted_text=None
        )
        assert result_with_text > result_without_text

    def test_many_anomalies_can_reach_zero(self):
        """Enough anomalies should drive the score to 0."""
        metadata = AnalysisMetadata()
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.editing_tool_signature,
                description=f"Anomaly {i}",
                region=AnomalyRegion(x=0, y=0, w=10, h=10),
            )
            for i in range(10)
        ]
        result = compute_authenticity_score(metadata, anomalies=anomalies, extracted_text=None)
        assert result == 0

    def test_full_metadata_and_text_capped_at_100(self):
        """Score should never exceed 100 even with all positive signals."""
        metadata = AnalysisMetadata(
            creationDate=MetadataField(value="2024-01-01", confidence=ConfidenceLevel.present),
            modificationHistory=MetadataField(value=["2024-01-02"], confidence=ConfidenceLevel.present),
            deviceInfo=MetadataField(value="Canon EOS", confidence=ConfidenceLevel.present),
            geolocation=MetadataField(value={"lat": 1.0, "lon": 2.0}, confidence=ConfidenceLevel.present),
        )
        result = compute_authenticity_score(
            metadata, anomalies=[], extracted_text="Lots of text here"
        )
        assert result <= 100

    def test_combined_positive_and_negative_signals(self):
        """Score should reflect the balance of positive and negative signals."""
        metadata = AnalysisMetadata(
            creationDate=MetadataField(value="2024-01-01", confidence=ConfidenceLevel.present),
            deviceInfo=MetadataField(value="Canon EOS", confidence=ConfidenceLevel.present),
        )
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.compression_artifact,
                description="Minor artifact",
                region=AnomalyRegion(x=0, y=0, w=20, h=20),
            )
        ]
        result = compute_authenticity_score(
            metadata, anomalies=anomalies, extracted_text="Some text"
        )
        # Base(70) + metadata(10) + ocr(5) - anomaly(10) = 75
        assert result == 75


class TestComputeMetadataBonus:
    """Tests for the metadata bonus computation."""

    def test_all_absent_returns_zero(self):
        """All absent fields should produce zero bonus."""
        metadata = AnalysisMetadata()
        assert _compute_metadata_bonus(metadata) == 0.0

    def test_present_field_adds_full_bonus(self):
        """A field with 'present' confidence adds the full per-field bonus."""
        metadata = AnalysisMetadata(
            creationDate=MetadataField(value="2024-01-01", confidence=ConfidenceLevel.present),
        )
        assert _compute_metadata_bonus(metadata) == 5.0

    def test_inferred_field_adds_partial_bonus(self):
        """A field with 'inferred' confidence adds a partial bonus."""
        metadata = AnalysisMetadata(
            creationDate=MetadataField(value="2024-01-01", confidence=ConfidenceLevel.inferred),
        )
        assert _compute_metadata_bonus(metadata) == 2.0

    def test_multiple_present_fields_accumulate(self):
        """Multiple present fields should accumulate bonuses."""
        metadata = AnalysisMetadata(
            creationDate=MetadataField(value="2024-01-01", confidence=ConfidenceLevel.present),
            deviceInfo=MetadataField(value="Canon", confidence=ConfidenceLevel.present),
            geolocation=MetadataField(value={"lat": 1.0, "lon": 2.0}, confidence=ConfidenceLevel.present),
        )
        assert _compute_metadata_bonus(metadata) == 15.0

    def test_bonus_capped_at_maximum(self):
        """Total metadata bonus should not exceed the cap."""
        metadata = AnalysisMetadata(
            creationDate=MetadataField(value="2024-01-01", confidence=ConfidenceLevel.present),
            modificationHistory=MetadataField(value=["2024-01-02"], confidence=ConfidenceLevel.present),
            deviceInfo=MetadataField(value="Canon", confidence=ConfidenceLevel.present),
            geolocation=MetadataField(value={"lat": 1.0, "lon": 2.0}, confidence=ConfidenceLevel.present),
        )
        # 4 * 5 = 20, which equals the cap
        assert _compute_metadata_bonus(metadata) == 20.0

    def test_mixed_confidence_levels(self):
        """Mix of present and inferred should sum correctly."""
        metadata = AnalysisMetadata(
            creationDate=MetadataField(value="2024-01-01", confidence=ConfidenceLevel.present),
            deviceInfo=MetadataField(value="Canon", confidence=ConfidenceLevel.inferred),
        )
        assert _compute_metadata_bonus(metadata) == 7.0


class TestComputeOcrBonus:
    """Tests for the OCR text bonus computation."""

    def test_none_text_returns_zero(self):
        """None text should produce zero bonus."""
        assert _compute_ocr_bonus(None) == 0.0

    def test_empty_text_returns_zero(self):
        """Empty string should produce zero bonus."""
        assert _compute_ocr_bonus("") == 0.0

    def test_whitespace_only_returns_zero(self):
        """Whitespace-only text should produce zero bonus."""
        assert _compute_ocr_bonus("   \n\t  ") == 0.0

    def test_valid_text_returns_bonus(self):
        """Non-empty text should produce the OCR bonus."""
        assert _compute_ocr_bonus("Hello world") == 5.0

    def test_long_text_same_bonus(self):
        """Bonus should be the same regardless of text length."""
        assert _compute_ocr_bonus("Short") == _compute_ocr_bonus("A" * 10000)


class TestComputeAnomalyPenalty:
    """Tests for the anomaly penalty computation."""

    def test_no_anomalies_returns_zero(self):
        """Empty anomaly list should produce zero penalty."""
        assert _compute_anomaly_penalty([]) == 0.0

    def test_pixel_inconsistency_penalty(self):
        """Pixel inconsistency should apply its specific penalty."""
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.pixel_inconsistency,
                description="Test",
                region=AnomalyRegion(x=0, y=0, w=10, h=10),
            )
        ]
        assert _compute_anomaly_penalty(anomalies) == 15.0

    def test_compression_artifact_penalty(self):
        """Compression artifact should apply its specific penalty."""
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.compression_artifact,
                description="Test",
                region=AnomalyRegion(x=0, y=0, w=10, h=10),
            )
        ]
        assert _compute_anomaly_penalty(anomalies) == 10.0

    def test_editing_tool_signature_penalty(self):
        """Editing tool signature should apply its specific (highest) penalty."""
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.editing_tool_signature,
                description="Test",
                region=AnomalyRegion(x=0, y=0, w=10, h=10),
            )
        ]
        assert _compute_anomaly_penalty(anomalies) == 20.0

    def test_multiple_anomalies_accumulate(self):
        """Multiple anomalies should accumulate penalties."""
        anomalies = [
            AnomalyEntry(
                type=AnomalyType.pixel_inconsistency,
                description="Test 1",
                region=AnomalyRegion(x=0, y=0, w=10, h=10),
            ),
            AnomalyEntry(
                type=AnomalyType.compression_artifact,
                description="Test 2",
                region=AnomalyRegion(x=20, y=20, w=10, h=10),
            ),
        ]
        assert _compute_anomaly_penalty(anomalies) == 25.0

    def test_editing_signature_most_severe(self):
        """Editing tool signature should have the highest penalty."""
        pixel = _compute_anomaly_penalty([
            AnomalyEntry(
                type=AnomalyType.pixel_inconsistency,
                description="Test",
                region=AnomalyRegion(x=0, y=0, w=10, h=10),
            )
        ])
        compression = _compute_anomaly_penalty([
            AnomalyEntry(
                type=AnomalyType.compression_artifact,
                description="Test",
                region=AnomalyRegion(x=0, y=0, w=10, h=10),
            )
        ])
        editing = _compute_anomaly_penalty([
            AnomalyEntry(
                type=AnomalyType.editing_tool_signature,
                description="Test",
                region=AnomalyRegion(x=0, y=0, w=10, h=10),
            )
        ])
        assert editing > pixel > compression


class TestClampScore:
    """Tests for the score clamping function."""

    def test_normal_value_unchanged(self):
        """Values within [0, 100] should be rounded to nearest int."""
        assert _clamp_score(50.0) == 50
        assert _clamp_score(75.5) == 76
        assert _clamp_score(0.0) == 0
        assert _clamp_score(100.0) == 100

    def test_negative_clamped_to_zero(self):
        """Negative values should be clamped to 0."""
        assert _clamp_score(-10.0) == 0
        assert _clamp_score(-100.0) == 0

    def test_above_100_clamped_to_100(self):
        """Values above 100 should be clamped to 100."""
        assert _clamp_score(110.0) == 100
        assert _clamp_score(200.0) == 100

    def test_returns_integer(self):
        """Result should always be an integer."""
        assert isinstance(_clamp_score(50.7), int)
        assert isinstance(_clamp_score(-5.3), int)
        assert isinstance(_clamp_score(150.9), int)
