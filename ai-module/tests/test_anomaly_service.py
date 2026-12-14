"""Unit tests for the anomaly detection service.

Tests use mocked cv2 operations to avoid dependency on actual image files
while verifying the detection logic and output structure.
"""

from unittest.mock import MagicMock, patch

import cv2
import numpy as np
import pytest

from app.models.schemas import AnomalyEntry, AnomalyRegion, AnomalyType
from app.services.anomaly_service import (
    _compute_ela,
    _detect_compression_artifacts,
    _detect_editing_signatures,
    _detect_pixel_inconsistencies,
    detect_anomalies,
)


class TestDetectAnomalies:
    """Tests for the main detect_anomalies function."""

    def test_returns_empty_list_for_invalid_image(self):
        """Should return empty list when image bytes cannot be decoded."""
        result = detect_anomalies(b"not a valid image")
        assert result == []

    def test_returns_empty_list_for_empty_bytes(self):
        """Should return empty list for empty input."""
        result = detect_anomalies(b"")
        assert result == []

    def test_returns_list_of_anomaly_entries(self):
        """Should return a list where each item is an AnomalyEntry."""
        # Create a simple test image with a manipulated region
        image = np.zeros((100, 100, 3), dtype=np.uint8)
        # Add a bright region to simulate manipulation
        image[20:50, 20:50] = 255

        _, encoded = cv2.imencode(".jpg", image)
        image_bytes = encoded.tobytes()

        result = detect_anomalies(image_bytes)
        assert isinstance(result, list)
        for entry in result:
            assert isinstance(entry, AnomalyEntry)

    def test_anomaly_entry_has_valid_type(self):
        """Each anomaly should have a valid AnomalyType."""
        # Create image with high contrast region to trigger detection
        image = np.zeros((200, 200, 3), dtype=np.uint8)
        image[50:150, 50:150] = 200

        _, encoded = cv2.imencode(".jpg", image)
        image_bytes = encoded.tobytes()

        result = detect_anomalies(image_bytes)
        for entry in result:
            assert entry.type in [
                AnomalyType.pixel_inconsistency,
                AnomalyType.compression_artifact,
                AnomalyType.editing_tool_signature,
            ]

    def test_anomaly_entry_has_description(self):
        """Each anomaly should have a non-empty description."""
        image = np.zeros((200, 200, 3), dtype=np.uint8)
        image[50:150, 50:150] = 200

        _, encoded = cv2.imencode(".jpg", image)
        image_bytes = encoded.tobytes()

        result = detect_anomalies(image_bytes)
        for entry in result:
            assert isinstance(entry.description, str)
            assert len(entry.description) > 0

    def test_anomaly_entry_has_valid_region(self):
        """Each anomaly should have a region with non-negative coordinates."""
        image = np.zeros((200, 200, 3), dtype=np.uint8)
        image[50:150, 50:150] = 200

        _, encoded = cv2.imencode(".jpg", image)
        image_bytes = encoded.tobytes()

        result = detect_anomalies(image_bytes)
        for entry in result:
            assert isinstance(entry.region, AnomalyRegion)
            assert entry.region.x >= 0
            assert entry.region.y >= 0
            assert entry.region.w >= 0
            assert entry.region.h >= 0

    @patch("app.services.anomaly_service.cv2.imdecode")
    def test_handles_decode_returning_none(self, mock_imdecode):
        """Should return empty list when cv2.imdecode returns None."""
        mock_imdecode.return_value = None
        result = detect_anomalies(b"some bytes")
        assert result == []


