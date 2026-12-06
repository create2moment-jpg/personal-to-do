"""Pairing browsers and devices (threat model T3).

The API token (``config/api_token``) is for scripts. Opening the app from another
machine uses a *separate* pairing secret instead (``config/pairing_secret``): a
browser that opens ``/?pair=<secret>`` is given its own random device key as a
long-lived cookie, and the server remembers only a hash of it
(``config/devices.json``). So a printed link never contains the API token, and
``ppos pair --reset`` can revoke every paired browser at once by replacing the
secret and emptying that list.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ppos.infrastructure.config import Settings

MAX_DEVICES = 50  # the oldest pairings fall off beyond this
DEVICE_COOKIE_MAX_AGE = 400 * 24 * 3600  # about a year; browsers cap cookies near 400 days


def secret_path(settings: Settings) -> Path:
    return settings.local_data_dir / "config" / "pairing_secret"


def devices_path(settings: Settings) -> Path:
    return settings.local_data_dir / "config" / "devices.json"


def _write_private(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0), 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
    tmp.replace(path)


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def pairing_secret(settings: Settings) -> str:
    """The code a browser needs to pair (random, stored in the data folder)."""
    path = secret_path(settings)
    if path.exists():
        value = path.read_text(encoding="utf-8").strip()
        if len(value) >= 24:
            return value
    value = secrets.token_urlsafe(24)
    _write_private(path, value + "\n")
    return value


def reset_pairing(settings: Settings) -> str:
    """New pairing secret; every paired browser is signed out."""
    value = secrets.token_urlsafe(24)
    _write_private(secret_path(settings), value + "\n")
    _write_private(devices_path(settings), "[]\n")
    return value


class Devices:
    """The paired browsers: hashes of their device keys, re-read when the file changes."""

    def __init__(self, settings: Settings) -> None:
        self._path = devices_path(settings)
        self._lock = threading.Lock()
        self._stamp: tuple[int, int] | None = None
        self._rows: list[dict[str, Any]] = []

    def _load(self) -> list[dict[str, Any]]:
        try:
            st = self._path.stat()
        except OSError:
            self._stamp, self._rows = None, []
            return self._rows
        stamp = (st.st_mtime_ns, st.st_size)
        if stamp != self._stamp:
            try:
                data = json.loads(self._path.read_text(encoding="utf-8"))
                self._rows = [r for r in data if isinstance(r, dict) and "hash" in r]
            except (OSError, ValueError, TypeError):
                self._rows = []
            self._stamp = stamp
        return self._rows

    def check(self, key: str) -> bool:
        """True when ``key`` is the device key of a paired browser."""
        if not key or len(key) > 200:
            return False
        digest = _hash(key)
        with self._lock:
            rows = self._load()
            return any(hmac.compare_digest(str(r["hash"]), digest) for r in rows)

    def register(self, now: datetime | None = None) -> str:
        """Pair a new browser: returns its device key (shown to the browser once, as a cookie)."""
        key = secrets.token_urlsafe(32)
        stamp = (now or datetime.now(timezone.utc)).isoformat(timespec="seconds")
        with self._lock:
            rows = [*self._load(), {"hash": _hash(key), "paired_at": stamp}][-MAX_DEVICES:]
            _write_private(self._path, json.dumps(rows) + "\n")
            self._stamp = None
        return key

    def count(self) -> int:
        with self._lock:
            return len(self._load())
