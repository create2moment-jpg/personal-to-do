"""Pairing browsers and devices (threat model T3).

The API token (``config/api_token``) is for scripts. A browser is signed in by a **one-time
pairing code** instead: ``ppos pair`` (and ``ppos serve``) create a fresh random code, valid for
10 minutes and for one browser. A browser that opens ``/?pair=<code>`` uses the code up and is
given its own random device key as a long-lived cookie; the server remembers only hashes
(``config/pairing_codes.json``, ``config/devices.json``). So a printed link never contains the
API token, a leaked link is useless after one use or ten minutes, and each paired browser can be
listed and revoked on its own (``ppos pair --list`` / ``--revoke <id>``); ``ppos pair --reset``
signs every browser out and cancels every unused code.
"""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ppos.infrastructure.config import Settings

MAX_DEVICES = 50  # more browsers than this are refused (never evicted): revoke one first
MAX_OPEN_CODES = 20  # unused codes kept at once
CODE_TTL_SECONDS = 10 * 60  # a pairing code works once, for ten minutes
DEVICE_COOKIE_MAX_AGE = 400 * 24 * 3600  # about a year; browsers cap cookies near 400 days

_FILE_LOCK = threading.Lock()
_INSTALL_IDS: dict[Path, str] = {}
LAST_SEEN_EVERY = 600  # seconds: how often a browser's "last seen" is written


class TooManyDevicesError(Exception):
    """MAX_DEVICES browsers are paired already: pairing another would have to sign one out."""


def codes_path(settings: Settings) -> Path:
    return settings.local_data_dir / "config" / "pairing_codes.json"


def devices_path(settings: Settings) -> Path:
    return settings.local_data_dir / "config" / "devices.json"


def _write_private(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0), 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
    tmp.replace(path)


def install_id_path(settings: Settings) -> Path:
    return settings.local_data_dir / "config" / "install_id"


def install_id(settings: Settings) -> str:
    """This install's own short id (made once, kept in the data folder, the same on every port).

    It names the device cookie (``ppos_device_<id>``) and is part of its value, so two copies of
    the app on one computer (another data folder, another port) never overwrite or sign out each
    other's browsers, and a cookie made by one install is not even looked up by another."""
    path = install_id_path(settings)
    with _FILE_LOCK:
        if path in _INSTALL_IDS:
            return _INSTALL_IDS[path]
        value = ""
        with contextlib.suppress(OSError):
            value = path.read_text(encoding="utf-8").strip()
        if not re.fullmatch(r"[0-9a-f]{12}", value):
            value = secrets.token_hex(6)
            with contextlib.suppress(
                OSError
            ):  # read-only data folder: the id lives as long as this process
                _write_private(path, value + "\n")
        _INSTALL_IDS[path] = value
        return value


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def _read_rows(path: Path) -> list[dict[str, Any]]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return []
    return (
        [r for r in data if isinstance(r, dict) and "hash" in r] if isinstance(data, list) else []
    )


def new_pairing_code(settings: Settings, now: float | None = None, label: str = "") -> str:
    """A fresh one-time code (valid 10 minutes). Older unused codes stay valid until they expire.

    ``label`` is a name the user chose for the browser that will use it (see ``pair --list``)."""
    stamp = time.time() if now is None else now
    code = secrets.token_urlsafe(24)
    with _FILE_LOCK:
        rows = [r for r in _read_rows(codes_path(settings)) if float(r.get("expires", 0)) > stamp]
        rows = [
            *rows,
            {
                "hash": _hash(code),
                "expires": stamp + CODE_TTL_SECONDS,
                "label": " ".join(label.split())[:80],
            },
        ][-MAX_OPEN_CODES:]
        _write_private(codes_path(settings), json.dumps(rows) + "\n")
    stale = (
        settings.local_data_dir / "config" / "pairing_secret"
    )  # the reusable secret of older versions
    if stale.exists():
        stale.unlink(missing_ok=True)
    return code


def redeem_pairing_code(settings: Settings, code: str, now: float | None = None) -> bool:
    """Use a pairing code up: true once for a valid, unexpired code, false for anything else."""
    return redeem_pairing(settings, code, now) is not None


