"""Tests for the metadata extraction service."""

import os
import struct
import tempfile
from pathlib import Path
from unittest.mock import patch

import pytest
from PIL import Image

from app.models.schemas import AnalysisMetadata, ConfidenceLevel, MetadataField
from app.services.metadata_service import (
    _convert_gps_to_decimal,
    _extract_geolocation,
    _get_filesystem_creation_date,
    _is_image_file,
    _parse_exif_datetime,
    extract_metadata,
)


class TestParseExifDatetime:
    """Tests for EXIF datetime parsing."""

    def test_valid_exif_datetime(self):
        result = _parse_exif_datetime("2024:01:15 10:30:00")
        assert result == "2024-01-15T10:30:00"

    def test_valid_exif_datetime_with_whitespace(self):
        result = _parse_exif_datetime("  2024:01:15 10:30:00  ")
        assert result == "2024-01-15T10:30:00"

    def test_none_input(self):
        assert _parse_exif_datetime(None) is None

    def test_empty_string(self):
        assert _parse_exif_datetime("") is None

    def test_invalid_format(self):
        assert _parse_exif_datetime("2024-01-15 10:30:00") is None

    def test_non_string_input(self):
        assert _parse_exif_datetime(12345) is None


class TestConvertGpsToDecimal:
    """Tests for GPS coordinate conversion."""

    def test_north_latitude(self):
        # 40 degrees, 26 minutes, 46 seconds N = ~40.446
        result = _convert_gps_to_decimal((40.0, 26.0, 46.0), "N")
        assert result is not None
        assert abs(result - 40.446111) < 0.001

    def test_south_latitude(self):
        result = _convert_gps_to_decimal((33.0, 51.0, 54.0), "S")
        assert result is not None
        assert result < 0

    def test_east_longitude(self):
        result = _convert_gps_to_decimal((79.0, 58.0, 56.0), "E")
        assert result is not None
        assert result > 0

    def test_west_longitude(self):
        result = _convert_gps_to_decimal((74.0, 0.0, 21.0), "W")
        assert result is not None
        assert result < 0

    def test_invalid_coords(self):
        assert _convert_gps_to_decimal(None, "N") is None

    def test_empty_tuple(self):
        assert _convert_gps_to_decimal((), "N") is None


class TestExtractGeolocation:
    """Tests for geolocation extraction from GPS EXIF data."""

    def test_valid_gps_data(self):
        gps_info = {
            1: "N",  # GPSLatitudeRef
            2: (40.0, 26.0, 46.0),  # GPSLatitude
            3: "W",  # GPSLongitudeRef
            4: (74.0, 0.0, 21.0),  # GPSLongitude
        }
        result = _extract_geolocation(gps_info)
        assert result is not None
        assert "lat" in result
        assert "lon" in result
        assert result["lat"] > 0  # North
        assert result["lon"] < 0  # West

    def test_missing_latitude(self):
        gps_info = {
            3: "W",
            4: (74.0, 0.0, 21.0),
        }
        result = _extract_geolocation(gps_info)
        assert result is None

    def test_empty_gps_info(self):
        result = _extract_geolocation({})
        assert result is None


