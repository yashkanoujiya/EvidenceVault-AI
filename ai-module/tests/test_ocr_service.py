"""Unit tests for the OCR service.

Tests use mocked pytesseract since the tesseract binary may not be installed
in the test environment.
"""

import io
from unittest.mock import MagicMock, patch

import pytest
from PIL import Image

from app.services.ocr_service import (
    OCRError,
    TesseractNotAvailableError,
    UnsupportedFormatError,
    _preserve_paragraph_boundaries,
    extract_text,
    extract_text_from_bytes,
    extract_text_from_path,
)


# --- Helper functions ---


def _create_test_image_bytes(width: int = 100, height: int = 50, mode: str = "RGB") -> bytes:
    """Create a simple test image as bytes."""
    image = Image.new(mode, (width, height), color="white")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _create_test_image_file(tmp_path, filename: str = "test.png", width: int = 100, height: int = 50) -> str:
    """Create a simple test image file and return its path."""
    image = Image.new("RGB", (width, height), color="white")
    file_path = tmp_path / filename
    image.save(str(file_path))
    return str(file_path)


# --- Tests for _preserve_paragraph_boundaries ---


class TestPreserveParagraphBoundaries:
    """Tests for the paragraph boundary preservation logic."""

    def test_empty_string(self):
        assert _preserve_paragraph_boundaries("") == ""

    def test_single_line(self):
        assert _preserve_paragraph_boundaries("Hello world") == "Hello world"

    def test_single_paragraph_multiple_lines(self):
        text = "Line one\nLine two\nLine three"
        result = _preserve_paragraph_boundaries(text)
        assert result == "Line one Line two Line three"

    def test_two_paragraphs(self):
        text = "First paragraph line one\nFirst paragraph line two\n\nSecond paragraph"
        result = _preserve_paragraph_boundaries(text)
        assert result == "First paragraph line one First paragraph line two\n\nSecond paragraph"

    def test_multiple_empty_lines_between_paragraphs(self):
        text = "Paragraph one\n\n\n\nParagraph two"
        result = _preserve_paragraph_boundaries(text)
        assert result == "Paragraph one\n\nParagraph two"

    def test_leading_trailing_whitespace(self):
        text = "  Hello  \n  World  "
        result = _preserve_paragraph_boundaries(text)
        assert result == "Hello World"

    def test_only_whitespace(self):
        text = "   \n   \n   "
        result = _preserve_paragraph_boundaries(text)
        assert result == ""

    def test_preserves_reading_order(self):
        text = "First\nSecond\nThird\n\nNew paragraph\nContinued"
        result = _preserve_paragraph_boundaries(text)
        assert result == "First Second Third\n\nNew paragraph Continued"


# --- Tests for extract_text_from_path ---


class TestExtractTextFromPath:
    """Tests for file path-based text extraction."""

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    @patch("app.services.ocr_service._perform_ocr")
    def test_successful_extraction(self, mock_ocr, mock_check, tmp_path):
        mock_ocr.return_value = "Extracted text content"
        file_path = _create_test_image_file(tmp_path)

        result = extract_text_from_path(file_path)

        assert result == "Extracted text content"
        mock_ocr.assert_called_once()

    @patch("app.services.ocr_service._check_tesseract_available", return_value=False)
    def test_tesseract_not_available(self, mock_check, tmp_path):
        file_path = _create_test_image_file(tmp_path)

        with pytest.raises(TesseractNotAvailableError) as exc_info:
            extract_text_from_path(file_path)

        assert "not installed" in exc_info.value.message.lower() or "not found" in exc_info.value.message.lower()
        assert exc_info.value.reason == "tesseract_unavailable"

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    def test_file_not_found(self, mock_check):
        with pytest.raises(OCRError) as exc_info:
            extract_text_from_path("/nonexistent/path/image.png")

        assert exc_info.value.reason == "file_not_found"

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    def test_unsupported_extension(self, mock_check, tmp_path):
        # Create a file with unsupported extension
        file_path = tmp_path / "document.xyz"
        file_path.write_text("not an image")

        with pytest.raises(UnsupportedFormatError) as exc_info:
            extract_text_from_path(str(file_path))

        assert "unsupported" in exc_info.value.message.lower()
        assert exc_info.value.reason == "unsupported_format"

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    def test_corrupted_file(self, mock_check, tmp_path):
        # Create a file with valid extension but invalid content
        file_path = tmp_path / "corrupted.png"
        file_path.write_bytes(b"not a real image file content")

        with pytest.raises((UnsupportedFormatError, OCRError)):
            extract_text_from_path(str(file_path))

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    @patch("app.services.ocr_service._perform_ocr")
    def test_supported_formats(self, mock_ocr, mock_check, tmp_path):
        mock_ocr.return_value = "text"

        for ext in [".png", ".jpg", ".jpeg", ".tiff", ".bmp", ".gif"]:
            image = Image.new("RGB", (10, 10), color="white")
            file_path = tmp_path / f"test{ext}"
            fmt = {
                ".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG",
                ".tiff": "TIFF", ".bmp": "BMP", ".gif": "GIF",
            }[ext]
            image.save(str(file_path), format=fmt)

            result = extract_text_from_path(str(file_path))
            assert result == "text"


# --- Tests for extract_text_from_bytes ---


