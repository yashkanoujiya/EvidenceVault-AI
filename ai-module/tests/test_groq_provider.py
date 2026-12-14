"""Unit tests for GroqProvider configuration, availability, and system prompt.

Validates Requirements 2.2, 2.3, 2.6, 2.7, 8.1, 8.2, 8.3, 10.1, 10.2, 10.3, 10.5.
"""

from __future__ import annotations

import logging
import os
from unittest.mock import patch

import pytest

from app.services.summarization.groq_provider import (
    DEFAULT_MODEL,
    FORENSIC_SYSTEM_PROMPT,
    REQUIRED_SECTIONS,
    GroqProvider,
)
from app.services.summarization.rate_limiter import RateLimiter


class TestGroqProviderConfig:
    """Test GroqProvider construction and configuration reading."""

    def test_reads_api_key_from_parameter(self) -> None:
        """API key passed directly is stored."""
        provider = GroqProvider(api_key="test-key-123", rate_limiter=RateLimiter())
        # We verify availability instead of accessing private attr directly
        assert provider.is_available() is True

    def test_reads_api_key_from_env(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """API key is read from GROQ_API_KEY environment variable."""
        monkeypatch.setenv("GROQ_API_KEY", "env-key-456")
        provider = GroqProvider(rate_limiter=RateLimiter())
        assert provider.is_available() is True

    def test_empty_api_key_means_unavailable(self) -> None:
        """Empty API key makes provider unavailable."""
        provider = GroqProvider(api_key="", rate_limiter=RateLimiter())
        assert provider.is_available() is False

    def test_no_api_key_means_unavailable(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """Missing GROQ_API_KEY env var makes provider unavailable."""
        monkeypatch.delenv("GROQ_API_KEY", raising=False)
        provider = GroqProvider(api_key=None, rate_limiter=RateLimiter())
        assert provider.is_available() is False

    def test_whitespace_only_key_means_unavailable(self) -> None:
        """Whitespace-only API key is treated as empty/unavailable."""
        provider = GroqProvider(api_key="   ", rate_limiter=RateLimiter())
        assert provider.is_available() is False

    def test_default_model_when_env_unset(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """Defaults to llama-3.3-70b-versatile when GROQ_MODEL not set."""
        monkeypatch.delenv("GROQ_MODEL", raising=False)
        provider = GroqProvider(api_key="key", rate_limiter=RateLimiter())
        assert provider._model == "llama-3.3-70b-versatile"

    def test_reads_model_from_env(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """Model is read from GROQ_MODEL environment variable."""
        monkeypatch.setenv("GROQ_MODEL", "llama-3.1-8b-instant")
        provider = GroqProvider(api_key="key", model=None, rate_limiter=RateLimiter())
        assert provider._model == "llama-3.1-8b-instant"

    def test_model_parameter_takes_priority(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """Explicit model parameter takes priority over env var."""
        monkeypatch.setenv("GROQ_MODEL", "env-model")
        provider = GroqProvider(api_key="key", model="param-model", rate_limiter=RateLimiter())
        assert provider._model == "param-model"

    def test_name_and_priority(self) -> None:
        """Provider has correct name and priority."""
        provider = GroqProvider(api_key="key", rate_limiter=RateLimiter())
        assert provider.name == "groq"
        assert provider.priority == 10


class TestGroqProviderAvailability:
    """Test is_available() behavior with API key and rate limiter."""

    def test_available_with_key_and_capacity(self) -> None:
        """Available when key is set and rate limiter has capacity."""
        limiter = RateLimiter(max_requests=30, window_seconds=60)
        provider = GroqProvider(api_key="valid-key", rate_limiter=limiter)
        assert provider.is_available() is True

    def test_unavailable_when_rate_limited(self) -> None:
        """Unavailable when rate limiter is at capacity."""
        import time

        limiter = RateLimiter(max_requests=30, window_seconds=60)
        # Fill up the rate limiter using real monotonic time
        now = time.monotonic()
        for i in range(30):
            limiter.record_request(now=now + i * 0.01)
        provider = GroqProvider(api_key="valid-key", rate_limiter=limiter)
        assert provider.is_available() is False

    def test_unavailable_when_no_key(self) -> None:
        """Unavailable when API key is empty even if rate limiter has capacity."""
        limiter = RateLimiter(max_requests=30, window_seconds=60)
        provider = GroqProvider(api_key="", rate_limiter=limiter)
        assert provider.is_available() is False

    def test_unavailable_when_both_missing_key_and_rate_limited(self) -> None:
        """Unavailable when both conditions fail."""
        import time

        limiter = RateLimiter(max_requests=30, window_seconds=60)
        now = time.monotonic()
        for i in range(30):
            limiter.record_request(now=now)
        provider = GroqProvider(api_key="", rate_limiter=limiter)
        assert provider.is_available() is False

    def test_becomes_available_after_window_expires(self) -> None:
        """Provider becomes available again after the rate window expires."""
        import time

        limiter = RateLimiter(max_requests=30, window_seconds=60)
        # Fill at current monotonic time
        now = time.monotonic()
        for i in range(30):
            limiter.record_request(now=now)
        # At current time, should be rate-limited
        assert limiter.is_rate_limited(now=now) is True
        # After 60 seconds, window expires
        assert limiter.is_rate_limited(now=now + 60.0) is False
        # After 61 seconds, definitely available
        assert limiter.is_rate_limited(now=now + 61.0) is False


class TestForensicSystemPrompt:
    """Test the forensic system prompt content."""

    def test_prompt_contains_all_five_sections(self) -> None:
        """System prompt instructs exactly five forensic sections."""
        for section in REQUIRED_SECTIONS:
            assert section in FORENSIC_SYSTEM_PROMPT, (
                f"Section '{section}' missing from system prompt"
            )

    def test_prompt_instructs_concrete_data_references(self) -> None:
        """Prompt instructs to reference concrete evidence values."""
        assert "concrete" in FORENSIC_SYSTEM_PROMPT.lower() or "specific" in FORENSIC_SYSTEM_PROMPT.lower()

    def test_prompt_instructs_professional_forensic_language(self) -> None:
        """Prompt instructs professional court-appropriate language."""
        prompt_lower = FORENSIC_SYSTEM_PROMPT.lower()
        assert "court" in prompt_lower
        assert "forensic" in prompt_lower
        assert "professional" in prompt_lower

    def test_prompt_instructs_no_extra_sections(self) -> None:
        """Prompt instructs to output ONLY the five sections."""
        assert "ONLY" in FORENSIC_SYSTEM_PROMPT or "only" in FORENSIC_SYSTEM_PROMPT

    def test_required_sections_list_has_five_entries(self) -> None:
        """REQUIRED_SECTIONS constant has exactly five entries."""
        assert len(REQUIRED_SECTIONS) == 5


class TestApiKeyNonExposure:
    """Test that the API key is never exposed in logs (Req 10.5)."""

    def test_init_does_not_log_api_key(self, caplog: pytest.LogCaptureFixture) -> None:
        """Construction logs model and availability but NOT the API key."""
        secret_key = "super-secret-key-never-log-this"
        with caplog.at_level(logging.DEBUG):
            provider = GroqProvider(api_key=secret_key, rate_limiter=RateLimiter())

        # Check no log record contains the key
        for record in caplog.records:
            assert secret_key not in record.getMessage(), (
                "API key was found in log output!"
            )

    def test_init_logs_model_name(self, caplog: pytest.LogCaptureFixture) -> None:
        """Construction logs the configured model name at INFO."""
        with caplog.at_level(logging.INFO):
            provider = GroqProvider(
                api_key="key",
                model="test-model-xyz",
                rate_limiter=RateLimiter(),
            )

        log_messages = " ".join(r.getMessage() for r in caplog.records)
        assert "test-model-xyz" in log_messages

    def test_init_logs_availability_status(self, caplog: pytest.LogCaptureFixture) -> None:
        """Construction logs availability status at INFO."""
        with caplog.at_level(logging.INFO):
            provider = GroqProvider(api_key="key", rate_limiter=RateLimiter())

        log_messages = " ".join(r.getMessage() for r in caplog.records)
        assert "True" in log_messages or "available" in log_messages.lower()
