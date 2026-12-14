"""OCR Service for the EvidenceVault AI Module.

Provides text extraction from images and documents using pytesseract,
preserving reading order and paragraph boundaries. Handles unsupported
formats and missing tesseract installations gracefully.
"""

import io
import logging
from pathlib import Path
from typing import Optional, Union

from PIL import Image, UnidentifiedImageError

logger = logging.getLogger(__name__)

# Supported image formats for OCR processing
SUPPORTED_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".tiff", ".tif", ".bmp", ".gif", ".webp",
}

SUPPORTED_MIME_TYPES = {
    "image/png", "image/jpeg", "image/tiff", "image/bmp",
    "image/gif", "image/webp",
}


class OCRError(Exception):
    """Raised when OCR processing encounters an error."""

    def __init__(self, message: str, reason: str = "ocr_failure"):
        self.message = message
        self.reason = reason
        super().__init__(self.message)


class UnsupportedFormatError(OCRError):
    """Raised when the file format is not supported for OCR."""

    def __init__(self, message: str):
        super().__init__(message, reason="unsupported_format")


class TesseractNotAvailableError(OCRError):
    """Raised when tesseract binary is not installed or not accessible."""

    def __init__(self, message: str = "Tesseract OCR is not installed or not found in PATH."):
        super().__init__(message, reason="tesseract_unavailable")


def _check_tesseract_available() -> bool:
    """Check if tesseract binary is available on the system."""
    try:
        import pytesseract
        pytesseract.get_tesseract_version()
        return True
    except Exception:
        return False


def _load_image_from_path(file_path: str) -> Image.Image:
    """Load an image from a file path, validating the format.

    Args:
        file_path: Path to the image file.

    Returns:
        A PIL Image object.

    Raises:
        UnsupportedFormatError: If the file format is not supported.
        OCRError: If the file cannot be read or is corrupted.
    """
    path = Path(file_path)

    if not path.exists():
        raise OCRError(f"File not found: {file_path}", reason="file_not_found")

    extension = path.suffix.lower()
    if extension and extension not in SUPPORTED_EXTENSIONS:
        raise UnsupportedFormatError(
            f"Unsupported file format '{extension}' for OCR. "
            f"Supported formats: {', '.join(sorted(SUPPORTED_EXTENSIONS))}"
        )

    try:
        image = Image.open(file_path)
        image.verify()
        # Re-open after verify (verify closes the file)
        image = Image.open(file_path)
        return image
    except UnidentifiedImageError:
        raise UnsupportedFormatError(
            f"Cannot identify image format for file: {path.name}. "
            "The file may be corrupted or in an unsupported format."
        )
    except (OSError, IOError) as e:
        raise OCRError(
            f"Failed to open image file '{path.name}': {str(e)}",
            reason="file_read_error",
        )


def _load_image_from_bytes(file_bytes: bytes) -> Image.Image:
    """Load an image from bytes, validating the format.

    Args:
        file_bytes: Raw bytes of the image file.

    Returns:
        A PIL Image object.

    Raises:
        UnsupportedFormatError: If the bytes cannot be decoded as a supported image.
        OCRError: If the data is corrupted.
    """
    if not file_bytes:
        raise OCRError("Empty file data provided.", reason="empty_input")

    try:
        image = Image.open(io.BytesIO(file_bytes))
        image.verify()
        # Re-open after verify
        image = Image.open(io.BytesIO(file_bytes))
        return image
    except UnidentifiedImageError:
        raise UnsupportedFormatError(
            "Cannot identify image format from provided bytes. "
            "The data may be corrupted or in an unsupported format."
        )
    except (OSError, IOError) as e:
        raise OCRError(
            f"Failed to read image from bytes: {str(e)}",
            reason="file_read_error",
        )


def _preserve_paragraph_boundaries(raw_text: str) -> str:
    """Process raw OCR output to preserve reading order and paragraph boundaries.

    Tesseract outputs text with single newlines between lines within a paragraph
    and double newlines between paragraphs. This function normalizes the output
    to maintain clear paragraph separation.

    Args:
        raw_text: Raw text output from tesseract.

    Returns:
        Processed text with preserved paragraph boundaries.
    """
    if not raw_text:
        return ""

    # Split into lines and process
    lines = raw_text.split("\n")
    paragraphs: list[str] = []
    current_paragraph: list[str] = []

    for line in lines:
        stripped = line.strip()
        if stripped == "":
            # Empty line indicates paragraph boundary
            if current_paragraph:
                paragraphs.append(" ".join(current_paragraph))
                current_paragraph = []
        else:
            current_paragraph.append(stripped)

    # Don't forget the last paragraph
    if current_paragraph:
        paragraphs.append(" ".join(current_paragraph))

    return "\n\n".join(paragraphs)


