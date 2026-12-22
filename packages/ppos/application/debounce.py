"""Collect "this changed" signals and act once things are quiet (never on the caller's thread)."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable


class Debouncer:
    """Runs ``act(keys)`` once no key was touched for ``quiet`` seconds, or ``longest`` seconds
    after the first one when changes keep coming. ``touch`` only takes a lock: it is cheap
    enough to call after every save. ``act`` runs on a timer thread, so it should only hand the
    work to a job runner."""

    def __init__(self, act: Callable[[set[str]], None], quiet: float, longest: float) -> None:
        self._act = act
        self.quiet = quiet
        self.longest = longest
        self._lock = threading.Lock()
        self._keys: set[str] = set()
        self._first = self._last = 0.0
        self._timer: threading.Timer | None = None

    def touch(self, key: str) -> None:
        now = time.monotonic()
        with self._lock:
            if not self._keys:
                self._first = now
            self._keys.add(key)
            self._last = now
            if self._timer is None:
                self._arm(self.quiet)

    def _arm(self, delay: float) -> None:
        self._timer = threading.Timer(max(0.01, delay), self._fire)
        self._timer.daemon = True
        self._timer.start()

    def _fire(self) -> None:
        now = time.monotonic()
        with self._lock:
            self._timer = None
            if not self._keys:
                return
            due = min(self._last + self.quiet, self._first + self.longest)
            if now < due:
                self._arm(due - now)
                return
        self.flush()

    def flush(self) -> None:
        """Act on what is waiting now."""
        with self._lock:
            keys, self._keys = self._keys, set()
        if keys:
            self._act(keys)

    def clear(self) -> None:
        with self._lock:
            self._keys = set()
