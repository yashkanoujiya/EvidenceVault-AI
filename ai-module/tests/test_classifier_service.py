"""Tests for the evidence classifier service."""

import pytest

from app.models.schemas import EvidenceClassification
from app.services.classifier_service import classify_evidence


class TestClassifyByMimeType:
    """Tests for MIME type-based classification."""

    def test_pdf_classified_as_document(self):
        result = classify_evidence("application/pdf")
        assert EvidenceClassification.document in result

    def test_msword_classified_as_document(self):
        result = classify_evidence("application/msword")
        assert EvidenceClassification.document in result

    def test_docx_classified_as_document(self):
        result = classify_evidence(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        )
        assert EvidenceClassification.document in result

    def test_text_plain_classified_as_document(self):
        result = classify_evidence("text/plain")
        assert EvidenceClassification.document in result

    def test_text_html_classified_as_document(self):
        result = classify_evidence("text/html")
        assert EvidenceClassification.document in result

    def test_jpeg_classified_as_image(self):
        result = classify_evidence("image/jpeg")
        assert EvidenceClassification.image in result

    def test_png_classified_as_image(self):
        result = classify_evidence("image/png")
        assert EvidenceClassification.image in result

    def test_gif_classified_as_image(self):
        result = classify_evidence("image/gif")
        assert EvidenceClassification.image in result

    def test_mp4_classified_as_video(self):
        result = classify_evidence("video/mp4")
        assert EvidenceClassification.video in result

    def test_webm_video_classified_as_video(self):
        result = classify_evidence("video/webm")
        assert EvidenceClassification.video in result

    def test_mpeg_audio_classified_as_audio(self):
        result = classify_evidence("audio/mpeg")
        assert EvidenceClassification.audio in result

    def test_wav_classified_as_audio(self):
        result = classify_evidence("audio/wav")
        assert EvidenceClassification.audio in result

    def test_rfc822_classified_as_email(self):
        result = classify_evidence("message/rfc822")
        assert EvidenceClassification.email in result

    def test_outlook_classified_as_email(self):
        result = classify_evidence("application/vnd.ms-outlook")
        assert EvidenceClassification.email in result


class TestClassifyByMimePrefix:
    """Tests for MIME prefix-based classification (fallback)."""

    def test_unknown_image_type_classified_as_image(self):
        result = classify_evidence("image/x-custom-format")
        assert EvidenceClassification.image in result

    def test_unknown_video_type_classified_as_video(self):
        result = classify_evidence("video/x-custom-format")
        assert EvidenceClassification.video in result

    def test_unknown_audio_type_classified_as_audio(self):
        result = classify_evidence("audio/x-custom-format")
        assert EvidenceClassification.audio in result


class TestClassifyByFilename:
    """Tests for filename-based classification."""

    def test_eml_extension_classified_as_email(self):
        result = classify_evidence("application/octet-stream", filename="message.eml")
        assert EvidenceClassification.email in result

    def test_msg_extension_classified_as_email(self):
        result = classify_evidence("application/octet-stream", filename="outlook.msg")
        assert EvidenceClassification.email in result

    def test_screenshot_in_filename(self):
        result = classify_evidence("image/png", filename="screenshot_2024-01-15.png")
        assert EvidenceClassification.screenshot in result
        assert EvidenceClassification.image in result

    def test_screen_capture_in_filename(self):
        result = classify_evidence("image/png", filename="screen_capture_001.png")
        assert EvidenceClassification.screenshot in result

    def test_chat_in_filename(self):
        result = classify_evidence("text/plain", filename="chat_export.txt")
        assert EvidenceClassification.chat_log in result
        assert EvidenceClassification.document in result

    def test_whatsapp_in_filename(self):
        result = classify_evidence("text/plain", filename="whatsapp_backup.txt")
        assert EvidenceClassification.chat_log in result

    def test_slack_in_filename(self):
        result = classify_evidence("text/plain", filename="slack_messages_export.txt")
        assert EvidenceClassification.chat_log in result

    def test_discord_in_filename(self):
        result = classify_evidence("application/json", filename="discord_chat_log.json")
        assert EvidenceClassification.chat_log in result

    def test_log_extension_classified_as_chat_log(self):
        result = classify_evidence("text/plain", filename="conversation.log")
        assert EvidenceClassification.chat_log in result


