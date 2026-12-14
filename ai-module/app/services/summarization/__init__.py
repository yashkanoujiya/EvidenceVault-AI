"""Provider-based forensic summarization package.

This package implements a provider architecture for forensic summary
generation. The primary provider (Groq LLM) is attempted first; if
unavailable or failing, the system falls back to the existing
template-based summarizer. A summary is always produced.

The module-level ``generate_summary`` function is the backward-compatible
entry point used by the analysis router. It accepts the same arguments as
the legacy summarizer_service.generate_summary and returns a SummaryResult.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from app.services.summarization.base import ProviderError, SummaryResult
from app.services.summarization.context import AnalysisContext
from app.services.summarization.groq_provider import GroqProvider
from app.services.summarization.rate_limiter import RateLimiter
from app.services.summarization.registry import ProviderRegistry
from app.services.summarization.service import SummarizerService
from app.services.summarization.template_provider import TemplateProvider

if TYPE_CHECKING:
    from app.models.schemas import (
        AnalysisMetadata,
        AnomalyEntry,
        EvidenceClassification,
    )

logger = logging.getLogger(__name__)

__all__ = [
    "AnalysisContext",
    "GroqProvider",
    "ProviderError",
    "ProviderRegistry",
    "RateLimiter",
    "SummarizerService",
    "SummaryResult",
    "TemplateProvider",
    "generate_summary",
]


def _build_default_registry() -> tuple[ProviderRegistry, GroqProvider]:
    """Build the default provider registry with shared rate limiter.

    Creates a single RateLimiter instance shared between the GroqProvider
    and the registry. The GroqProvider has priority 10 (highest) and the
    TemplateProvider has priority 0 (fallback).

    Returns:
        A tuple of (ProviderRegistry, GroqProvider) for initialization logging.
    """
    # Single shared rate limiter instance
    shared_rate_limiter = RateLimiter()

    # Primary provider: Groq LLM
    groq_provider = GroqProvider(rate_limiter=shared_rate_limiter)

    # Fallback provider: Template (existing logic)
    template_provider = TemplateProvider()

    # Only expose remote providers after explicit deployment opt-in.
    import os
    enabled = os.getenv("ALLOW_EXTERNAL_AI", "").strip().lower() == "true"
    registry = ProviderRegistry([groq_provider, template_provider] if enabled else [template_provider])

    return registry, groq_provider


# Build the default registry and service at module initialization
_registry, _groq_provider = _build_default_registry()
_default_service = SummarizerService(_registry)

# Log configured model and provider availability at INFO level
# NEVER log the API key value (Req 10.4, 10.5)
logger.info(
    "Summarization service initialized: model=%s, groq_available=%s, template_available=True",
    _groq_provider._model,
    _groq_provider in _registry.providers_by_priority() and _groq_provider.is_available(),
)


async def generate_summary(
    extracted_text: "str | None",
    metadata: "AnalysisMetadata",
    anomalies: "list[AnomalyEntry]",
    authenticity_score: int,
    classifications: "list[EvidenceClassification]",
    blockchain_verified: bool | None = None,
) -> SummaryResult:
    """Backward-compatible async entry point for forensic summary generation.

    Accepts the same positional arguments as the legacy
    summarizer_service.generate_summary function. Builds an AnalysisContext
    and delegates to the default SummarizerService, which selects the
    highest-priority available provider (Groq first, Template fallback).

    This function is a coroutine and integrates with the existing async
    analysis pipeline via _run_with_timeout in analysis_router.py.

    Args:
        extracted_text: OCR-extracted text content, or None.
        metadata: AnalysisMetadata from the pipeline.
        anomalies: List of detected AnomalyEntry objects.
        authenticity_score: Integer score 0-100.
        classifications: List of EvidenceClassification enums.
        blockchain_verified: Optional blockchain verification status.

    Returns:
        A SummaryResult containing the forensic summary text, provider
        identity, generation timestamp, and model metadata.
    """
    context = AnalysisContext.from_pipeline(
        extracted_text=extracted_text,
        metadata=metadata,
        anomalies=anomalies,
        authenticity_score=authenticity_score,
        classifications=classifications,
        blockchain_verified=blockchain_verified,
    )
    return await _default_service.summarize(context)
