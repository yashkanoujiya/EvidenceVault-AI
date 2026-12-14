"""Provider registry for the summarization system.

Manages available summary providers ordered by priority (descending).
Provides health-check reporting for monitoring provider availability.
"""

from __future__ import annotations

from app.services.summarization.base import SummaryProvider


class ProviderRegistry:
    """Registry that stores providers sorted by priority descending.

    Higher-priority providers are preferred. The registry exposes an
    ordered list for the service to iterate and a health-check method
    for monitoring.
    """

    def __init__(self, providers: list[SummaryProvider]) -> None:
        """Initialize the registry with a list of providers.

        Args:
            providers: List of summary providers to register. They will
                be stored sorted by priority descending (highest first).
        """
        self._providers = sorted(providers, key=lambda p: p.priority, reverse=True)

    def providers_by_priority(self) -> list[SummaryProvider]:
        """Return providers ordered by priority descending.

        Returns:
            A new list of providers with highest priority first.
        """
        return list(self._providers)

    def health_check(self) -> dict[str, bool]:
        """Report each provider's current availability status.

        Returns:
            A dict mapping provider name to its ``is_available()`` result.
        """
        return {p.name: p.is_available() for p in self._providers}
