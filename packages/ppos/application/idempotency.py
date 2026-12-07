"""A short-lived memory of create requests, so a retry never makes a second copy.

A client that lost the answer to a POST sends it again with the same key; the server returns what
the first request made (while it still exists) instead of creating another one. The memory is in
process and only lasts ``WINDOW_SECONDS``: it guards retries, not long-term identity.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable

WINDOW_SECONDS = 15 * 60
MAX_KEYS = 2000
MAX_TITLE = 300  # the longest title any page may have (the API refuses more)


def fit_title(base: str, suffix: str, limit: int = MAX_TITLE) -> str:
    """``base + suffix`` within ``limit`` characters: the base is cut, never the label."""
    room = max(limit - len(suffix), 1)
    if len(base) > room:
        base = base[: max(room - 1, 1)].rstrip() + "…"
    return base + suffix


class RecentCreates:
    def __init__(self, now: Callable[[], float] = time.monotonic) -> None:
        self._now = now
        self._seen: dict[str, tuple[float, str]] = {}
        self._lock = threading.Lock()

    def get(self, key: str | None) -> str | None:
        if not key:
            return None
        with self._lock:
            hit = self._seen.get(key)
            if hit and self._now() - hit[0] <= WINDOW_SECONDS:
                return hit[1]
            self._seen.pop(key, None)
            return None

    def remember(self, key: str | None, entity_id: str) -> None:
        if not key:
            return
        with self._lock:
            now = self._now()
            if len(self._seen) >= MAX_KEYS:
                self._seen = {k: v for k, v in self._seen.items() if now - v[0] <= WINDOW_SECONDS}
                while len(self._seen) >= MAX_KEYS:
                    self._seen.pop(next(iter(self._seen)))
            self._seen[key] = (now, entity_id)
