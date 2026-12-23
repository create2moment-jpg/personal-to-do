"""A short-lived memory of create requests, so a retry never makes a second copy.

A client that lost the answer to a POST sends it again with the same key; the server returns what
the first request made (while it still exists) instead of creating another one. The memory is in
process and only lasts ``WINDOW_SECONDS``: it guards retries, not long-term identity.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass

WINDOW_SECONDS = 15 * 60
MAX_KEYS = 2000
MAX_TITLE = 300  # the longest title any page may have (the API refuses more)


def _joins_previous(text: str, i: int) -> bool:
    """True when ``text[i]`` belongs to the character before it (a combining mark, a joiner, a
    skin tone, the second half of a flag): cutting there would leave half an emoji."""
    c = text[i]
    cp = ord(c)
    if c in ("\u200d", "\ufe0f", "\ufe0e", "\u20e3") or 0x1F3FB <= cp <= 0x1F3FF:
        return True
    if unicodedata.category(c) in ("Mn", "Me", "Mc"):
        return True
    if i > 0 and text[i - 1] == "\u200d":
        return True
    if 0x1F1E6 <= cp <= 0x1F1FF:  # a flag is two regional indicators: do not cut between them
        run = 0
        j = i - 1
        while j >= 0 and 0x1F1E6 <= ord(text[j]) <= 0x1F1FF:
            run += 1
            j -= 1
        return run % 2 == 1
    return False


def cut_graphemes(text: str, limit: int) -> str:
    """The first ``limit`` characters of ``text``, cut by character (never inside an emoji or an
    accented letter)."""
    if len(text) <= limit:
        return text
    cut = max(limit, 0)
    while cut > 0 and cut < len(text) and _joins_previous(text, cut):
        cut -= 1
    return text[:cut]


def fit_title(base: str, suffix: str, limit: int = MAX_TITLE) -> str:
    """``base + suffix`` within ``limit`` characters: the base is cut (by character, never inside an
    emoji), never the label."""
    room = max(limit - len(suffix), 1)
    if len(base) > room:
        base = cut_graphemes(base, max(room - 1, 1)).rstrip() + "…"
    return base + suffix


def made_id(what: str, key: str | None) -> str | None:
    """The id of what a request makes, from its key: the same request sent again finds it, however
    much later (what is made from a board has its ids this way too)."""
    if not key:
        return None
    return _hash(what, key)


@dataclass(frozen=True)
class Request:
    """One quick add: its id comes from the key, and what was asked for is noted in the history with
    it. So a repeat is known after a restart too, and also when what it made was deleted since."""

    id: str
    print: str

    @classmethod
    def of(cls, what: str, key: str | None, *contents: object) -> Request | None:
        made = made_id(what, key)
        return cls(made, _hash(key, *contents)) if made else None

    @property
    def details(self) -> dict[str, str]:
        return {"request": self.id, "print": self.print}


def _hash(*parts: object) -> str:
    return hashlib.sha256(json.dumps(parts, default=str).encode()).hexdigest()[:32]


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