def redeem_pairing(settings: Settings, code: str, now: float | None = None) -> str | None:
    """Use a code up: the name given to it (maybe empty) once, ``None`` for anything else."""
    if not code or len(code) > 200:
        return None
    stamp = time.time() if now is None else now
    digest = _hash(code)
    with _FILE_LOCK:
        rows = _read_rows(codes_path(settings))
        live = [r for r in rows if float(r.get("expires", 0)) > stamp]
        hit = next((r for r in live if hmac.compare_digest(str(r["hash"]), digest)), None)
        if len(live) != len(rows) or hit is not None:
            _write_private(
                codes_path(settings), json.dumps([r for r in live if r is not hit]) + "\n"
            )
        return None if hit is None else str(hit.get("label", ""))


def open_codes(settings: Settings, now: float | None = None) -> int:
    stamp = time.time() if now is None else now
    return sum(1 for r in _read_rows(codes_path(settings)) if float(r.get("expires", 0)) > stamp)


def reset_pairing(settings: Settings) -> None:
    """Every paired browser is signed out and every unused code is cancelled."""
    with _FILE_LOCK:
        _write_private(devices_path(settings), "[]\n")
        _write_private(codes_path(settings), "[]\n")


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
        """True when ``key`` is the device key of a paired browser (and note that it was seen)."""
        if not key or len(key) > 200:
            return False
        digest = _hash(key)
        with self._lock:
            rows = self._load()
            hit = next((r for r in rows if hmac.compare_digest(str(r["hash"]), digest)), None)
            if hit is None:
                return False
            self._touch(hit)
            return True

    def _touch(self, row: dict[str, Any], now: float | None = None) -> None:
        """Remember when this browser was last here (written at most every ten minutes)."""
        stamp = time.time() if now is None else now
        try:
            seen = datetime.fromisoformat(str(row.get("last_seen", ""))).timestamp()
        except ValueError:
            seen = 0.0
        if stamp - seen < LAST_SEEN_EVERY:
            return
        when = datetime.fromtimestamp(stamp, timezone.utc).isoformat(timespec="seconds")
        row["last_seen"] = when
        try:  # re-read first: a `ppos pair --revoke` made a moment ago must not be undone
            fresh = [r for r in json.loads(self._path.read_text(encoding="utf-8")) if "hash" in r]
            for r in fresh:
                if r["hash"] == row["hash"]:
                    r["last_seen"] = when
            _write_private(self._path, json.dumps(fresh) + "\n")
            self._stamp = None
        except (OSError, ValueError, TypeError):
            pass  # "last seen" is only a convenience

    def full(self) -> bool:
        with self._lock:
            return len(self._load()) >= MAX_DEVICES

    def register(self, now: datetime | None = None, label: str = "") -> str:
        """Pair a new browser: returns its device key (shown to the browser once, as a cookie).

        Never signs another browser out to make room: at the limit it raises TooManyDevicesError."""
        key = secrets.token_urlsafe(32)
        stamp = (now or datetime.now(timezone.utc)).isoformat(timespec="seconds")
        row = {
            "id": secrets.token_hex(4),
            "hash": _hash(key),
            "paired_at": stamp,
            "label": " ".join(label.split())[:80],
        }
        with self._lock:
            rows = self._load()
            if len(rows) >= MAX_DEVICES:
                raise TooManyDevicesError
            rows = [*rows, row]
            _write_private(self._path, json.dumps(rows) + "\n")
            self._stamp = None
        return key

    def entries(self) -> list[dict[str, str]]:
        """The paired browsers (never their keys): id, when, and what they said they were."""
        with self._lock:
            return [
                {
                    "id": str(r.get("id") or _hash(str(r["hash"]))[:8]),
                    "paired_at": str(r.get("paired_at", "")),
                    "label": str(r.get("label", "")),
                    "last_seen": str(r.get("last_seen", "")),
                }
                for r in self._load()
            ]

    def revoke(self, device_id: str) -> bool:
        """Sign one browser out; false when no paired browser has that id."""
        with self._lock:
            rows = self._load()
            keep = [r for r in rows if str(r.get("id") or _hash(str(r["hash"]))[:8]) != device_id]
            if len(keep) == len(rows):
                return False
            _write_private(self._path, json.dumps(keep) + "\n")
            self._stamp = None
            return True

    def count(self) -> int:
        with self._lock:
            return len(self._load())
