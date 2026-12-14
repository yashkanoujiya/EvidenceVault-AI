"""Evidence classifier service for the EvidenceVault AI Module.

Classifies evidence into predefined categories based on file type (MIME type)
and optional content analysis. Supports multi-label classification where
evidence can belong to multiple categories simultaneously.
"""

from app.models.schemas import EvidenceClassification


# MIME type to classification mappings
_MIME_CLASSIFICATIONS: dict[str, list[EvidenceClassification]] = {
    # Document types
    "application/pdf": [EvidenceClassification.document],
    "application/msword": [EvidenceClassification.document],
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [
        EvidenceClassification.document
    ],
    "application/vnd.ms-excel": [EvidenceClassification.document],
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [
        EvidenceClassification.document
    ],
    "application/vnd.ms-powerpoint": [EvidenceClassification.document],
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": [
        EvidenceClassification.document
    ],
    "application/rtf": [EvidenceClassification.document],
    "text/plain": [EvidenceClassification.document],
    "text/html": [EvidenceClassification.document],
    "text/csv": [EvidenceClassification.document],
    # Image types
    "image/jpeg": [EvidenceClassification.image],
    "image/png": [EvidenceClassification.image],
    "image/gif": [EvidenceClassification.image],
    "image/bmp": [EvidenceClassification.image],
    "image/tiff": [EvidenceClassification.image],
    "image/webp": [EvidenceClassification.image],
    "image/svg+xml": [EvidenceClassification.image],
    # Video types
    "video/mp4": [EvidenceClassification.video],
    "video/mpeg": [EvidenceClassification.video],
    "video/quicktime": [EvidenceClassification.video],
    "video/x-msvideo": [EvidenceClassification.video],
    "video/webm": [EvidenceClassification.video],
    "video/x-matroska": [EvidenceClassification.video],
    # Audio types
    "audio/mpeg": [EvidenceClassification.audio],
    "audio/wav": [EvidenceClassification.audio],
    "audio/ogg": [EvidenceClassification.audio],
    "audio/flac": [EvidenceClassification.audio],
    "audio/aac": [EvidenceClassification.audio],
    "audio/webm": [EvidenceClassification.audio],
    "audio/x-m4a": [EvidenceClassification.audio],
    # Email types
    "message/rfc822": [EvidenceClassification.email],
    "application/vnd.ms-outlook": [EvidenceClassification.email],
}

# MIME type prefixes for broad category matching
_MIME_PREFIX_CLASSIFICATIONS: dict[str, EvidenceClassification] = {
    "image/": EvidenceClassification.image,
    "video/": EvidenceClassification.video,
    "audio/": EvidenceClassification.audio,
}

# Filename patterns that indicate specific classifications
_EXTENSION_CLASSIFICATIONS: dict[str, list[EvidenceClassification]] = {
    ".eml": [EvidenceClassification.email],
    ".msg": [EvidenceClassification.email],
    ".mbox": [EvidenceClassification.email],
    ".chat": [EvidenceClassification.chat_log],
    ".log": [EvidenceClassification.chat_log],
}

# Keywords in filename that suggest screenshot classification
_SCREENSHOT_FILENAME_PATTERNS: list[str] = [
    "screenshot",
    "screen_shot",
    "screen-shot",
    "capture",
    "screen_capture",
    "screen-capture",
    "snip",
    "printscreen",
]

# Keywords in filename that suggest chat log classification
_CHAT_LOG_FILENAME_PATTERNS: list[str] = [
    "chat",
    "conversation",
    "messages",
    "whatsapp",
    "telegram",
    "slack",
    "discord",
    "messenger",
    "signal",
    "irc",
]


def classify_evidence(
    file_type: str,
    filename: str | None = None,
    file_size: int | None = None,
    metadata: dict | None = None,
) -> list[EvidenceClassification]:
    """Classify evidence into one or more predefined categories.

    Uses MIME type as the primary classification signal, supplemented by
    filename patterns and optional metadata for multi-label classification.

    Args:
        file_type: MIME type string (e.g., "image/png", "application/pdf").
        filename: Optional original filename for pattern-based classification.
        file_size: Optional file size in bytes (unused currently, reserved for future).
        metadata: Optional metadata dict for content-based classification hints.
            Supported keys:
            - "is_screenshot" (bool): Hint that the image is a screenshot.
            - "has_chat_content" (bool): Hint that the file contains chat logs.

    Returns:
        A list of EvidenceClassification enum values. Always contains at least
        one classification. May contain multiple for multi-label evidence.
    """
    classifications: set[EvidenceClassification] = set()

    # Step 1: Classify by exact MIME type match
    file_type_lower = file_type.lower().strip()
    if file_type_lower in _MIME_CLASSIFICATIONS:
        classifications.update(_MIME_CLASSIFICATIONS[file_type_lower])

    # Step 2: Classify by MIME type prefix if no exact match found
    if not classifications:
        for prefix, classification in _MIME_PREFIX_CLASSIFICATIONS.items():
            if file_type_lower.startswith(prefix):
                classifications.add(classification)
                break

    # Step 3: Classify by filename extension
    if filename:
        filename_lower = filename.lower()
        for ext, ext_classifications in _EXTENSION_CLASSIFICATIONS.items():
            if filename_lower.endswith(ext):
                classifications.update(ext_classifications)

        # Step 4: Check filename patterns for screenshot detection
        for pattern in _SCREENSHOT_FILENAME_PATTERNS:
            if pattern in filename_lower:
                classifications.add(EvidenceClassification.screenshot)
                break

        # Step 5: Check filename patterns for chat log detection
        for pattern in _CHAT_LOG_FILENAME_PATTERNS:
            if pattern in filename_lower:
                classifications.add(EvidenceClassification.chat_log)
                break

    # Step 6: Apply metadata hints
    if metadata:
        if metadata.get("is_screenshot"):
            classifications.add(EvidenceClassification.screenshot)
        if metadata.get("has_chat_content"):
            classifications.add(EvidenceClassification.chat_log)

    # Step 7: Screenshot heuristic for images - common screenshot dimensions
    # Images that are PNG with typical screen resolutions are likely screenshots
    if (
        EvidenceClassification.image in classifications
        and file_type_lower == "image/png"
        and metadata
        and _is_screenshot_dimensions(metadata)
    ):
        classifications.add(EvidenceClassification.screenshot)

    # Ensure at least one classification is returned
    if not classifications:
        # Default to document for text-like types, image for unknown
        if "text" in file_type_lower:
            classifications.add(EvidenceClassification.document)
        else:
            classifications.add(EvidenceClassification.document)

    return sorted(classifications, key=lambda c: c.value)


def _is_screenshot_dimensions(metadata: dict) -> bool:
    """Check if image dimensions match common screen resolutions.

    Args:
        metadata: Metadata dict that may contain "width" and "height" keys.

    Returns:
        True if dimensions match common screen resolutions.
    """
    width = metadata.get("width")
    height = metadata.get("height")

    if not width or not height:
        return False

    # Common screen resolutions (width x height)
    common_resolutions = {
        (1920, 1080),
        (2560, 1440),
        (3840, 2160),
        (1366, 768),
        (1440, 900),
        (1536, 864),
        (1280, 720),
        (1280, 800),
        (2560, 1600),
        (3440, 1440),
        # Mobile resolutions
        (1170, 2532),
        (1284, 2778),
        (1080, 2400),
        (1080, 1920),
        (750, 1334),
        (1125, 2436),
    }

    # Check both orientations
    return (width, height) in common_resolutions or (height, width) in common_resolutions
