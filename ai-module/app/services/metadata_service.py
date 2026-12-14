"""Metadata extraction service for the EvidenceVault AI Module.

Extracts EXIF data, file creation date, modification history, device info,
and geolocation from evidence files. Returns each field with a confidence
indicator (present, inferred, absent).

Uses Pillow for image metadata extraction and standard file system APIs
for other file types.
"""

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from PIL import Image
from PIL.ExifTags import GPSTAGS, TAGS

from app.models.schemas import AnalysisMetadata, ConfidenceLevel, MetadataField

# EXIF tag IDs for common metadata fields
_EXIF_DATETIME_ORIGINAL = 36867  # DateTimeOriginal
_EXIF_DATETIME_DIGITIZED = 36868  # DateTimeDigitized
_EXIF_DATETIME = 306  # DateTime (modification)
_EXIF_MAKE = 271  # Camera make
_EXIF_MODEL = 272  # Camera model
_EXIF_SOFTWARE = 305  # Software used
_EXIF_GPS_INFO = 34853  # GPSInfo


def _parse_exif_datetime(value: Any) -> Optional[str]:
    """Parse an EXIF datetime string into ISO format.

    EXIF dates are typically in 'YYYY:MM:DD HH:MM:SS' format.
    Returns ISO 8601 string or None if parsing fails.
    """
    if not value or not isinstance(value, str):
        return None
    try:
        dt = datetime.strptime(value.strip(), "%Y:%m:%d %H:%M:%S")
        return dt.isoformat()
    except (ValueError, TypeError):
        return None


def _convert_gps_to_decimal(gps_coords: tuple, gps_ref: str) -> Optional[float]:
    """Convert GPS coordinates from degrees/minutes/seconds to decimal.

    Args:
        gps_coords: Tuple of (degrees, minutes, seconds) as IFDRational values.
        gps_ref: Reference direction ('N', 'S', 'E', 'W').

    Returns:
        Decimal degrees as float, or None if conversion fails.
    """
    try:
        degrees = float(gps_coords[0])
        minutes = float(gps_coords[1])
        seconds = float(gps_coords[2])
        decimal = degrees + (minutes / 60.0) + (seconds / 3600.0)
        if gps_ref in ("S", "W"):
            decimal = -decimal
        return decimal
    except (TypeError, ValueError, IndexError, ZeroDivisionError):
        return None


def _extract_geolocation(gps_info: dict) -> Optional[dict]:
    """Extract latitude and longitude from GPS EXIF data.

    Args:
        gps_info: Dictionary of GPS EXIF tags.

    Returns:
        Dict with 'lat' and 'lon' keys, or None if not available.
    """
    # Decode GPS tag names
    decoded_gps = {}
    for key, val in gps_info.items():
        tag_name = GPSTAGS.get(key, key)
        decoded_gps[tag_name] = val

    lat_data = decoded_gps.get("GPSLatitude")
    lat_ref = decoded_gps.get("GPSLatitudeRef")
    lon_data = decoded_gps.get("GPSLongitude")
    lon_ref = decoded_gps.get("GPSLongitudeRef")

    if lat_data and lat_ref and lon_data and lon_ref:
        lat = _convert_gps_to_decimal(lat_data, lat_ref)
        lon = _convert_gps_to_decimal(lon_data, lon_ref)
        if lat is not None and lon is not None:
            return {"lat": lat, "lon": lon}

    return None


def _extract_image_metadata(file_path: str) -> AnalysisMetadata:
    """Extract metadata from an image file using Pillow.

    Reads EXIF data to extract creation date, device info, modification
    history, and geolocation.

    Args:
        file_path: Path to the image file.

    Returns:
        AnalysisMetadata with extracted fields and confidence indicators.
    """
    creation_date = MetadataField(value=None, confidence=ConfidenceLevel.absent)
    modification_history = MetadataField(value=[], confidence=ConfidenceLevel.absent)
    device_info = MetadataField(value=None, confidence=ConfidenceLevel.absent)
    geolocation = MetadataField(value=None, confidence=ConfidenceLevel.absent)

    try:
        with Image.open(file_path) as img:
            exif_data = img._getexif()

            if exif_data is None:
                # No EXIF data - try file system dates as fallback
                return _fallback_to_filesystem_metadata(
                    file_path, creation_date, device_info, geolocation
                )

            # Extract creation date
            date_original = exif_data.get(_EXIF_DATETIME_ORIGINAL)
            date_digitized = exif_data.get(_EXIF_DATETIME_DIGITIZED)
            date_modified = exif_data.get(_EXIF_DATETIME)

            if date_original:
                parsed = _parse_exif_datetime(date_original)
                if parsed:
                    creation_date = MetadataField(
                        value=parsed, confidence=ConfidenceLevel.present
                    )
            elif date_digitized:
                parsed = _parse_exif_datetime(date_digitized)
                if parsed:
                    creation_date = MetadataField(
                        value=parsed, confidence=ConfidenceLevel.inferred
                    )

            # Extract modification history
            mod_dates = []
            if date_modified:
                parsed = _parse_exif_datetime(date_modified)
                if parsed:
                    mod_dates.append(parsed)
            if date_digitized and date_digitized != date_modified:
                parsed = _parse_exif_datetime(date_digitized)
                if parsed and parsed not in mod_dates:
                    mod_dates.append(parsed)

            if mod_dates:
                modification_history = MetadataField(
                    value=mod_dates, confidence=ConfidenceLevel.present
                )

            # Extract device info
            make = exif_data.get(_EXIF_MAKE)
            model = exif_data.get(_EXIF_MODEL)
            software = exif_data.get(_EXIF_SOFTWARE)

            device_parts = []
            if make:
                device_parts.append(str(make).strip())
            if model:
                model_str = str(model).strip()
                # Avoid duplicating make in model string
                if make and model_str.startswith(str(make).strip()):
                    device_parts = [model_str]
                else:
                    device_parts.append(model_str)
            if software:
                device_parts.append(f"(Software: {str(software).strip()})")

            if device_parts:
                device_info = MetadataField(
                    value=" ".join(device_parts), confidence=ConfidenceLevel.present
                )

            # Extract geolocation
            gps_info = exif_data.get(_EXIF_GPS_INFO)
            if gps_info and isinstance(gps_info, dict):
                geo = _extract_geolocation(gps_info)
                if geo:
                    geolocation = MetadataField(
                        value=geo, confidence=ConfidenceLevel.present
                    )

    except Exception:
        # If image parsing fails, fall back to filesystem metadata
        return _fallback_to_filesystem_metadata(
            file_path, creation_date, device_info, geolocation
        )

    # If no creation date from EXIF, try filesystem as inferred
    if creation_date.confidence == ConfidenceLevel.absent:
        creation_date = _get_filesystem_creation_date(file_path)

    return AnalysisMetadata(
        creationDate=creation_date,
        modificationHistory=modification_history,
        deviceInfo=device_info,
        geolocation=geolocation,
    )