class TestExtractTextFromBytes:
    """Tests for bytes-based text extraction."""

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    @patch("app.services.ocr_service._perform_ocr")
    def test_successful_extraction(self, mock_ocr, mock_check):
        mock_ocr.return_value = "Extracted from bytes"
        image_bytes = _create_test_image_bytes()

        result = extract_text_from_bytes(image_bytes)

        assert result == "Extracted from bytes"
        mock_ocr.assert_called_once()

    @patch("app.services.ocr_service._check_tesseract_available", return_value=False)
    def test_tesseract_not_available(self, mock_check):
        image_bytes = _create_test_image_bytes()

        with pytest.raises(TesseractNotAvailableError):
            extract_text_from_bytes(image_bytes)

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    def test_empty_bytes(self, mock_check):
        with pytest.raises(OCRError) as exc_info:
            extract_text_from_bytes(b"")

        assert exc_info.value.reason == "empty_input"

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    def test_invalid_bytes(self, mock_check):
        with pytest.raises(UnsupportedFormatError):
            extract_text_from_bytes(b"this is not an image")

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    def test_unsupported_extension_hint(self, mock_check):
        image_bytes = _create_test_image_bytes()

        with pytest.raises(UnsupportedFormatError) as exc_info:
            extract_text_from_bytes(image_bytes, file_extension=".pdf")

        assert "unsupported" in exc_info.value.message.lower()

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    @patch("app.services.ocr_service._perform_ocr")
    def test_valid_extension_hint(self, mock_ocr, mock_check):
        mock_ocr.return_value = "text"
        image_bytes = _create_test_image_bytes()

        result = extract_text_from_bytes(image_bytes, file_extension=".png")
        assert result == "text"

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    @patch("app.services.ocr_service._perform_ocr")
    def test_extension_without_dot(self, mock_ocr, mock_check):
        mock_ocr.return_value = "text"
        image_bytes = _create_test_image_bytes()

        result = extract_text_from_bytes(image_bytes, file_extension="png")
        assert result == "text"


# --- Tests for extract_text (unified interface) ---


class TestExtractText:
    """Tests for the unified extract_text interface."""

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    @patch("app.services.ocr_service._perform_ocr")
    def test_with_file_path(self, mock_ocr, mock_check, tmp_path):
        mock_ocr.return_value = "from path"
        file_path = _create_test_image_file(tmp_path)

        result = extract_text(file_path)
        assert result == "from path"

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    @patch("app.services.ocr_service._perform_ocr")
    def test_with_bytes(self, mock_ocr, mock_check):
        mock_ocr.return_value = "from bytes"
        image_bytes = _create_test_image_bytes()

        result = extract_text(image_bytes)
        assert result == "from bytes"

    @patch("app.services.ocr_service._check_tesseract_available", return_value=True)
    def test_with_invalid_type(self, mock_check):
        with pytest.raises(OCRError) as exc_info:
            extract_text(12345)  # type: ignore

        assert exc_info.value.reason == "invalid_input"


# --- Tests for _perform_ocr ---


class TestPerformOCR:
    """Tests for the internal OCR execution."""

    @patch("pytesseract.image_to_string")
    def test_converts_rgba_to_rgb(self, mock_tesseract):
        mock_tesseract.return_value = "text"
        from app.services.ocr_service import _perform_ocr

        image = Image.new("RGBA", (100, 50), color=(255, 255, 255, 128))
        result = _perform_ocr(image)

        assert result == "text"
        # Verify the image passed to tesseract is RGB
        call_args = mock_tesseract.call_args[0][0]
        assert call_args.mode == "RGB"

    @patch("pytesseract.image_to_string")
    def test_grayscale_image_passes_through(self, mock_tesseract):
        mock_tesseract.return_value = "grayscale text"
        from app.services.ocr_service import _perform_ocr

        image = Image.new("L", (100, 50), color=128)
        result = _perform_ocr(image)

        assert result == "grayscale text"

    @patch("pytesseract.image_to_string")
    def test_paragraph_preservation(self, mock_tesseract):
        mock_tesseract.return_value = "First line\nSecond line\n\nNew paragraph\n"
        from app.services.ocr_service import _perform_ocr

        image = Image.new("RGB", (100, 50))
        result = _perform_ocr(image)

        assert result == "First line Second line\n\nNew paragraph"

    @patch("pytesseract.image_to_string")
    def test_handles_tesseract_exception(self, mock_tesseract):
        mock_tesseract.side_effect = Exception("Tesseract processing error")
        from app.services.ocr_service import _perform_ocr

        image = Image.new("RGB", (100, 50))

        with pytest.raises(OCRError) as exc_info:
            _perform_ocr(image)

        assert exc_info.value.reason == "extraction_error"
        assert "Tesseract processing error" in exc_info.value.message

    @patch("pytesseract.image_to_string")
    def test_handles_tesseract_not_found_error(self, mock_tesseract):
        mock_tesseract.side_effect = Exception("tesseract is not installed or it's not in your PATH")
        from app.services.ocr_service import _perform_ocr

        image = Image.new("RGB", (100, 50))

        with pytest.raises(TesseractNotAvailableError):
            _perform_ocr(image)


# --- Tests for error classes ---


class TestErrorClasses:
    """Tests for custom error classes."""

    def test_ocr_error(self):
        error = OCRError("Something went wrong", reason="test_reason")
        assert str(error) == "Something went wrong"
        assert error.message == "Something went wrong"
        assert error.reason == "test_reason"

    def test_unsupported_format_error(self):
        error = UnsupportedFormatError("Bad format")
        assert error.reason == "unsupported_format"
        assert isinstance(error, OCRError)

    def test_tesseract_not_available_error(self):
        error = TesseractNotAvailableError()
        assert error.reason == "tesseract_unavailable"
        assert "not installed" in error.message.lower() or "not found" in error.message.lower()
        assert isinstance(error, OCRError)