class TestExtractMetadata:
    """Tests for the main extract_metadata function."""

    def test_file_not_found(self):
        with pytest.raises(FileNotFoundError):
            extract_metadata("/nonexistent/path/file.jpg")

    def test_path_is_directory(self, tmp_path):
        with pytest.raises(ValueError, match="not a file"):
            extract_metadata(str(tmp_path))

    def test_jpeg_without_exif(self, tmp_path):
        """Test extracting metadata from a JPEG with no EXIF data."""
        img_path = tmp_path / "no_exif.jpg"
        img = Image.new("RGB", (100, 100), color="red")
        img.save(str(img_path), "JPEG")

        result = extract_metadata(str(img_path))

        assert isinstance(result, AnalysisMetadata)
        # No EXIF, so creation date should be inferred from filesystem
        assert result.creationDate.confidence in (
            ConfidenceLevel.inferred,
            ConfidenceLevel.absent,
        )
        assert result.deviceInfo.confidence == ConfidenceLevel.absent
        assert result.geolocation.confidence == ConfidenceLevel.absent

    def test_png_image(self, tmp_path):
        """Test extracting metadata from a PNG file."""
        img_path = tmp_path / "test.png"
        img = Image.new("RGBA", (50, 50), color="blue")
        img.save(str(img_path), "PNG")

        result = extract_metadata(str(img_path))

        assert isinstance(result, AnalysisMetadata)
        # PNG doesn't have EXIF, so filesystem fallback
        assert result.creationDate.confidence in (
            ConfidenceLevel.inferred,
            ConfidenceLevel.absent,
        )

    def test_non_image_file(self, tmp_path):
        """Test extracting metadata from a plain text file."""
        txt_path = tmp_path / "document.txt"
        txt_path.write_text("Hello, this is a test document.")

        result = extract_metadata(str(txt_path))

        assert isinstance(result, AnalysisMetadata)
        # Text files use filesystem metadata
        assert result.creationDate.confidence in (
            ConfidenceLevel.inferred,
            ConfidenceLevel.absent,
        )
        assert result.modificationHistory.confidence in (
            ConfidenceLevel.inferred,
            ConfidenceLevel.absent,
        )
        assert result.deviceInfo.confidence == ConfidenceLevel.absent
        assert result.geolocation.confidence == ConfidenceLevel.absent

    def test_jpeg_with_exif_data(self, tmp_path):
        """Test extracting metadata from a JPEG with EXIF data."""
        import piexif

        img_path = tmp_path / "with_exif.jpg"
        img = Image.new("RGB", (100, 100), color="green")

        # Create EXIF data
        exif_dict = {
            "0th": {
                piexif.ImageIFD.Make: b"Canon",
                piexif.ImageIFD.Model: b"EOS R5",
                piexif.ImageIFD.Software: b"Adobe Photoshop",
                piexif.ImageIFD.DateTime: b"2024:03:15 14:30:00",
            },
            "Exif": {
                piexif.ExifIFD.DateTimeOriginal: b"2024:03:15 14:00:00",
                piexif.ExifIFD.DateTimeDigitized: b"2024:03:15 14:00:00",
            },
            "GPS": {
                piexif.GPSIFD.GPSLatitudeRef: "N",
                piexif.GPSIFD.GPSLatitude: ((40, 1), (26, 1), (46, 1)),
                piexif.GPSIFD.GPSLongitudeRef: "W",
                piexif.GPSIFD.GPSLongitude: ((74, 1), (0, 1), (21, 1)),
            },
        }
        exif_bytes = piexif.dump(exif_dict)
        img.save(str(img_path), "JPEG", exif=exif_bytes)

        result = extract_metadata(str(img_path))

        assert isinstance(result, AnalysisMetadata)
        assert result.creationDate.confidence == ConfidenceLevel.present
        assert "2024-03-15" in result.creationDate.value
        assert result.deviceInfo.confidence == ConfidenceLevel.present
        assert "Canon" in result.deviceInfo.value or "EOS R5" in result.deviceInfo.value
        assert result.geolocation.confidence == ConfidenceLevel.present
        assert result.geolocation.value is not None
        assert "lat" in result.geolocation.value
        assert "lon" in result.geolocation.value

    def test_binary_file(self, tmp_path):
        """Test extracting metadata from a binary file that isn't an image."""
        bin_path = tmp_path / "data.bin"
        bin_path.write_bytes(b"\x00\x01\x02\x03" * 100)

        result = extract_metadata(str(bin_path))

        assert isinstance(result, AnalysisMetadata)
        assert result.deviceInfo.confidence == ConfidenceLevel.absent
        assert result.geolocation.confidence == ConfidenceLevel.absent

    def test_empty_file(self, tmp_path):
        """Test extracting metadata from an empty file."""
        empty_path = tmp_path / "empty.txt"
        empty_path.write_text("")

        result = extract_metadata(str(empty_path))

        assert isinstance(result, AnalysisMetadata)
        assert result.deviceInfo.confidence == ConfidenceLevel.absent
        assert result.geolocation.confidence == ConfidenceLevel.absent

    def test_result_types(self, tmp_path):
        """Verify all returned fields are proper MetadataField instances."""
        txt_path = tmp_path / "test.txt"
        txt_path.write_text("content")

        result = extract_metadata(str(txt_path))

        assert isinstance(result.creationDate, MetadataField)
        assert isinstance(result.modificationHistory, MetadataField)
        assert isinstance(result.deviceInfo, MetadataField)
        assert isinstance(result.geolocation, MetadataField)

    def test_confidence_values_are_valid(self, tmp_path):
        """Verify all confidence values are valid enum members."""
        txt_path = tmp_path / "test.txt"
        txt_path.write_text("content")

        result = extract_metadata(str(txt_path))

        valid_confidences = {
            ConfidenceLevel.present,
            ConfidenceLevel.inferred,
            ConfidenceLevel.absent,
        }
        assert result.creationDate.confidence in valid_confidences
        assert result.modificationHistory.confidence in valid_confidences
        assert result.deviceInfo.confidence in valid_confidences
        assert result.geolocation.confidence in valid_confidences


class TestIsImageFile:
    """Tests for image file detection."""

    def test_valid_jpeg(self, tmp_path):
        img_path = tmp_path / "test.jpg"
        img = Image.new("RGB", (10, 10))
        img.save(str(img_path), "JPEG")
        assert _is_image_file(str(img_path)) is True

    def test_valid_png(self, tmp_path):
        img_path = tmp_path / "test.png"
        img = Image.new("RGBA", (10, 10))
        img.save(str(img_path), "PNG")
        assert _is_image_file(str(img_path)) is True

    def test_text_file(self, tmp_path):
        txt_path = tmp_path / "test.txt"
        txt_path.write_text("not an image")
        assert _is_image_file(str(txt_path)) is False

    def test_nonexistent_file(self):
        assert _is_image_file("/nonexistent/file.jpg") is False


class TestGetFilesystemCreationDate:
    """Tests for filesystem creation date extraction."""

    def test_existing_file(self, tmp_path):
        file_path = tmp_path / "test.txt"
        file_path.write_text("content")

        result = _get_filesystem_creation_date(str(file_path))

        assert result.confidence == ConfidenceLevel.inferred
        assert result.value is not None
        # Should be a valid ISO format datetime string
        assert "T" in result.value

    def test_nonexistent_file(self):
        result = _get_filesystem_creation_date("/nonexistent/file.txt")
        assert result.confidence == ConfidenceLevel.absent
        assert result.value is None
