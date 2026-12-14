"""Analysis router for the EvidenceVault AI Module.

Provides the POST /analyze endpoint that orchestrates the full AI analysis
pipeline: OCR → metadata → anomaly detection → classification → scoring → summarization.

Enforces a 120-second timeout and returns descriptive errors for unsupported
formats or corrupted data.
"""

import asyncio
import inspect
import logging
import tempfile
import time
from pathlib import Path

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.models.schemas import (
    AnalysisMetadata,
    ConfidenceLevel,
    AnalysisResult,
    AnalysisStatus,
    AnomalyEntry,
    EvidenceClassification,
    SummaryMetadata,
)
from app.services import anomaly_service, classifier_service, metadata_service, ocr_service, scorer_service
from app.services.summarization import generate_summary as _provider_generate_summary

logger = logging.getLogger(__name__)

router = APIRouter()

# Maximum analysis timeout in seconds
ANALYSIS_TIMEOUT_SECONDS = 120

# Supported file types for analysis
SUPPORTED_FILE_TYPES = {
    "image/png", "image/jpeg", "image/jpg", "image/tiff", "image/bmp",
    "image/gif", "image/webp",
    "application/pdf",
    "text/plain",
    "video/mp4", "video/mpeg", "video/quicktime", "video/x-msvideo", "video/webm",
    "audio/mpeg", "audio/wav", "audio/ogg", "audio/flac", "audio/aac",
    "message/rfc822",
}


class AnalysisTimeoutError(Exception):
    """Raised when analysis exceeds the timeout limit."""

    def __init__(self, step: str, elapsed_seconds: float):
        self.step = step
        self.elapsed_seconds = elapsed_seconds
        super().__init__(
            f"Analysis timed out after {elapsed_seconds:.1f}s during step: {step}"
        )


def _is_image_type(file_type: str) -> bool:
    """Check if the file type is an image that supports full analysis."""
    return file_type.lower().startswith("image/")


def _validate_file_type(file_type: str) -> None:
    """Validate that the file type is supported for analysis.

    Raises:
        HTTPException: If the file type is not supported.
    """
    if not file_type:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Missing file type",
                "reason": "unsupported_format",
                "message": "The fileType field is required.",
            },
        )

    normalized = file_type.lower().strip()
    # Check against supported types and prefixes
    is_supported = (
        normalized in SUPPORTED_FILE_TYPES
        or normalized.startswith("image/")
        or normalized.startswith("video/")
        or normalized.startswith("audio/")
    )

    if not is_supported:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Unsupported file format",
                "reason": "unsupported_format",
                "message": (
                    f"File type '{file_type}' is not supported for analysis. "
                    f"Supported types include images, documents (PDF, text), "
                    f"video, audio, and email formats."
                ),
            },
        )


async def _run_with_timeout(
    coro_or_func,
    step_name: str,
    start_time: float,
    *args,
    **kwargs,
):
    """Run a function with timeout enforcement.

    Checks elapsed time before and after execution. If the total analysis
    time exceeds ANALYSIS_TIMEOUT_SECONDS, raises AnalysisTimeoutError.

    Args:
        coro_or_func: The function or coroutine to execute.
        step_name: Name of the current analysis step (for error reporting).
        start_time: The time.time() when analysis started.
        *args: Positional arguments for the function.
        **kwargs: Keyword arguments for the function.

    Returns:
        The result of the function call.

    Raises:
        AnalysisTimeoutError: If the timeout is exceeded.
    """
    elapsed = time.time() - start_time
    if elapsed >= ANALYSIS_TIMEOUT_SECONDS:
        raise AnalysisTimeoutError(step=step_name, elapsed_seconds=elapsed)

    remaining = ANALYSIS_TIMEOUT_SECONDS - elapsed

    # If remaining time is too small, treat as timeout
    if remaining <= 0:
        raise AnalysisTimeoutError(step=step_name, elapsed_seconds=elapsed)

    # Run synchronous functions in a thread pool to avoid blocking
    if inspect.iscoroutinefunction(coro_or_func):
        try:
            result = await asyncio.wait_for(
                coro_or_func(*args, **kwargs), timeout=remaining
            )
        except asyncio.TimeoutError:
            elapsed = time.time() - start_time
            raise AnalysisTimeoutError(step=step_name, elapsed_seconds=elapsed)
    else:
        loop = asyncio.get_event_loop()
        try:
            result = await asyncio.wait_for(
                loop.run_in_executor(None, lambda: coro_or_func(*args, **kwargs)),
                timeout=remaining,
            )
        except asyncio.TimeoutError:
            elapsed = time.time() - start_time
            raise AnalysisTimeoutError(step=step_name, elapsed_seconds=elapsed)

    # Check again after execution
    elapsed = time.time() - start_time
    if elapsed >= ANALYSIS_TIMEOUT_SECONDS:
        raise AnalysisTimeoutError(step=step_name, elapsed_seconds=elapsed)

    return result


