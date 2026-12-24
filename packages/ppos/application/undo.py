"""A small in-memory bin of recent deletions, so the app can offer Undo."""

from __future__ import annotations

import threading
from typing import Any

from ppos.shared.clock import new_id
from ppos.shared.errors import NotFoundError

MAX_KEPT = 50


class UndoBin:
    def __init__(self) -> None:
        self._items: dict[str, Any] = {}
        self._lock = threading.Lock()

    def forget(self) -> None:
        """Drop every pending undo (after a restore: they describe data that was replaced)."""
        with self._lock:
            self._items.clear()

    def put(self, snapshot: Any) -> str:
        token = new_id()
        with self._lock:
            self._items[token] = snapshot
            while len(self._items) > MAX_KEPT:
                self._items.pop(next(iter(self._items)))
        return token

    def put_back(self, token: str, snapshot: Any) -> None:
        """An Undo that could not be done now (the lock is closed) can be asked for again."""
        with self._lock:
            self._items[token] = snapshot

    def take(self, token: str) -> Any:
        with self._lock:
            snap = self._items.pop(token, None)
        if snap is None:
            raise NotFoundError("undo", token)  # expired, used, or the app restarted
        return snap
