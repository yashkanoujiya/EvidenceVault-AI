"""Template-based forensic summary provider.

Wraps the existing legacy generate_summary logic from
summarizer_service.py. Always available and produces summaries using
pure string interpolation with no external I/O.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.services.summarization.base import (
    SummaryProvider,
    SummaryResult,
    _now_iso,
)

if TYPE_CHECKING:
    from app.services.summarization.context import AnalysisContext


class TemplateProvider(SummaryProvider):
    """Template-based summary provider using existing logic.

    Always available. Omits the historical score from the legacy
    ``summarizer_service.generate_summary`` function output. Runs in
    well under 50ms since it is pure string interpolation with no I/O.
    """

    name: str = "template"
    priority: int = 0

    def is_available(self) -> bool:
        """Always returns True — template provider is always available."""
        return True

    async def summarize(self, context: "AnalysisContext") -> SummaryResult:
        """Produce a forensic summary using the legacy template logic.

        Uses the retained original pipeline objects from the context to
        call the existing generate_summary function directly.

        Args:
            context: Structured analysis context with retained original
                pipeline objects for legacy logic reuse.

        Returns:
            SummaryResult with provider="template" and model=None.
        """
        from app.services.summarizer_service import generate_summary as legacy_generate_summary

        text = legacy_generate_summary(
            context.extracted_text,
            context._metadata_obj,
            context._anomaly_objs,
            context.authenticity_score,
            context._classification_objs,
            include_legacy_score=False,
        )

        return SummaryResult(
            summary=text,
            provider="template",
            generated_at=_now_iso(),
            model=None,
        )
