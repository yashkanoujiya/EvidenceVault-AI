"""Base interfaces and shared types for the summarization provider system.

Defines the abstract provider contract, the result dataclass, and a
common error type used across all providers.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.services.summarization.context import AnalysisContext


class ProviderError(Exception):
    """Raised by a provider when it cannot produce a summary.

    Attributes:
        provider: Name of the provider that failed (e.g. "groq", "template").
        reason: Short machine-readable reason for the failure.
    """

    def __init__(self, provider: str, reason: str) -> None:
        self.provider = provider
        self.reason = reason
        super().__init__(f"{provider} provider failed: {reason}")


@dataclass
class SummaryResult:
    """Result of a successful summary generation.

    Attributes:
        summary: Non-empty forensic summary text.
        provider: Identifier of the provider that generated the summary
            ("groq" or "template").
        generated_at: ISO-8601 UTC timestamp of when the summary was created.
        model: Model identifier when provider is "groq"; None for template.
    """

    summary: str
    provider: str
    generated_at: str
    model: str | None = None


class SummaryProvider(ABC):
    """Abstract base class for summary providers.

    All providers must declare a ``name`` and ``priority`` and implement
    ``is_available()`` and ``summarize()``.  Higher priority means the
    provider is preferred when multiple are available.
    """

    name: str
    priority: int

    @abstractmethod
    def is_available(self) -> bool:
        """Whether this provider can currently service a request."""

    @abstractmethod
    async def summarize(self, context: "AnalysisContext") -> SummaryResult:
        """Produce a forensic summary from structured analysis data.

        Args:
            context: Structured analysis context containing only
                whitelisted fields (never raw files or binary data).

        Returns:
            A SummaryResult with a non-empty summary string.

        Raises:
            ProviderError: If the provider cannot produce a valid summary.
        """


def _now_iso() -> str:
    """Return the current UTC time as an ISO-8601 string."""
    return datetime.now(timezone.utc).isoformat()
