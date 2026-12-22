"""Wrong attempts at the vault, kept over a restart of the app (docs/specs/vault.md, section 4).

Two numbers in a small file: how many, and until when to wait. Only a brake: whatever is wrong with
the file, the vault can be opened.
"""

from __future__ import annotations

import contextlib
import json
import os
import time
from collections.abc import Callable
from pathlib import Path


class AttemptFile:
    """Implements ``ports.VaultAttempts``. Uses the time of day: it goes on while the app is
    closed. The service limits the wait, so a clock set back cannot make it longer than usual."""

    def __init__(self, path: Path, wall: Callable[[], float] = time.time) -> None:
        self._path = path
        self._wall = wall

    def load(self) -> tuple[int, float]:
        with contextlib.suppress(OSError, ValueError, TypeError, KeyError, RecursionError):
            data = json.loads(self._path.read_text(encoding="ascii"))
            fails, until = data["wrong"], data["until"]
            if type(fails) is int and type(until) is int and fails >= 0 and 0 <= until < 2**53:
                return fails, max(0.0, until - self._wall())
        return 0, 0.0

    def save(self, fails: int, seconds: float) -> None:
        with contextlib.suppress(OSError):
            if not fails:
                self._path.unlink(missing_ok=True)
                return
            self._path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._path.with_name(f"{self._path.name}.tmp")
            until = int(self._wall() + seconds) + 1 if seconds else 0
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="ascii") as fh:
                json.dump({"wrong": fails, "until": until}, fh)
            tmp.replace(self._path)