def _get_filesystem_creation_date(file_path: str) -> MetadataField:
    """Get file creation date from the filesystem.

    Returns a MetadataField with 'inferred' confidence since filesystem
    dates may not reflect the actual content creation time.
    """
    try:
        stat = os.stat(file_path)
        # Use birth time if available (Windows/macOS), otherwise use ctime
        if hasattr(stat, "st_birthtime"):
            ts = stat.st_birthtime
        else:
            ts = stat.st_ctime
        dt = datetime.fromtimestamp(ts, tz=timezone.utc)
        return MetadataField(value=dt.isoformat(), confidence=ConfidenceLevel.inferred)
    except OSError:
        return MetadataField(value=None, confidence=ConfidenceLevel.absent)


def _get_filesystem_modification_date(file_path: str) -> MetadataField:
    """Get file modification date from the filesystem."""
    try:
        stat = os.stat(file_path)
        dt = datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc)
        return MetadataField(value=[dt.isoformat()], confidence=ConfidenceLevel.inferred)
    except OSError:
        return MetadataField(value=[], confidence=ConfidenceLevel.absent)


def _fallback_to_filesystem_metadata(
    file_path: str,
    creation_date: MetadataField,
    device_info: MetadataField,
    geolocation: MetadataField,
) -> AnalysisMetadata:
    """Create metadata using filesystem information as fallback.

    Used when EXIF data is unavailable or image parsing fails.
    """
    if creation_date.confidence == ConfidenceLevel.absent:
        creation_date = _get_filesystem_creation_date(file_path)

    modification_history = _get_filesystem_modification_date(file_path)

    return AnalysisMetadata(
        creationDate=creation_date,
        modificationHistory=modification_history,
        deviceInfo=device_info,
        geolocation=geolocation,
    )


def _extract_generic_metadata(file_path: str) -> AnalysisMetadata:
    """Extract metadata from non-image files using filesystem APIs.

    For non-image files, we can only extract filesystem-level metadata
    (creation date, modification date). Device info and geolocation
    are marked as absent.

    Args:
        file_path: Path to the file.

    Returns:
        AnalysisMetadata with filesystem-derived fields.
    """
    creation_date = _get_filesystem_creation_date(file_path)
    modification_history = _get_filesystem_modification_date(file_path)

    return AnalysisMetadata(
        creationDate=creation_date,
        modificationHistory=modification_history,
        deviceInfo=MetadataField(value=None, confidence=ConfidenceLevel.absent),
        geolocation=MetadataField(value=None, confidence=ConfidenceLevel.absent),
    )


def _is_image_file(file_path: str) -> bool:
    """Check if a file is an image that Pillow can handle.

    Attempts to open the file with Pillow to verify it's a valid image.
    """
    try:
        with Image.open(file_path) as img:
            img.verify()
        return True
    except Exception:
        return False


def extract_metadata(file_path: str) -> AnalysisMetadata:
    """Extract metadata from an evidence file.

    Determines the file type and uses the appropriate extraction method:
    - Images: Pillow EXIF extraction with full metadata support
    - Other files: Filesystem-based metadata extraction

    Each metadata field is returned with a confidence indicator:
    - present: Data was directly found in the file
    - inferred: Data was derived from indirect sources (e.g., filesystem)
    - absent: Data could not be determined

    Args:
        file_path: Path to the evidence file to analyze.

    Returns:
        AnalysisMetadata containing extracted fields with confidence levels.

    Raises:
        FileNotFoundError: If the file does not exist.
        PermissionError: If the file cannot be read.
    """
    path = Path(file_path)

    if not path.exists():
        raise FileNotFoundError(f"File not found: {file_path}")

    if not path.is_file():
        raise ValueError(f"Path is not a file: {file_path}")

    if not os.access(file_path, os.R_OK):
        raise PermissionError(f"Cannot read file: {file_path}")

    # Try image extraction first for supported formats
    if _is_image_file(file_path):
        return _extract_image_metadata(file_path)

    # Fall back to generic filesystem metadata
    return _extract_generic_metadata(file_path)