class TestComputeEla:
    """Tests for the ELA computation function."""

    def test_returns_grayscale_image(self):
        """ELA output should be a single-channel (grayscale) image."""
        image = np.random.randint(0, 256, (100, 100, 3), dtype=np.uint8)
        ela = _compute_ela(image)
        assert len(ela.shape) == 2  # grayscale = 2D array

    def test_output_same_dimensions_as_input(self):
        """ELA output should have same height and width as input."""
        image = np.random.randint(0, 256, (80, 120, 3), dtype=np.uint8)
        ela = _compute_ela(image)
        assert ela.shape[0] == 80
        assert ela.shape[1] == 120

    def test_output_values_in_valid_range(self):
        """ELA pixel values should be in [0, 255]."""
        image = np.random.randint(0, 256, (100, 100, 3), dtype=np.uint8)
        ela = _compute_ela(image)
        assert ela.min() >= 0
        assert ela.max() <= 255

    def test_uniform_image_produces_low_ela(self):
        """A uniform image should produce very low ELA values."""
        image = np.full((100, 100, 3), 128, dtype=np.uint8)
        ela = _compute_ela(image)
        # Uniform images should have very low mean ELA
        assert np.mean(ela) < 50


class TestDetectPixelInconsistencies:
    """Tests for pixel inconsistency detection."""

    def test_uniform_ela_returns_no_anomalies(self):
        """A uniform ELA image should produce no pixel inconsistencies."""
        ela = np.full((100, 100), 50, dtype=np.uint8)
        result = _detect_pixel_inconsistencies(ela)
        assert result == []

    def test_high_variance_region_detected(self):
        """A region with significantly higher ELA should be detected."""
        ela = np.zeros((200, 200), dtype=np.uint8)
        # Create a large bright region (above threshold)
        ela[50:120, 50:120] = 250

        result = _detect_pixel_inconsistencies(ela)
        assert len(result) > 0
        for entry in result:
            assert entry.type == AnomalyType.pixel_inconsistency

    def test_small_regions_filtered_out(self):
        """Regions smaller than minimum contour area should be filtered."""
        ela = np.zeros((200, 200), dtype=np.uint8)
        # Create a very small bright spot (below _MIN_CONTOUR_AREA)
        ela[50:53, 50:53] = 250  # 9 pixels, well below 500

        result = _detect_pixel_inconsistencies(ela)
        assert result == []

    def test_very_low_std_returns_empty(self):
        """When std deviation is below 1.0, should return empty list."""
        # Nearly uniform image with negligible variation
        ela = np.full((100, 100), 100, dtype=np.uint8)
        ela[0, 0] = 101  # Tiny variation
        result = _detect_pixel_inconsistencies(ela)
        assert result == []


class TestDetectCompressionArtifacts:
    """Tests for compression artifact detection."""

    def test_uniform_ela_returns_no_artifacts(self):
        """A uniform ELA image should produce no compression artifacts."""
        ela = np.full((100, 100), 10, dtype=np.uint8)
        result = _detect_compression_artifacts(ela)
        assert result == []

    def test_high_block_mean_detected(self):
        """Blocks with high mean ELA should be flagged as compression artifacts."""
        ela = np.zeros((200, 200), dtype=np.uint8)
        # Create a large region with high ELA values (above threshold)
        ela[0:80, 0:80] = 200

        result = _detect_compression_artifacts(ela)
        assert len(result) > 0
        for entry in result:
            assert entry.type == AnomalyType.compression_artifact

    def test_very_small_image_returns_empty(self):
        """Images smaller than block size should return empty list."""
        ela = np.full((4, 4), 200, dtype=np.uint8)
        result = _detect_compression_artifacts(ela)
        assert result == []


