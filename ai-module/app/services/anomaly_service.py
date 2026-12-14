"""Anomaly detection service for the EvidenceVault AI Module.

Implements Error Level Analysis (ELA) using OpenCV to detect:
- Pixel inconsistencies (regions with abnormal ELA variance)
- Compression artifacts (JPEG re-compression indicators)
- Editing tool signatures (sharp edges, uniform regions suggesting manipulation)
"""

import cv2
import numpy as np

from app.models.schemas import AnomalyEntry, AnomalyRegion, AnomalyType


# ELA quality level for re-compression comparison
_ELA_QUALITY = 90

# Threshold multiplier for detecting high-variance regions (pixel inconsistencies)
_PIXEL_INCONSISTENCY_THRESHOLD = 2.0

# Threshold for compression artifact detection (mean ELA intensity)
_COMPRESSION_ARTIFACT_THRESHOLD = 30.0

# Threshold for editing tool signature detection (edge density ratio)
_EDITING_SIGNATURE_THRESHOLD = 0.15

# Minimum contour area (in pixels) to report as an anomaly
_MIN_CONTOUR_AREA = 500


def detect_anomalies(image_bytes: bytes) -> list[AnomalyEntry]:
    """Detect anomalies in an image using Error Level Analysis.

    Args:
        image_bytes: Raw image file bytes (JPEG, PNG, etc.)

    Returns:
        List of AnomalyEntry objects describing detected anomalies.
        Returns empty list if the image cannot be decoded.
    """
    # Decode image from bytes
    if not image_bytes:
        return []

    image_array = np.frombuffer(image_bytes, dtype=np.uint8)

    try:
        original = cv2.imdecode(image_array, cv2.IMREAD_COLOR)
    except cv2.error:
        return []

    if original is None:
        return []

    anomalies: list[AnomalyEntry] = []

    # Compute ELA difference image
    ela_image = _compute_ela(original)

    # Detect pixel inconsistencies via high-variance ELA regions
    pixel_anomalies = _detect_pixel_inconsistencies(ela_image)
    anomalies.extend(pixel_anomalies)

    # Detect compression artifacts via mean ELA intensity analysis
    compression_anomalies = _detect_compression_artifacts(ela_image)
    anomalies.extend(compression_anomalies)

    # Detect editing tool signatures via edge analysis
    editing_anomalies = _detect_editing_signatures(original, ela_image)
    anomalies.extend(editing_anomalies)

    return anomalies


def _compute_ela(image: np.ndarray) -> np.ndarray:
    """Compute Error Level Analysis difference image.

    Re-compresses the image at a known quality level and computes
    the absolute difference between the original and re-compressed version.
    Regions that have been previously edited will show higher error levels.

    Args:
        image: Original BGR image as numpy array.

    Returns:
        ELA difference image (grayscale, scaled for visibility).
    """
    # Encode to JPEG at specified quality
    encode_params = [cv2.IMWRITE_JPEG_QUALITY, _ELA_QUALITY]
    _, encoded = cv2.imencode(".jpg", image, encode_params)

    # Decode the re-compressed image
    recompressed = cv2.imdecode(encoded, cv2.IMREAD_COLOR)

    # Compute absolute difference
    diff = cv2.absdiff(image, recompressed)

    # Convert to grayscale and scale for analysis
    gray_diff = cv2.cvtColor(diff, cv2.COLOR_BGR2GRAY)

    # Scale the difference to enhance visibility
    ela_scaled = cv2.normalize(gray_diff, None, 0, 255, cv2.NORM_MINMAX)

    return ela_scaled


def _detect_pixel_inconsistencies(ela_image: np.ndarray) -> list[AnomalyEntry]:
    """Detect regions with abnormally high ELA variance.

    Regions that have been manipulated typically show significantly
    higher error levels compared to the rest of the image.

    Args:
        ela_image: Grayscale ELA difference image.

    Returns:
        List of AnomalyEntry objects for pixel inconsistency regions.
    """
    anomalies: list[AnomalyEntry] = []

    # Compute global statistics
    mean_val = float(np.mean(ela_image))
    std_val = float(np.std(ela_image))

    if std_val < 1.0:
        # Image has very uniform ELA — no inconsistencies detectable
        return anomalies

    # Threshold: regions significantly above mean + threshold * std
    threshold = mean_val + _PIXEL_INCONSISTENCY_THRESHOLD * std_val
    threshold = min(threshold, 255.0)

    # Create binary mask of high-ELA regions
    _, binary_mask = cv2.threshold(
        ela_image, int(threshold), 255, cv2.THRESH_BINARY
    )

    # Find contours of anomalous regions
    contours, _ = cv2.findContours(
        binary_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
    )

    for contour in contours:
        area = cv2.contourArea(contour)
        if area < _MIN_CONTOUR_AREA:
            continue

        x, y, w, h = cv2.boundingRect(contour)
        anomalies.append(
            AnomalyEntry(
                type=AnomalyType.pixel_inconsistency,
                description=(
                    f"Region shows abnormally high error levels "
                    f"(area: {int(area)}px), suggesting possible manipulation"
                ),
                region=AnomalyRegion(x=x, y=y, w=w, h=h),
            )
        )

    return anomalies


