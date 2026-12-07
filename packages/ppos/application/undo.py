"""A small in-memory bin of recent deletions, so the app can offer Undo."""

from __future__ import annotations

import threading
import weakref
from typing import Any, ClassVar

from ppos.shared.clock import new_id
from ppos.shared.errors import NotFoundError

MAX_KEPT = 50


class UndoBin:
    _all: ClassVar[weakref.WeakSet[UndoBin]] = weakref.WeakSet()

    def __init__(self) -> None:
        self._items: dict[str, Any] = {}
        self._lock = threading.Lock()
        UndoBin._all.add(self)

    @classmethod
    def forget_all(cls) -> None:
        """Drop every pending undo (after a restore: they describe data that was replaced)."""
        for b in list(cls._all):
            with b._lock:
                b._items.clear()

    def put(self, snapshot: Any) -> str:
        token = new_id()
        with self._lock:
            self._items[token] = snapshot
            while len(self._items) > MAX_KEPT:
                self._items.pop(next(iter(self._items)))
        return token

    def take(self, token: str) -> Any:
        with self._lock:
            snap = self._items.pop(token, None)
        if snap is None:
            raise NotFoundError("undo", token)  # expired, used, or the app restarted
        return snap