class TestMultiLabelClassification:
    """Tests for multi-label classification support."""

    def test_screenshot_png_gets_both_image_and_screenshot(self):
        result = classify_evidence("image/png", filename="screenshot_2024.png")
        assert EvidenceClassification.image in result
        assert EvidenceClassification.screenshot in result
        assert len(result) >= 2

    def test_chat_text_gets_both_document_and_chat_log(self):
        result = classify_evidence("text/plain", filename="chat_export.txt")
        assert EvidenceClassification.document in result
        assert EvidenceClassification.chat_log in result
        assert len(result) >= 2

    def test_metadata_hint_adds_screenshot_label(self):
        result = classify_evidence(
            "image/png", metadata={"is_screenshot": True}
        )
        assert EvidenceClassification.image in result
        assert EvidenceClassification.screenshot in result

    def test_metadata_hint_adds_chat_log_label(self):
        result = classify_evidence(
            "text/plain", metadata={"has_chat_content": True}
        )
        assert EvidenceClassification.document in result
        assert EvidenceClassification.chat_log in result


class TestScreenshotDimensionHeuristic:
    """Tests for screenshot detection via image dimensions."""

    def test_1920x1080_png_detected_as_screenshot(self):
        result = classify_evidence(
            "image/png", metadata={"width": 1920, "height": 1080}
        )
        assert EvidenceClassification.screenshot in result
        assert EvidenceClassification.image in result

    def test_2560x1440_png_detected_as_screenshot(self):
        result = classify_evidence(
            "image/png", metadata={"width": 2560, "height": 1440}
        )
        assert EvidenceClassification.screenshot in result

    def test_non_standard_dimensions_not_screenshot(self):
        result = classify_evidence(
            "image/png", metadata={"width": 800, "height": 600}
        )
        assert EvidenceClassification.screenshot not in result
        assert EvidenceClassification.image in result

    def test_jpeg_with_screen_dimensions_not_screenshot(self):
        """JPEG with screen dimensions should NOT trigger screenshot heuristic.
        Only PNG triggers the dimension-based heuristic."""
        result = classify_evidence(
            "image/jpeg", metadata={"width": 1920, "height": 1080}
        )
        assert EvidenceClassification.screenshot not in result

    def test_portrait_mobile_resolution_detected(self):
        result = classify_evidence(
            "image/png", metadata={"width": 1080, "height": 1920}
        )
        assert EvidenceClassification.screenshot in result


class TestEdgeCases:
    """Tests for edge cases and fallback behavior."""

    def test_unknown_mime_type_defaults_to_document(self):
        result = classify_evidence("application/octet-stream")
        assert EvidenceClassification.document in result
        assert len(result) >= 1

    def test_empty_mime_type_defaults_to_document(self):
        result = classify_evidence("")
        assert EvidenceClassification.document in result

    def test_case_insensitive_mime_type(self):
        result = classify_evidence("IMAGE/PNG")
        assert EvidenceClassification.image in result

    def test_mime_type_with_whitespace(self):
        result = classify_evidence("  image/png  ")
        assert EvidenceClassification.image in result

    def test_always_returns_at_least_one_classification(self):
        result = classify_evidence("application/x-unknown-type")
        assert len(result) >= 1

    def test_result_is_sorted(self):
        result = classify_evidence("image/png", filename="screenshot_chat.png")
        values = [c.value for c in result]
        assert values == sorted(values)

    def test_no_duplicate_classifications(self):
        result = classify_evidence(
            "image/png",
            filename="screenshot.png",
            metadata={"is_screenshot": True, "width": 1920, "height": 1080},
        )
        assert len(result) == len(set(result))

    def test_none_filename_handled(self):
        result = classify_evidence("image/jpeg", filename=None)
        assert EvidenceClassification.image in result

    def test_none_metadata_handled(self):
        result = classify_evidence("image/jpeg", metadata=None)
        assert EvidenceClassification.image in result

    def test_empty_metadata_handled(self):
        result = classify_evidence("image/jpeg", metadata={})
        assert EvidenceClassification.image in result