def extract_text_from_path(file_path: str) -> str:
    """Extract text from an image file at the given path.

    Uses pytesseract to perform OCR on the image, preserving reading order
    and paragraph boundaries.

    Args:
        file_path: Path to the image file.

    Returns:
        Extracted text with preserved paragraph structure.

    Raises:
        TesseractNotAvailableError: If tesseract is not installed.
        UnsupportedFormatError: If the file format is not supported.
        OCRError: If text extraction fails for any other reason.
    """
    if not _check_tesseract_available():
        raise TesseractNotAvailableError()

    image = _load_image_from_path(file_path)
    return _perform_ocr(image)


def extract_text_from_bytes(
    file_bytes: bytes,
    file_extension: Optional[str] = None,
) -> str:
    """Extract text from image bytes.

    Uses pytesseract to perform OCR on the image, preserving reading order
    and paragraph boundaries.

    Args:
        file_bytes: Raw bytes of the image file.
        file_extension: Optional file extension hint (e.g., '.png').

    Returns:
        Extracted text with preserved paragraph structure.

    Raises:
        TesseractNotAvailableError: If tesseract is not installed.
        UnsupportedFormatError: If the file format is not supported.
        OCRError: If text extraction fails for any other reason.
    """
    if not _check_tesseract_available():
        raise TesseractNotAvailableError()

    # Validate extension if provided
    if file_extension:
        ext = file_extension.lower() if file_extension.startswith(".") else f".{file_extension.lower()}"
        if ext not in SUPPORTED_EXTENSIONS:
            raise UnsupportedFormatError(
                f"Unsupported file format '{ext}' for OCR. "
                f"Supported formats: {', '.join(sorted(SUPPORTED_EXTENSIONS))}"
            )

    image = _load_image_from_bytes(file_bytes)
    return _perform_ocr(image)


def extract_text(
    source: Union[str, bytes],
    file_extension: Optional[str] = None,
) -> str:
    """Extract text from an image file path or bytes.

    Unified interface that accepts either a file path (str) or raw bytes.

    Args:
        source: Either a file path string or raw image bytes.
        file_extension: Optional file extension hint when source is bytes.

    Returns:
        Extracted text with preserved paragraph structure.

    Raises:
        TesseractNotAvailableError: If tesseract is not installed.
        UnsupportedFormatError: If the file format is not supported.
        OCRError: If text extraction fails for any other reason.
    """
    if isinstance(source, str):
        return extract_text_from_path(source)
    elif isinstance(source, bytes):
        return extract_text_from_bytes(source, file_extension=file_extension)
    else:
        raise OCRError(
            f"Invalid source type: {type(source).__name__}. Expected str (file path) or bytes.",
            reason="invalid_input",
        )


def _perform_ocr(image: Image.Image) -> str:
    """Perform OCR on a PIL Image using pytesseract.

    Args:
        image: A PIL Image object to extract text from.

    Returns:
        Extracted text with preserved paragraph boundaries.

    Raises:
        OCRError: If pytesseract fails during text extraction.
    """
    try:
        import pytesseract

        # Convert to RGB if necessary (tesseract works best with RGB)
        if image.mode not in ("RGB", "L"):
            image = image.convert("RGB")

        # Use pytesseract to extract text, preserving layout
        raw_text = pytesseract.image_to_string(image)

        return _preserve_paragraph_boundaries(raw_text)

    except ImportError:
        raise TesseractNotAvailableError(
            "pytesseract package is not installed."
        )
    except Exception as e:
        error_msg = str(e)
        # Check for common tesseract errors
        if "tesseract is not installed" in error_msg.lower() or "tesseractnotfounderror" in error_msg.lower():
            raise TesseractNotAvailableError()
        raise OCRError(
            f"OCR extraction failed: {error_msg}",
            reason="extraction_error",
        )
