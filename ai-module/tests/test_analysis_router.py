"""Unit tests for the analysis router.

Tests the POST /analyze endpoint including:
- Successful analysis pipeline orchestration
- Timeout enforcement with step identification
- Unsupported format error handling
- Corrupted/empty file error handling
- Missing required fields
"""

import asyncio
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models.schemas import (
    AnalysisMetadata,
    AnalysisStatus,
    AnomalyEntry,
    AnomalyRegion,
    AnomalyType,
    ConfidenceLevel,
    EvidenceClassification,
    MetadataField,
)
from app.services import ocr_service
from app.services.summarization.base import SummaryResult

client = TestClient(app)


# --- Helper fixtures ---


def _create_test_image_bytes() -> bytes:
    """Create minimal valid PNG bytes for testing."""
    # Minimal 1x1 white PNG
    import struct
    import zlib

    def _make_png():
        signature = b"\x89PNG\r\n\x1a\n"

        # IHDR chunk
        ihdr_data = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
        ihdr_crc = zlib.crc32(b"IHDR" + ihdr_data) & 0xFFFFFFFF
        ihdr = struct.pack(">I", 13) + b"IHDR" + ihdr_data + struct.pack(">I", ihdr_crc)

        # IDAT chunk
        raw_data = b"\x00\xff\xff\xff"  # filter byte + RGB white pixel
        compressed = zlib.compress(raw_data)
        idat_crc = zlib.crc32(b"IDAT" + compressed) & 0xFFFFFFFF
        idat = struct.pack(">I", len(compressed)) + b"IDAT" + compressed + struct.pack(">I", idat_crc)

        # IEND chunk
        iend_crc = zlib.crc32(b"IEND") & 0xFFFFFFFF
        iend = struct.pack(">I", 0) + b"IEND" + struct.pack(">I", iend_crc)

        return signature + ihdr + idat + iend

    return _make_png()


def _make_summary_result(text: str) -> SummaryResult:
    """Create a SummaryResult for use in test mocks."""
    return SummaryResult(
        summary=text,
        provider="template",
        generated_at="2024-01-01T00:00:00+00:00",
        model=None,
    )


# --- Tests for successful analysis ---


