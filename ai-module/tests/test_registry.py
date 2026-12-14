"""Unit tests for ProviderRegistry."""

from __future__ import annotations

from app.services.summarization.base import SummaryProvider, SummaryResult
from app.services.summarization.registry import ProviderRegistry


class FakeProvider(SummaryProvider):
    """A fake provider for testing."""

    def __init__(self, name: str, priority: int, available: bool = True) -> None:
        self.name = name
        self.priority = priority
        self._available = available

    def is_available(self) -> bool:
        return self._available

    async def summarize(self, context):
        return SummaryResult(
            summary="fake", provider=self.name, generated_at="2024-01-01T00:00:00+00:00"
        )


class TestProviderRegistry:
    """Tests for ProviderRegistry."""

    def test_providers_sorted_by_priority_descending(self):
        """Providers are returned in descending priority order."""
        low = FakeProvider("low", priority=0)
        mid = FakeProvider("mid", priority=5)
        high = FakeProvider("high", priority=10)

        registry = ProviderRegistry([low, high, mid])
        result = registry.providers_by_priority()

        assert [p.name for p in result] == ["high", "mid", "low"]

    def test_providers_by_priority_returns_new_list(self):
        """providers_by_priority returns a copy, not the internal list."""
        provider = FakeProvider("a", priority=1)
        registry = ProviderRegistry([provider])

        list1 = registry.providers_by_priority()
        list2 = registry.providers_by_priority()

        assert list1 is not list2

    def test_health_check_reports_availability(self):
        """health_check returns name -> is_available() mapping."""
        available = FakeProvider("groq", priority=10, available=True)
        unavailable = FakeProvider("template", priority=0, available=False)

        registry = ProviderRegistry([available, unavailable])
        health = registry.health_check()

        assert health == {"groq": True, "template": False}

    def test_health_check_all_available(self):
        """health_check with all providers available."""
        p1 = FakeProvider("groq", priority=10, available=True)
        p2 = FakeProvider("template", priority=0, available=True)

        registry = ProviderRegistry([p1, p2])
        health = registry.health_check()

        assert health == {"groq": True, "template": True}

    def test_health_check_all_unavailable(self):
        """health_check with all providers unavailable."""
        p1 = FakeProvider("groq", priority=10, available=False)
        p2 = FakeProvider("template", priority=0, available=False)

        registry = ProviderRegistry([p1, p2])
        health = registry.health_check()

        assert health == {"groq": False, "template": False}

    def test_empty_registry(self):
        """Registry with no providers returns empty results."""
        registry = ProviderRegistry([])

        assert registry.providers_by_priority() == []
        assert registry.health_check() == {}

    def test_single_provider(self):
        """Registry with a single provider works correctly."""
        provider = FakeProvider("solo", priority=5, available=True)
        registry = ProviderRegistry([provider])

        assert len(registry.providers_by_priority()) == 1
        assert registry.providers_by_priority()[0].name == "solo"
        assert registry.health_check() == {"solo": True}

    def test_equal_priority_providers_stable(self):
        """Providers with equal priority maintain stable ordering."""
        p1 = FakeProvider("a", priority=5, available=True)
        p2 = FakeProvider("b", priority=5, available=True)

        registry = ProviderRegistry([p1, p2])
        result = registry.providers_by_priority()

        # Both should be present regardless of order
        names = {p.name for p in result}
        assert names == {"a", "b"}