@router.post("/analyze", response_model=AnalysisResult)
async def analyze_evidence(
    file: UploadFile = File(...),
    evidenceId: str = Form(...),
    fileType: str = Form(...),
) -> AnalysisResult:
    """Analyze an evidence file through the full AI pipeline.

    Orchestrates: OCR → metadata extraction → anomaly detection →
    classification → authenticity scoring → forensic summarization.

    Enforces a 120-second timeout. On timeout, returns an error indicating
    which analysis step was in progress.

    Args:
        file: The evidence file to analyze (multipart upload).
        evidenceId: Unique identifier of the evidence item.
        fileType: MIME type of the file.

    Returns:
        AnalysisResult with all analysis findings.

    Raises:
        HTTPException: On unsupported format, corrupted data, or timeout.
    """
    start_time = time.time()

    # Validate file type
    _validate_file_type(fileType)

    # Read file content
    try:
        file_bytes = await file.read()
    except Exception as e:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Failed to read file",
                "reason": "corrupted_data",
                "message": f"Could not read the uploaded file: {str(e)}",
            },
        )

    if not file_bytes:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "Empty file",
                "reason": "corrupted_data",
                "message": "The uploaded file is empty.",
            },
        )

    # Write to a temporary file for services that need file paths
    temp_file_path = None
    try:
        suffix = Path(file.filename).suffix if file.filename else ""
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp.write(file_bytes)
            temp_file_path = tmp.name

        # Run the analysis pipeline
        result = await _run_analysis_pipeline(
            file_bytes=file_bytes,
            temp_file_path=temp_file_path,
            evidence_id=evidenceId,
            file_type=fileType,
            filename=file.filename,
            start_time=start_time,
        )
        return result

    except AnalysisTimeoutError as e:
        elapsed_ms = int((time.time() - start_time) * 1000)
        raise HTTPException(
            status_code=408,
            detail={
                "error": "Analysis timeout",
                "reason": "timeout",
                "message": (
                    f"Analysis timed out after {ANALYSIS_TIMEOUT_SECONDS} seconds. "
                    f"The step in progress was: {e.step}"
                ),
                "step_in_progress": e.step,
                "elapsed_ms": elapsed_ms,
            },
        )
    except asyncio.TimeoutError:
        elapsed_ms = int((time.time() - start_time) * 1000)
        raise HTTPException(
            status_code=408,
            detail={
                "error": "Analysis timeout",
                "reason": "timeout",
                "message": (
                    f"Analysis timed out after {ANALYSIS_TIMEOUT_SECONDS} seconds."
                ),
                "elapsed_ms": elapsed_ms,
            },
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Unexpected error during analysis of evidence {evidenceId}")
        raise HTTPException(
            status_code=500,
            detail={
                "error": "Analysis failed",
                "reason": "internal_error",
                "message": f"An unexpected error occurred during analysis: {str(e)}",
            },
        )
    finally:
        # Clean up temporary file
        if temp_file_path:
            try:
                Path(temp_file_path).unlink(missing_ok=True)
            except OSError:
                pass


async def _run_analysis_pipeline(
    file_bytes: bytes,
    temp_file_path: str,
    evidence_id: str,
    file_type: str,
    filename: str | None,
    start_time: float,
) -> AnalysisResult:
    """Execute the full analysis pipeline with timeout enforcement.

    Pipeline steps:
    1. OCR extraction (images/documents only)
    2. Metadata extraction
    3. Anomaly detection (images only)
    4. Classification
    5. Authenticity scoring
    6. Forensic summarization

    Args:
        file_bytes: Raw file content bytes.
        temp_file_path: Path to temporary file on disk.
        evidence_id: Evidence item identifier.
        file_type: MIME type of the file.
        filename: Original filename.
        start_time: Pipeline start timestamp.

    Returns:
        Complete AnalysisResult.
    """
    is_image = _is_image_type(file_type)
    extracted_text: str | None = None
    metadata: AnalysisMetadata = AnalysisMetadata()
    anomalies: list[AnomalyEntry] = []
    classifications: list[EvidenceClassification] = []

    # Step 1: OCR extraction (for images and documents)
    if file_type.lower() in ("application/pdf", "text/plain", "message/rfc822"):
        from app.services.documents import extract_document
        extracted_text = await _run_with_timeout(
            extract_document, "document_extraction", start_time, file_bytes, file_type.lower()
        )
    elif is_image:
        try:
            extracted_text = await _run_with_timeout(
                ocr_service.extract_text,
                "ocr_extraction",
                start_time,
                file_bytes,
            )
        except AnalysisTimeoutError:
            raise
        except ocr_service.UnsupportedFormatError:
            # Not all files support OCR - this is acceptable
            extracted_text = None
        except ocr_service.TesseractNotAvailableError:
            # Tesseract not installed - skip OCR gracefully
            logger.warning("Tesseract not available, skipping OCR extraction")
            extracted_text = None
        except ocr_service.OCRError as e:
            logger.warning(f"OCR extraction failed: {e.message}")
            extracted_text = None

    media_note = ""
    if file_type.lower().startswith(("audio/", "video/")):
        from app.services.media import sample_video, transcribe
        extractor = sample_video if file_type.lower().startswith("video/") else transcribe
        extracted_text, media_note = await _run_with_timeout(
            extractor, "media_content", start_time, temp_file_path
        )

    # Step 2: Metadata extraction
    try:
        metadata = await _run_with_timeout(
            metadata_service.extract_metadata,
            "metadata_extraction",
            start_time,
            temp_file_path,
        )
    except AnalysisTimeoutError:
        raise
    except (FileNotFoundError, PermissionError, ValueError) as e:
        logger.warning(f"Metadata extraction failed: {str(e)}")
        metadata = AnalysisMetadata()

    # Filesystem timestamps describe the temporary analysis copy, not the original.
    for field in (metadata.creationDate, metadata.modificationHistory):
        if field.confidence == ConfidenceLevel.inferred:
            field.confidence = ConfidenceLevel.absent
            field.value = None

    # Step 3: Anomaly detection (images only)
    if is_image:
        try:
            anomalies = await _run_with_timeout(
                anomaly_service.detect_anomalies,
                "anomaly_detection",
                start_time,
                file_bytes,
            )
        except AnalysisTimeoutError:
            raise
        except Exception as e:
            logger.warning(f"Anomaly detection failed: {str(e)}")
            anomalies = []

    # Step 4: Classification
    try:
        classifications = await _run_with_timeout(
            classifier_service.classify_evidence,
            "classification",
            start_time,
            file_type,
            filename,
        )
    except AnalysisTimeoutError:
        raise
    except Exception as e:
        logger.warning(f"Classification failed: {str(e)}")
        classifications = []

    # Step 5: Authenticity scoring
    try:
        authenticity_score = await _run_with_timeout(
            scorer_service.compute_authenticity_score,
            "authenticity_scoring",
            start_time,
            metadata,
            anomalies,
            extracted_text,
        )
    except AnalysisTimeoutError:
        raise
    except Exception as e:
        logger.warning(f"Authenticity scoring failed: {str(e)}")
        raise HTTPException(status_code=500, detail='Scoring failed. Manual review required.') from e

    # Step 6: Forensic summarization
    summary_metadata = None
    try:
        summary_result = await _run_with_timeout(
            _provider_generate_summary,
            "summarization",
            start_time,
            extracted_text,
            metadata,
            anomalies,
            authenticity_score,
            classifications,
        )
        forensic_summary = summary_result.summary
        summary_metadata = SummaryMetadata(
            provider=summary_result.provider,
            generatedAt=summary_result.generated_at,
            model=summary_result.model,
        )
    except AnalysisTimeoutError:
        raise
    except Exception as e:
        logger.warning(f"Summarization failed: {str(e)}")
        forensic_summary = ""

    if file_type.lower().startswith(("audio/", "video/")):
        from app.services.documents import describe_media
        media = await _run_with_timeout(
            describe_media, "media_properties", start_time, temp_file_path, file_type.lower()
        )
        forensic_summary = media + " " + media_note + "\n\n" + forensic_summary

    if is_image:
        from app.services.regions import check_regions
        region = await _run_with_timeout(check_regions, "repeated_regions", start_time, file_bytes)
        forensic_summary += "\n\n" + region.describe()

    if file_type.lower() == "application/pdf":
        forensic_summary = ("PDF text extraction capped at 100,000 characters. OCR covers pages "
                            "without text in the first 20 pages only.\n\n" + forensic_summary)

    # Compute total processing time
    processing_time_ms = int((time.time() - start_time) * 1000)

    return AnalysisResult(
        evidenceId=evidence_id,
        extractedText=extracted_text,
        metadata=metadata,
        anomalies=anomalies,
        authenticityScore=authenticity_score,
        classifications=classifications,
        forensicSummary=forensic_summary,
        summaryMetadata=summary_metadata,
        processingTimeMs=processing_time_ms,
        status=AnalysisStatus.complete,
    )