def _detect_compression_artifacts(ela_image: np.ndarray) -> list[AnomalyEntry]:
    """Detect JPEG compression artifacts using block-level ELA analysis.

    JPEG compression operates on 8x8 blocks. Re-compressed regions
    show distinct block-boundary patterns in the ELA image.

    Args:
        ela_image: Grayscale ELA difference image.

    Returns:
        List of AnomalyEntry objects for compression artifact regions.
    """
    anomalies: list[AnomalyEntry] = []

    height, width = ela_image.shape[:2]

    # Analyze 8x8 block grid (JPEG block size)
    block_size = 8
    rows = height // block_size
    cols = width // block_size

    if rows == 0 or cols == 0:
        return anomalies

    # Compute mean intensity per block
    block_means = np.zeros((rows, cols), dtype=np.float32)
    for r in range(rows):
        for c in range(cols):
            block = ela_image[
                r * block_size : (r + 1) * block_size,
                c * block_size : (c + 1) * block_size,
            ]
            block_means[r, c] = np.mean(block)

    # Find blocks with high mean ELA (indicating different compression history)
    global_mean = float(np.mean(block_means))
    threshold = max(_COMPRESSION_ARTIFACT_THRESHOLD, global_mean * 2.0)

    # Create binary mask of suspicious blocks
    suspicious = (block_means > threshold).astype(np.uint8) * 255

    # Resize mask to original image scale for contour detection
    suspicious_resized = cv2.resize(
        suspicious, (width, height), interpolation=cv2.INTER_NEAREST
    )

    contours, _ = cv2.findContours(
        suspicious_resized, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
    )

    for contour in contours:
        area = cv2.contourArea(contour)
        if area < _MIN_CONTOUR_AREA:
            continue

        x, y, w, h = cv2.boundingRect(contour)
        anomalies.append(
            AnomalyEntry(
                type=AnomalyType.compression_artifact,
                description=(
                    f"Block-level compression inconsistency detected "
                    f"(area: {int(area)}px), indicating possible re-compression "
                    f"or splicing from a differently-compressed source"
                ),
                region=AnomalyRegion(x=x, y=y, w=w, h=h),
            )
        )

    return anomalies


def _detect_editing_signatures(
    original: np.ndarray, ela_image: np.ndarray
) -> list[AnomalyEntry]:
    """Detect editing tool signatures via edge and uniformity analysis.

    Editing tools often leave sharp, unnatural edges or perfectly uniform
    regions that differ from natural image characteristics.

    Args:
        original: Original BGR image.
        ela_image: Grayscale ELA difference image.

    Returns:
        List of AnomalyEntry objects for editing tool signature regions.
    """
    anomalies: list[AnomalyEntry] = []

    # Convert original to grayscale for edge detection
    gray = cv2.cvtColor(original, cv2.COLOR_BGR2GRAY)

    # Detect edges using Canny
    edges = cv2.Canny(gray, 50, 150)

    # Combine edge map with ELA: regions with both high ELA and high edge density
    # are suspicious (editing tools create sharp boundaries)
    height, width = ela_image.shape[:2]

    # Analyze in larger blocks for editing signature detection
    block_size = 32
    rows = height // block_size
    cols = width // block_size

    if rows == 0 or cols == 0:
        return anomalies

    for r in range(rows):
        for c in range(cols):
            y_start = r * block_size
            y_end = (r + 1) * block_size
            x_start = c * block_size
            x_end = (c + 1) * block_size

            edge_block = edges[y_start:y_end, x_start:x_end]
            ela_block = ela_image[y_start:y_end, x_start:x_end]

            # Edge density: ratio of edge pixels to total pixels
            edge_density = float(np.count_nonzero(edge_block)) / (
                block_size * block_size
            )

            # Mean ELA in this block
            ela_mean = float(np.mean(ela_block))

            # High edge density combined with high ELA suggests tool usage
            if (
                edge_density > _EDITING_SIGNATURE_THRESHOLD
                and ela_mean > float(np.mean(ela_image)) * 1.5
            ):
                anomalies.append(
                    AnomalyEntry(
                        type=AnomalyType.editing_tool_signature,
                        description=(
                            f"Sharp edge pattern with elevated error levels "
                            f"(edge density: {edge_density:.2f}, "
                            f"ELA intensity: {ela_mean:.1f}), "
                            f"suggesting use of editing tools"
                        ),
                        region=AnomalyRegion(
                            x=x_start, y=y_start, w=block_size, h=block_size
                        ),
                    )
                )

    return anomalies
