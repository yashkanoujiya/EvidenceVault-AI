"""Orchestrating summarizer service with provider selection and fallback.

Iterates registered providers by priority, skipping unavailable ones,
invoking the first available, and catching ProviderError to log a
WARNING (provider name + reason only, never the key) and continuing.
A guaranteed template fallback ensures a non-empty summary is always
returned and no exception propagates to the caller.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from app.services.summarization.base import (
    ProviderError,
    SummaryProvider,
    SummaryResult,
    _now_iso,
)
from app.services.summarization.registry import ProviderRegistry

if TYPE_CHECKING:
    from app.services.summarization.context import AnalysisContext

logger = logging.getLogger(__name__)


class SummarizerService:
    """Orchestrates forensic summary generation with automatic fallback.

    Iterates providers from the registry in priority order. The first
    available provider is invoked. If it raises ``ProviderError``, the
    failure is logged at WARNING and the next available provider is tried.

    A non-empty summary is **always** returned:
    - If all providers fail or are unavailable, the service falls back to
      the template provider directly as a last resort.
    - No exception ever propagates to the caller.

    The WARNING log includes only the provider name and failure reason —
    never the API key or any sensitive credential.
    """

    def __init__(self, registry: ProviderRegistry) -> None:
        """Initialize with a provider registry.

        Args:
            registry: The ProviderRegistry containing providers ordered
                by priority descending.
        """
        self._registry = registry

    async def summarize(self, context: "AnalysisContext") -> SummaryResult:
        """Produce a forensic summary, guaranteed non-empty and never raises.

        Provider selection logic:
        1. Iterate providers from registry in priority order (highest first).
        2. Skip any provider that reports itself as unavailable.
        3. Invoke the first available provider.
        4. On ProviderError, log WARNING (provider name + reason only) and
           continue to the next provider.
        5. If all providers fail, invoke the template fallback directly.

        Args:
            context: Structured analysis context for summary generation.

        Returns:
            A SummaryResult with a non-empty summary string. The result
            includes provider identity, timestamp, and model metadata.
        """
        for provider in self._registry.providers_by_priority():
            if not provider.is_available():
                continue
            try:
                result = await provider.summarize(context)
                # Defensive check: ensure the result has a non-empty summary
                if result and result.summary and result.summary.strip():
                    return result
                # If somehow a provider returned an empty summary without
                # raising, log and continue to the next provider
                logger.warning(
                    "Summary provider '%s' returned empty summary",
                    provider.name,
                )
            except ProviderError as e:
                # Log only provider name + reason; never the API key (Req 10.5)
                logger.warning(
                    "Summary provider '%s' failed: %s",
                    e.provider,
                    e.reason,
                )
                continue
            except Exception as e:
                # Catch-all for unexpected errors — never propagate
                logger.warning(
                    "Summary provider '%s' unexpected error: %s",
                    provider.name,
                    type(e).__name__,
                )
                continue

        # Guaranteed fallback: invoke template provider directly
        return await self._template_fallback(context)

    async def _template_fallback(self, context: "AnalysisContext") -> SummaryResult:
        """Last-resort fallback using the template provider.

        Finds the template provider in the registry and invokes it. If
        even that fails (should never happen), produces a minimal summary
        so the never-fail guarantee holds.

        Args:
            context: Structured analysis context.

        Returns:
            A SummaryResult from the template provider, or a minimal
            defensive summary if all else fails.
        """
        # Try to find and invoke the template provider from the registry
        for provider in self._registry.providers_by_priority():
            if provider.name == "template":
                try:
                    result = await provider.summarize(context)
                    if result and result.summary and result.summary.strip():
                        return result
                except Exception as e:
                    logger.warning(
                        "Template fallback failed unexpectedly: %s",
                        type(e).__name__,
                    )
                    break

        # Absolute last resort: produce a minimal summary so we never
        # return empty and never raise
        logger.warning(
            "All providers exhausted; returning minimal defensive summary"
        )
        return SummaryResult(
            summary="Forensic summary could not be generated. Please review the raw analysis data.",
            provider="template",
            generated_at=_now_iso(),
            model=None,
        )
