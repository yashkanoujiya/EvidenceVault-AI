"""Tests for the summarization base module (task 1.1)."""

from app.services.summarization.base import (
    ProviderError,
    SummaryProvider,
    SummaryResult,
    _now_iso,
)


class TestSummaryProvider:
    """Verify SummaryProvider ABC enforcement."""

    def test_cannot_instantiate_without_implementing_abstract_methods(self):
        """ABC cannot be instantiated directly."""

        class IncompleteProvider(SummaryProvider):
            name = "incomplete"
            priority = 0

        try:
            IncompleteProvider()
            assert False, "Should have raised TypeError"
        except TypeError as e:
            assert "is_available" in str(e) or "summarize" in str(e)

    def test_subclass_with_all_methods_can_be_instantiated(self):
        """A fully-implemented subclass can be created."""

        class GoodProvider(SummaryProvider):
            name = "good"
            priority = 5

            def is_available(self) -> bool:
                return True

            async def summarize(self, context):
                return SummaryResult(
                    summary="test",
                    provider=self.name,
                    generated_at=_now_iso(),
                )

        provider = GoodProvider()
        assert provider.name == "good"
        assert provider.priority == 5
        assert provider.is_available() is True


class TestSummaryResult:
    """Verify SummaryResult dataclass."""

    def test_fields_are_correct(self):
        result = SummaryResult(
            summary="A forensic summary.",
            provider="groq",
            generated_at="2024-01-01T00:00:00+00:00",
            model="llama-3.3-70b-versatile",
        )
        assert result.summary == "A forensic summary."
        assert result.provider == "groq"
        assert result.generated_at == "2024-01-01T00:00:00+00:00"
        assert result.model == "llama-3.3-70b-versatile"

    def test_model_defaults_to_none(self):
        result = SummaryResult(
            summary="Template summary.",
            provider="template",
            generated_at="2024-01-01T00:00:00+00:00",
        )
        assert result.model is None


class TestProviderError:
    """Verify ProviderError exception."""

    def test_formats_message_correctly(self):
        err = ProviderError("groq", "timeout")
        assert str(err) == "groq provider failed: timeout"
        assert err.provider == "groq"
        assert err.reason == "timeout"

    def test_is_an_exception(self):
        err = ProviderError("template", "unexpected")
        assert isinstance(err, Exception)


class TestNowIso:
    """Verify _now_iso() helper."""

    def test_returns_iso_8601_utc_string(self):
        ts = _now_iso()
        # Must contain 'T' separator and timezone info
        assert "T" in ts
        assert "+" in ts or "Z" in ts
        # Must be parseable
        from datetime import datetime, timezone

        parsed = datetime.fromisoformat(ts)
        assert parsed.tzinfo is not None
        # Must be UTC
        assert parsed.utcoffset().total_seconds() == 0

    def test_returns_current_time(self):
        from datetime import datetime, timezone

        before = datetime.now(timezone.utc)
        ts = _now_iso()
        after = datetime.now(timezone.utc)
        parsed = datetime.fromisoformat(ts)
        assert before <= parsed <= after
