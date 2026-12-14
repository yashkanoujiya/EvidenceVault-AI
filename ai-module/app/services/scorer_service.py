"""Authenticity scorer service for the EvidenceVault AI Module.

Implements a weighted scoring algorithm that combines:
- Metadata completeness (fields with 'present' confidence boost the score)
- Anomaly count and severity (reduce the score)
- OCR text presence (slight boost for text-bearing evidence)

Produces an integer score in the range [0, 100] where:
- Higher score = more likely genuine/unaltered
- Lower score = more likely tampered or incomplete evidence
"""

from app.models.schemas import (
    AnalysisMetadata,
    AnomalyEntry,
    AnomalyType,
    ConfidenceLevel,
)

# --- Weight configuration ---
# Base score that all evidence starts with
_BASE_SCORE = 70

# Metadata completeness bonuses (per field)
_METADATA_PRESENT_BONUS = 5  # Field directly found in file
_METADATA_INFERRED_BONUS = 2  # Field derived from indirect sources

# OCR text presence bonus
_OCR_TEXT_BONUS = 5

# Anomaly severity penalties
_ANOMALY_PENALTIES: dict[AnomalyType, int] = {
    AnomalyType.pixel_inconsistency: 15,
    AnomalyType.compression_artifact: 10,
    AnomalyType.editing_tool_signature: 20,
}

# Default penalty for unknown anomaly types
_DEFAULT_ANOMALY_PENALTY = 10

# Maximum total metadata bonus
_MAX_METADATA_BONUS = 20

# Maximum total OCR bonus
_MAX_OCR_BONUS = 5


def compute_authenticity_score(
    metadata: AnalysisMetadata,
    anomalies: list[AnomalyEntry],
    extracted_text: str | None = None,
) -> int:
    """Compute an authenticity score for an evidence item.

    This rule-based indicator is not calibrated against verified ground truth.
    It combines metadata completeness (positive signal), OCR text presence
    (slight positive signal), and anomaly detections (negative signal).

    Args:
        metadata: Extracted metadata with confidence indicators for each field.
        anomalies: List of detected anomalies from the anomaly detection service.
        extracted_text: OCR-extracted text content, or None if no text was found.

    Returns:
        Integer score in the range [0, 100].
    """
    score = float(_BASE_SCORE)

    # Add metadata completeness bonus
    metadata_bonus = _compute_metadata_bonus(metadata)
    score += metadata_bonus

    # Add OCR text presence bonus
    ocr_bonus = _compute_ocr_bonus(extracted_text)
    score += ocr_bonus

    # Subtract anomaly penalties
    anomaly_penalty = _compute_anomaly_penalty(anomalies)
    score -= anomaly_penalty

    # Clamp to [0, 100] and return as integer
    return _clamp_score(score)


def _compute_metadata_bonus(metadata: AnalysisMetadata) -> float:
    """Compute bonus points from metadata completeness.

    Each metadata field with 'present' confidence adds a full bonus.
    Fields with 'inferred' confidence add a partial bonus.
    Fields with 'absent' confidence add nothing.

    The total bonus is capped at _MAX_METADATA_BONUS.

    Args:
        metadata: The extracted metadata with confidence indicators.

    Returns:
        Bonus points as a float, capped at the maximum.
    """
    bonus = 0.0

    fields = [
        metadata.creationDate,
        metadata.modificationHistory,
        metadata.deviceInfo,
        metadata.geolocation,
    ]

    for field in fields:
        if field.confidence == ConfidenceLevel.present:
            bonus += _METADATA_PRESENT_BONUS
        elif field.confidence == ConfidenceLevel.inferred:
            bonus += _METADATA_INFERRED_BONUS

    return min(bonus, _MAX_METADATA_BONUS)


def _compute_ocr_bonus(extracted_text: str | None) -> float:
    """Compute bonus points from OCR text presence.

    Evidence containing readable text gets a slight boost, as text-bearing
    documents with intact text are less likely to be fabricated.

    Args:
        extracted_text: The OCR-extracted text, or None.

    Returns:
        Bonus points as a float.
    """
    if extracted_text and extracted_text.strip():
        return min(float(_OCR_TEXT_BONUS), float(_MAX_OCR_BONUS))
    return 0.0


def _compute_anomaly_penalty(anomalies: list[AnomalyEntry]) -> float:
    """Compute penalty points from detected anomalies.

    Each anomaly reduces the score based on its type/severity.
    More severe anomaly types (e.g., editing tool signatures) carry
    higher penalties than less severe ones (e.g., compression artifacts).

    Args:
        anomalies: List of detected anomalies.

    Returns:
        Total penalty points as a float.
    """
    penalty = 0.0

    for anomaly in anomalies:
        anomaly_penalty = _ANOMALY_PENALTIES.get(
            anomaly.type, _DEFAULT_ANOMALY_PENALTY
        )
        penalty += anomaly_penalty

    return penalty


def _clamp_score(score: float) -> int:
    """Clamp a score to the valid range [0, 100] and convert to integer.

    Args:
        score: Raw computed score as a float.

    Returns:
        Integer score clamped to [0, 100].
    """
    clamped = max(0.0, min(100.0, score))
    return int(round(clamped))