@patch("app.routers.analysis_router._provider_generate_summary")
@patch("app.routers.analysis_router.scorer_service.compute_authenticity_score")
@patch("app.routers.analysis_router.classifier_service.classify_evidence")
@patch("app.routers.analysis_router.anomaly_service.detect_anomalies")
@patch("app.routers.analysis_router.metadata_service.extract_metadata")
@patch("app.routers.analysis_router.ocr_service.extract_text")
def test_analyze_image_success(
    mock_ocr,
    mock_metadata,
    mock_anomaly,
    mock_classifier,
    mock_scorer,
    mock_summarizer,
):
    """Test successful analysis of an image file."""
    # Setup mocks
    mock_ocr.return_value = "Extracted text content"
    mock_metadata.return_value = AnalysisMetadata(
        creationDate=MetadataField(value="2024-01-01T00:00:00", confidence=ConfidenceLevel.present),
    )
    mock_anomaly.return_value = []
    mock_classifier.return_value = [EvidenceClassification.image]
    mock_scorer.return_value = 85
    mock_summarizer.return_value = _make_summary_result("This evidence appears genuine.")

    image_bytes = _create_test_image_bytes()

    response = client.post(
        "/analyze",
        files={"file": ("test.png", image_bytes, "image/png")},
        data={"evidenceId": "ev-123", "fileType": "image/png"},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["evidenceId"] == "ev-123"
    assert result["extractedText"] == "Extracted text content"
    assert result["authenticityScore"] == 85
    assert result["status"] == "complete"
    assert result["processingTimeMs"] >= 0
    assert result["forensicSummary"].startswith("This evidence appears genuine.")
    assert "region" in result["forensicSummary"].lower()
    assert "image" in result["classifications"]
    # Verify summaryMetadata is populated
    assert result["summaryMetadata"] is not None
    assert result["summaryMetadata"]["provider"] == "template"
    assert result["summaryMetadata"]["generatedAt"] == "2024-01-01T00:00:00+00:00"


@patch("app.routers.analysis_router._provider_generate_summary")
@patch("app.routers.analysis_router.scorer_service.compute_authenticity_score")
@patch("app.routers.analysis_router.classifier_service.classify_evidence")
@patch("app.routers.analysis_router.metadata_service.extract_metadata")
@patch("app.services.documents.extract_document")
def test_analyze_document_skips_anomaly_detection(
    mock_ocr,
    mock_metadata,
    mock_classifier,
    mock_scorer,
    mock_summarizer,
):
    """Test that non-image files skip anomaly detection."""
    mock_ocr.return_value = "Document text"
    mock_metadata.return_value = AnalysisMetadata()
    mock_classifier.return_value = [EvidenceClassification.document]
    mock_scorer.return_value = 72
    mock_summarizer.return_value = _make_summary_result("Document summary.")

    response = client.post(
        "/analyze",
        files={"file": ("doc.pdf", b"fake pdf content", "application/pdf")},
        data={"evidenceId": "ev-456", "fileType": "application/pdf"},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["evidenceId"] == "ev-456"
    assert result["anomalies"] == []
    assert result["status"] == "complete"


@patch("app.routers.analysis_router._provider_generate_summary")
@patch("app.routers.analysis_router.scorer_service.compute_authenticity_score")
@patch("app.routers.analysis_router.classifier_service.classify_evidence")
@patch("app.routers.analysis_router.metadata_service.extract_metadata")
def test_analyze_video_skips_ocr_and_anomaly(
    mock_metadata,
    mock_classifier,
    mock_scorer,
    mock_summarizer,
):
    """Test that video files skip OCR and anomaly detection."""
    mock_metadata.return_value = AnalysisMetadata()
    mock_classifier.return_value = [EvidenceClassification.video]
    mock_scorer.return_value = 70
    mock_summarizer.return_value = _make_summary_result("Video summary.")

    response = client.post(
        "/analyze",
        files={"file": ("video.mp4", b"fake video content", "video/mp4")},
        data={"evidenceId": "ev-789", "fileType": "video/mp4"},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["evidenceId"] == "ev-789"
    assert result["extractedText"] is None
    assert result["anomalies"] == []


# --- Tests for unsupported format errors ---


def test_analyze_unsupported_file_type():
    """Test that unsupported file types return a descriptive error."""
    response = client.post(
        "/analyze",
        files={"file": ("test.xyz", b"some content", "application/x-unknown")},
        data={"evidenceId": "ev-100", "fileType": "application/x-unknown"},
    )

    assert response.status_code == 400
    detail = response.json()["detail"]
    assert detail["reason"] == "unsupported_format"
    assert "not supported" in detail["message"].lower()


def test_analyze_missing_file_type():
    """Test that empty/missing fileType returns an error."""
    response = client.post(
        "/analyze",
        files={"file": ("test.png", b"content", "image/png")},
        data={"evidenceId": "ev-101", "fileType": ""},
    )

    # FastAPI may return 422 for empty required form fields
    # or 400 from our validation - both are acceptable error responses
    assert response.status_code in (400, 422)


# --- Tests for corrupted/empty file errors ---


@patch("app.routers.analysis_router.metadata_service.extract_metadata")
@patch("app.routers.analysis_router.ocr_service.extract_text")
def test_analyze_empty_file(mock_ocr, mock_metadata):
    """Test that empty files return a descriptive error."""
    response = client.post(
        "/analyze",
        files={"file": ("test.png", b"", "image/png")},
        data={"evidenceId": "ev-102", "fileType": "image/png"},
    )

    assert response.status_code == 400
    detail = response.json()["detail"]
    assert detail["reason"] == "corrupted_data"
    assert "empty" in detail["message"].lower()


# --- Tests for timeout handling ---


@patch("app.routers.analysis_router.ANALYSIS_TIMEOUT_SECONDS", 0)
@patch("app.routers.analysis_router.ocr_service.extract_text")
def test_analyze_timeout_during_ocr(mock_ocr):
    """Test that timeout during OCR returns error with step info."""
    mock_ocr.return_value = "text"

    response = client.post(
        "/analyze",
        files={"file": ("test.png", _create_test_image_bytes(), "image/png")},
        data={"evidenceId": "ev-timeout", "fileType": "image/png"},
    )

    assert response.status_code == 408
    detail = response.json()["detail"]
    assert detail["reason"] == "timeout"
    assert "timed out" in detail["message"].lower()


@patch("app.routers.analysis_router.ANALYSIS_TIMEOUT_SECONDS", 0)
@patch("app.routers.analysis_router.metadata_service.extract_metadata")
def test_analyze_timeout_during_metadata(mock_metadata):
    """Test that timeout returns error with timeout reason."""
    mock_metadata.return_value = AnalysisMetadata()

    response = client.post(
        "/analyze",
        files={"file": ("doc.pdf", b"fake pdf content", "application/pdf")},
        data={"evidenceId": "ev-timeout-2", "fileType": "application/pdf"},
    )

    assert response.status_code == 408
    detail = response.json()["detail"]
    assert detail["reason"] == "timeout"


# --- Tests for graceful degradation ---


@patch("app.routers.analysis_router._provider_generate_summary")
@patch("app.routers.analysis_router.scorer_service.compute_authenticity_score")
@patch("app.routers.analysis_router.classifier_service.classify_evidence")
@patch("app.routers.analysis_router.anomaly_service.detect_anomalies")
@patch("app.routers.analysis_router.metadata_service.extract_metadata")
@patch("app.routers.analysis_router.ocr_service.extract_text")
def test_analyze_ocr_failure_continues_pipeline(
    mock_ocr,
    mock_metadata,
    mock_anomaly,
    mock_classifier,
    mock_scorer,
    mock_summarizer,
):
    """Test that OCR failure doesn't stop the rest of the pipeline."""
    mock_ocr.side_effect = ocr_service.OCRError("OCR failed", reason="extraction_error")
    mock_metadata.return_value = AnalysisMetadata()
    mock_anomaly.return_value = []
    mock_classifier.return_value = [EvidenceClassification.image]
    mock_scorer.return_value = 70
    mock_summarizer.return_value = _make_summary_result("Summary without OCR.")

    response = client.post(
        "/analyze",
        files={"file": ("test.png", _create_test_image_bytes(), "image/png")},
        data={"evidenceId": "ev-ocr-fail", "fileType": "image/png"},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["extractedText"] is None
    assert result["status"] == "complete"
    assert result["authenticityScore"] == 70


@patch("app.routers.analysis_router._provider_generate_summary")
@patch("app.routers.analysis_router.scorer_service.compute_authenticity_score")
@patch("app.routers.analysis_router.classifier_service.classify_evidence")
@patch("app.routers.analysis_router.anomaly_service.detect_anomalies")
@patch("app.routers.analysis_router.metadata_service.extract_metadata")
@patch("app.routers.analysis_router.ocr_service.extract_text")
def test_analyze_tesseract_unavailable_continues(
    mock_ocr,
    mock_metadata,
    mock_anomaly,
    mock_classifier,
    mock_scorer,
    mock_summarizer,
):
    """Test that missing Tesseract doesn't stop the pipeline."""
    mock_ocr.side_effect = ocr_service.TesseractNotAvailableError()
    mock_metadata.return_value = AnalysisMetadata()
    mock_anomaly.return_value = []
    mock_classifier.return_value = [EvidenceClassification.image]
    mock_scorer.return_value = 70
    mock_summarizer.return_value = _make_summary_result("Summary.")

    response = client.post(
        "/analyze",
        files={"file": ("test.png", _create_test_image_bytes(), "image/png")},
        data={"evidenceId": "ev-no-tess", "fileType": "image/png"},
    )

    assert response.status_code == 200
    result = response.json()
    assert result["extractedText"] is None
    assert result["status"] == "complete"


# --- Tests for required fields ---


def test_analyze_missing_evidence_id():
    """Test that missing evidenceId returns a validation error."""
    response = client.post(
        "/analyze",
        files={"file": ("test.png", b"content", "image/png")},
        data={"fileType": "image/png"},
    )

    assert response.status_code == 422


def test_analyze_missing_file():
    """Test that missing file returns a validation error."""
    response = client.post(
        "/analyze",
        data={"evidenceId": "ev-no-file", "fileType": "image/png"},
    )

    assert response.status_code == 422


# --- Test for anomaly results in response ---


@patch("app.routers.analysis_router._provider_generate_summary")
@patch("app.routers.analysis_router.scorer_service.compute_authenticity_score")
@patch("app.routers.analysis_router.classifier_service.classify_evidence")
@patch("app.routers.analysis_router.anomaly_service.detect_anomalies")
@patch("app.routers.analysis_router.metadata_service.extract_metadata")
@patch("app.routers.analysis_router.ocr_service.extract_text")
def test_analyze_with_anomalies_detected(
    mock_ocr,
    mock_metadata,
    mock_anomaly,
    mock_classifier,
    mock_scorer,
    mock_summarizer,
):
    """Test that detected anomalies are included in the response."""
    mock_ocr.return_value = "Some text"
    mock_metadata.return_value = AnalysisMetadata()
    mock_anomaly.return_value = [
        AnomalyEntry(
            type=AnomalyType.pixel_inconsistency,
            description="Suspicious region detected",
            region=AnomalyRegion(x=10, y=20, w=100, h=50),
        )
    ]
    mock_classifier.return_value = [EvidenceClassification.image, EvidenceClassification.screenshot]
    mock_scorer.return_value = 45
    mock_summarizer.return_value = _make_summary_result("Evidence shows signs of manipulation.")

    response = client.post(
        "/analyze",
        files={"file": ("screenshot.png", _create_test_image_bytes(), "image/png")},
        data={"evidenceId": "ev-anomaly", "fileType": "image/png"},
    )

    assert response.status_code == 200
    result = response.json()
    assert len(result["anomalies"]) == 1
    assert result["anomalies"][0]["type"] == "pixel_inconsistency"
    assert result["anomalies"][0]["region"]["x"] == 10
    assert result["authenticityScore"] == 45
    assert "image" in result["classifications"]
    assert "screenshot" in result["classifications"]