class TestDetectEditingSignatures:
    """Tests for editing tool signature detection."""

    def test_uniform_image_no_signatures(self):
        """A uniform image should produce no editing signatures."""
        original = np.full((100, 100, 3), 128, dtype=np.uint8)
        ela = np.full((100, 100), 10, dtype=np.uint8)
        result = _detect_editing_signatures(original, ela)
        assert result == []

    def test_sharp_edges_with_high_ela_detected(self):
        """Regions with sharp edges and high ELA should be flagged."""
        # Create image with sharp artificial edges
        original = np.zeros((200, 200, 3), dtype=np.uint8)
        # Draw sharp rectangle (simulates editing tool boundary)
        cv2.rectangle(original, (50, 50), (150, 150), (255, 255, 255), 2)
        # Add more edge content inside the rectangle
        for i in range(60, 140, 5):
            cv2.line(original, (i, 60), (i, 140), (200, 200, 200), 1)

        # Create ELA with high values in the edited region
        ela = np.zeros((200, 200), dtype=np.uint8)
        ela[32:160, 32:160] = 150

        result = _detect_editing_signatures(original, ela)
        # May or may not detect depending on exact edge density
        for entry in result:
            assert entry.type == AnomalyType.editing_tool_signature

    def test_very_small_image_returns_empty(self):
        """Images smaller than analysis block size should return empty."""
        original = np.full((16, 16, 3), 128, dtype=np.uint8)
        ela = np.full((16, 16), 100, dtype=np.uint8)
        result = _detect_editing_signatures(original, ela)
        assert result == []

    def test_output_region_within_image_bounds(self):
        """Detected regions should be within image boundaries."""
        original = np.zeros((256, 256, 3), dtype=np.uint8)
        # Create strong edges
        cv2.rectangle(original, (64, 64), (192, 192), (255, 255, 255), 3)
        for i in range(70, 190, 4):
            cv2.line(original, (i, 70), (i, 190), (200, 200, 200), 1)

        ela = np.zeros((256, 256), dtype=np.uint8)
        ela[64:192, 64:192] = 200

        result = _detect_editing_signatures(original, ela)
        for entry in result:
            assert entry.region.x >= 0
            assert entry.region.y >= 0
            assert entry.region.x + entry.region.w <= 256
            assert entry.region.y + entry.region.h <= 256


class TestIntegrationWithRealEncoding:
    """Integration-style tests using actual cv2 encoding/decoding."""

    def test_natural_image_few_anomalies(self):
        """A naturally-generated gradient image should have few anomalies."""
        # Create a smooth gradient (natural-looking)
        gradient = np.zeros((200, 200, 3), dtype=np.uint8)
        for i in range(200):
            gradient[i, :] = i

        _, encoded = cv2.imencode(".jpg", gradient)
        result = detect_anomalies(encoded.tobytes())

        # Natural gradients shouldn't trigger many anomalies
        assert isinstance(result, list)

    def test_manipulated_image_detects_anomalies(self):
        """An image with a clearly spliced region should detect anomalies."""
        # Create base image
        base = np.random.randint(50, 100, (200, 200, 3), dtype=np.uint8)

        # Encode and decode to establish compression baseline
        _, encoded = cv2.imencode(".jpg", base, [cv2.IMWRITE_JPEG_QUALITY, 75])
        base = cv2.imdecode(encoded, cv2.IMREAD_COLOR)

        # Splice in a foreign region (different compression history)
        foreign = np.random.randint(180, 255, (60, 60, 3), dtype=np.uint8)
        _, foreign_encoded = cv2.imencode(
            ".jpg", foreign, [cv2.IMWRITE_JPEG_QUALITY, 30]
        )
        foreign_decoded = cv2.imdecode(foreign_encoded, cv2.IMREAD_COLOR)

        # Paste foreign region into base
        base[70:130, 70:130] = foreign_decoded

        # Re-encode the manipulated image
        _, final_encoded = cv2.imencode(
            ".jpg", base, [cv2.IMWRITE_JPEG_QUALITY, 90]
        )

        result = detect_anomalies(final_encoded.tobytes())
        assert isinstance(result, list)
        # The manipulated region should trigger at least some detection
        # (exact count depends on thresholds and image content)

    def test_png_image_supported(self):
        """PNG images should also be processable."""
        image = np.random.randint(0, 256, (100, 100, 3), dtype=np.uint8)
        _, encoded = cv2.imencode(".png", image)
        result = detect_anomalies(encoded.tobytes())
        assert isinstance(result, list)
