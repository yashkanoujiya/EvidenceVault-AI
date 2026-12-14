"""Forensic summarizer service for the EvidenceVault AI Module.

Generates natural language summaries of forensic analysis findings,
combining OCR results, metadata, anomalies, classifications, and
authenticity score into a human-readable forensic summary string.
"""

from app.models.schemas import (
    AnalysisMetadata,
    AnomalyEntry,
    AnomalyType,
    ConfidenceLevel,
    EvidenceClassification,
)


def generate_summary(
    extracted_text: str | None,
    metadata: AnalysisMetadata,
    anomalies: list[AnomalyEntry],
    authenticity_score: int,
    classifications: list[EvidenceClassification],
    *, include_legacy_score: bool = True,
) -> str:
    """Generate a natural language forensic summary of analysis findings.

    Produces a human-readable summary describing what was found during
    analysis: text extracted, metadata present, anomalies detected, and
    the overall authenticity assessment.

    Args:
        extracted_text: OCR-extracted text content, or None if no text found.
        metadata: Extracted metadata with confidence indicators.
        anomalies: List of detected anomalies.
        authenticity_score: Integer score 0-100 representing confidence
            that the evidence is genuine.
        classifications: List of evidence type classifications.

    Returns:
        A natural language forensic summary string.
    """
    sections: list[str] = []

    # Section 1: Classification summary
    classification_section = _summarize_classifications(classifications)
    if classification_section:
        sections.append(classification_section)

    # Section 2: OCR / text extraction summary
    text_section = _summarize_text_extraction(extracted_text)
    if text_section:
        sections.append(text_section)

    # Section 3: Metadata summary
    metadata_section = _summarize_metadata(metadata)
    if metadata_section:
        sections.append(metadata_section)

    # Section 4: Anomaly summary
    anomaly_section = _summarize_anomalies(anomalies)
    if anomaly_section:
        sections.append(anomaly_section)

    # Section 5: Authenticity assessment
    if include_legacy_score:
        sections.append(_summarize_authenticity(authenticity_score, anomalies))
    else:
        sections.append("Automated observations require independent review.")

    return " ".join(sections)


def _summarize_classifications(
    classifications: list[EvidenceClassification],
    *, include_legacy_score: bool = True,
) -> str:
    """Summarize the evidence classifications."""
    if not classifications:
        return "Evidence type could not be determined."

    labels = [c.value.replace("_", " ") for c in classifications]

    if len(labels) == 1:
        return f"This evidence item is classified as {labels[0]}."
    else:
        joined = ", ".join(labels[:-1]) + f" and {labels[-1]}"
        return f"This evidence item is classified as {joined}."


def _summarize_text_extraction(extracted_text: str | None) -> str:
    """Summarize OCR text extraction results."""
    if not extracted_text:
        return "No text content was extracted from this evidence item."

    text_stripped = extracted_text.strip()
    if not text_stripped:
        return "No text content was extracted from this evidence item."

    word_count = len(text_stripped.split())
    char_count = len(text_stripped)

    if word_count == 1:
        return f"Text extraction yielded 1 word ({char_count} characters)."
    else:
        return (
            f"Text extraction yielded {word_count} words "
            f"({char_count} characters)."
        )


def _summarize_metadata(metadata: AnalysisMetadata) -> str:
    """Summarize extracted metadata findings."""
    findings: list[str] = []

    # Creation date
    if metadata.creationDate.confidence == ConfidenceLevel.present:
        findings.append(f"creation date ({metadata.creationDate.value})")
    elif metadata.creationDate.confidence == ConfidenceLevel.inferred:
        findings.append("creation date (inferred from filesystem)")

    # Modification history
    if metadata.modificationHistory.confidence == ConfidenceLevel.present:
        mod_count = len(metadata.modificationHistory.value) if isinstance(
            metadata.modificationHistory.value, list
        ) else 0
        if mod_count > 0:
            findings.append(
                f"modification history ({mod_count} "
                f"{'entry' if mod_count == 1 else 'entries'})"
            )

    # Device info
    if metadata.deviceInfo.confidence == ConfidenceLevel.present:
        findings.append(f"device information ({metadata.deviceInfo.value})")

    # Geolocation
    if metadata.geolocation.confidence == ConfidenceLevel.present:
        findings.append("geolocation data")

    if not findings:
        return "No significant metadata was found in this evidence item."

    if len(findings) == 1:
        return f"Metadata analysis found {findings[0]}."
    else:
        joined = ", ".join(findings[:-1]) + f" and {findings[-1]}"
        return f"Metadata analysis found {joined}."


def _summarize_anomalies(anomalies: list[AnomalyEntry]) -> str:
    """Summarize detected anomalies."""
    if not anomalies:
        return "No anomalies were detected during analysis."

    # Group anomalies by type
    type_counts: dict[AnomalyType, int] = {}
    for anomaly in anomalies:
        type_counts[anomaly.type] = type_counts.get(anomaly.type, 0) + 1

    type_descriptions: list[str] = []
    for anomaly_type, count in type_counts.items():
        label = anomaly_type.value.replace("_", " ")
        if count == 1:
            type_descriptions.append(f"1 {label}")
        else:
            type_descriptions.append(f"{count} {label}{'s' if count > 1 else ''}")

    total = len(anomalies)
    anomaly_word = "anomaly" if total == 1 else "anomalies"

    if len(type_descriptions) == 1:
        detail = type_descriptions[0]
    else:
        detail = ", ".join(type_descriptions[:-1]) + f" and {type_descriptions[-1]}"

    return (
        f"Analysis detected {total} {anomaly_word}: {detail}. "
        f"These findings do not establish manipulation. Compression, processing or ordinary image texture can produce them."
    )


def _summarize_authenticity(
    score: int, anomalies: list[AnomalyEntry]
) -> str:
    """Summarize the overall authenticity assessment."""
    if score >= 80:
        level = "high"
        assessment = "A high score does not establish that the file is genuine or unaltered."
    elif score >= 60:
        level = "moderate"
        assessment = "The evidence shows some indicators that warrant further review."
    elif score >= 40:
        level = "low"
        assessment = "Review individual anomalies and missing metadata before drawing conclusions."
    else:
        level = "very low"
        assessment = "Review the original file. A low score alone cannot establish manipulation or alteration."

    return (
        f"Overall authenticity score: {score}/100 ({level} heuristic band). This uncalibrated score is not a probability. "
        f"{assessment}"
    )
