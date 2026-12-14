"""Sliding-window rate limiter for Groq API free-tier quota.

Implements a process-local deque-based sliding 60-second window that
tracks request timestamps and enforces the 30 requests/minute cap.

The ``now`` parameter on public methods is injectable so tests can drive
the window deterministically without depending on real wall-clock time.
"""

from __future__ import annotations

import time
from collections import deque


class RateLimiter:
    """Process-local sliding-window rate limiter.

    Tracks request timestamps in a deque and evicts entries older than
    the configured window. Reports rate-limited when the active count
    reaches the configured maximum.

    Args:
        max_requests: Maximum number of requests allowed within the window.
            Defaults to 30 (Groq free-tier limit).
        window_seconds: Size of the sliding window in seconds. Defaults to 60.
    """

    def __init__(self, max_requests: int = 30, window_seconds: int = 60) -> None:
        self._max = max_requests
        self._window = window_seconds
        self._timestamps: deque[float] = deque()

    def _evict_expired(self, now: float) -> None:
        """Remove timestamps that have fallen outside the sliding window.

        Args:
            now: The current monotonic time reference point.
        """
        while self._timestamps and now - self._timestamps[0] >= self._window:
            self._timestamps.popleft()

    def is_rate_limited(self, now: float | None = None) -> bool:
        """Check whether the rate limit has been reached.

        Args:
            now: Optional injectable monotonic time. Defaults to
                ``time.monotonic()`` if not provided.

        Returns:
            True if the number of requests in the current window is
            greater than or equal to the configured maximum.
        """
        now = now if now is not None else time.monotonic()
        self._evict_expired(now)
        return len(self._timestamps) >= self._max

    def record_request(self, now: float | None = None) -> None:
        """Record a new request timestamp in the sliding window.

        Args:
            now: Optional injectable monotonic time. Defaults to
                ``time.monotonic()`` if not provided.
        """
        now = now if now is not None else time.monotonic()
        self._evict_expired(now)
        self._timestamps.append(now)

    def current_count(self, now: float | None = None) -> int:
        """Return the number of requests within the current sliding window.

        Args:
            now: Optional injectable monotonic time. Defaults to
                ``time.monotonic()`` if not provided.

        Returns:
            Count of active (non-expired) request timestamps.
        """
        now = now if now is not None else time.monotonic()
        self._evict_expired(now)
        return len(self._timestamps)
