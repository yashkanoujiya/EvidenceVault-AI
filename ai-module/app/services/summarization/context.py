"""Structured analysis context for the summarization system.

Provides the AnalysisContext dataclass that packages pipeline inputs
into a structured-only format suitable for sending to an LLM. The
builder guarantees that raw bytes, binary data, and filesystem paths
are excluded from the prompt payload.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

from app.models.schemas import (
    AnalysisMetadata,
    AnomalyEntry,
    ConfidenceLevel,
    EvidenceClassification,
)


@dataclass
class AnalysisContext:
    """Structured-only data package for LLM summarization.

    Contains only whitelisted structured fields derived from the
    analysis pipeline. Raw file bytes, binary data, and filesystem
    paths are never included.

    Attributes:
        extracted_text: OCR-extracted text content, or None.
        metadata: Serialized metadata dict {field: {value, confidence}}.
        classifications: List of classification label strings.
        authenticity_score: Integer score 0-100.
        anomalies: List of anomaly dicts [{type, description}].
        blockchain_verified: Optional blockchain verification status.
    """

    extracted_text: str | None
    metadata: dict[str, Any]
    classifications: list[str]
    authenticity_score: int
    anomalies: list[dict[str, str]]
    blockchain_verified: bool | None = None

    # Private references to original objects for template provider reuse
    _metadata_obj: AnalysisMetadata = field(default_factory=AnalysisMetadata, repr=False)
    _anomaly_objs: list[AnomalyEntry] = field(default_factory=list, repr=False)
    _classification_objs: list[EvidenceClassification] = field(default_factory=list, repr=False)

    @classmethod
    def from_pipeline(
        cls,
        extracted_text: str | None,
        metadata: AnalysisMetadata,
        anomalies: list[AnomalyEntry],
        authenticity_score: int,
        classifications: list[EvidenceClassification],
        blockchain_verified: bool | None = None,
    ) -> "AnalysisContext":
        """Build an AnalysisContext from raw pipeline inputs.

        Serializes inputs into whitelisted structured fields only.
        Always produces a valid context even when every input is empty
        (empty/None OCR, no metadata, no classifications, no anomalies),
        rendering explicit empty values rather than omitting fields.

        Args:
            extracted_text: OCR-extracted text, or None.
            metadata: Pipeline AnalysisMetadata object.
            anomalies: List of detected AnomalyEntry objects.
            authenticity_score: Integer score 0-100.
            classifications: List of EvidenceClassification enums.
            blockchain_verified: Optional blockchain verification status.

        Returns:
            A new AnalysisContext with structured fields populated.
        """
        # Serialize metadata to structured dict (value + confidence only)
        metadata_dict = _serialize_metadata(metadata)

        # Serialize classifications to label strings
        classification_labels = [c.value for c in classifications]

        # Serialize anomalies to type + description only (no region coords)
        anomaly_list = [
            {"type": a.type.value, "description": a.description}
            for a in anomalies
        ]

        return cls(
            extracted_text=extracted_text,
            metadata=metadata_dict,
            classifications=classification_labels,
            authenticity_score=authenticity_score,
            anomalies=anomaly_list,
            blockchain_verified=blockchain_verified,
            _metadata_obj=metadata,
            _anomaly_objs=anomalies,
            _classification_objs=classifications,
        )

    def to_prompt_payload(self) -> str:
        """Render structured data as a compact JSON block for the LLM.

        Produces only whitelisted structured fields. Never includes raw
        file bytes, binary data, or filesystem paths. Empty inputs are
        rendered as explicit empty values ("", {}, []).

        Returns:
            A JSON-formatted string containing only structured analysis data.
        """
        payload = {
            "extracted_text": self.extracted_text or "",
            "metadata": self.metadata,
            "classifications": self.classifications,
            "authenticity_score": self.authenticity_score,
            "anomalies": self.anomalies,
            "blockchain_verified": self.blockchain_verified,
        }
        return json.dumps(payload, indent=2, default=str)


def _serialize_metadata(metadata: AnalysisMetadata) -> dict[str, Any]:
    """Serialize AnalysisMetadata to a structured dict.

    Extracts value and confidence for each metadata field. Produces
    an explicit empty structure when no metadata is present.

    Args:
        metadata: The pipeline AnalysisMetadata object.

    Returns:
        A dict mapping field names to {value, confidence} pairs.
    """
    result: dict[str, Any] = {}

    # Creation date
    result["creationDate"] = {
        "value": metadata.creationDate.value,
        "confidence": metadata.creationDate.confidence.value,
    }

    # Modification history
    result["modificationHistory"] = {
        "value": metadata.modificationHistory.value,
        "confidence": metadata.modificationHistory.confidence.value,
    }

    # Device info
    result["deviceInfo"] = {
        "value": metadata.deviceInfo.value,
        "confidence": metadata.deviceInfo.confidence.value,
    }

    # Geolocation
    result["geolocation"] = {
        "value": metadata.geolocation.value,
        "confidence": metadata.geolocation.confidence.value,
    }

    return result
