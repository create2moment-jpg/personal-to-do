"""Pairing browsers and devices (threat model T3).

The API token (``config/api_token``) is for scripts. A browser is signed in by a **one-time
pairing code** instead: ``ppos pair`` (and ``ppos serve``) create a fresh random code, valid for
10 minutes and for one browser. A browser that opens ``/?pair=<code>`` uses the code up and is
given its own random device key as a long-lived cookie; the server remembers only hashes
(``config/pairing_codes.json``, ``config/devices.json``). So a printed link never contains the
API token, a leaked link is useless after one use or ten minutes, and each paired browser can be
listed and revoked on its own (``ppos pair --list`` / ``--revoke <id>``); ``ppos pair --reset``
signs every browser out and cancels every unused code.

**Bind secret (NM3).** Cookies are sent to every port of ``127.0.0.1``, so a server on another port
could capture and replay the device cookie. Pairing therefore also makes a second, per-device
secret, the *bind secret*: it travels to the page in the URL **fragment** of the redirect (never
sent to any server), lives in the page's ``localStorage`` (isolated per origin, port included) and
goes with every API call as ``X-PPOS-Bind``. The server keeps only its SHA-256 hash in the device
row. A cookie without the matching header is not enough. The same hash derives the key of the
short-lived signed URLs used for images and downloads (which cannot carry a header).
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
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ppos.infrastructure.config import Settings

MAX_DEVICES = 50  # more browsers than this are refused (never evicted): revoke one first
MAX_OPEN_CODES = 20  # unused codes kept at once
CODE_TTL_SECONDS = 10 * 60  # a pairing code works once, for ten minutes
DEVICE_COOKIE_MAX_AGE = 400 * 24 * 3600  # about a year; browsers cap cookies near 400 days

_FILE_LOCK = threading.Lock()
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
    other's browsers, and a cookie made by one install is not even looked up by another.
    It also says to an open page which data folder answers (``X-PPOS-Data``).
    The running app asks once and keeps it with its workspace."""
    path = install_id_path(settings)
    with _FILE_LOCK:
        value = ""
        with contextlib.suppress(OSError):
            value = path.read_text(encoding="utf-8").strip()
        if not _ID.fullmatch(value):
            value = secrets.token_hex(6)
            with contextlib.suppress(
                OSError
            ):  # read-only data folder: the id lives as long as the caller keeps it
                value = _first_id(path, value)
        return value


_ID = re.compile(r"[0-9a-f]{12}")


def _first_id(path: Path, value: str) -> str:
    """Write the id unless another process was first: then theirs. It appears whole."""
    mine = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    _write_private(mine, value + "\n")
    try:
        os.link(mine, path)  # fails when it is there
    except FileExistsError:
        theirs = path.read_text(encoding="utf-8", errors="replace").strip()
        if _ID.fullmatch(theirs):
            return theirs
        mine.replace(path)  # there, but no id
    except OSError:  # a disk without links
        mine.replace(path)
    finally:
        mine.unlink(missing_ok=True)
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


_CSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_]")


def clean_label(label: str) -> str:
    """A browser's name as shown by ``pair --list``.

    Control and format characters (ANSI escapes included) are removed, whitespace is collapsed,
    and at most 80 characters are kept."""
    label = _CSI.sub("", label)  # a whole escape sequence goes, not just its ESC byte
    kept = "".join(
        " " if ch.isspace() else ch
        for ch in label
        if ch.isspace() or unicodedata.category(ch)[0] != "C"
    )
    return " ".join(kept.split())[:80]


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
                "label": clean_label(label),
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


SIGNED_URL_TTL = 300  # seconds a signed image / download URL lives


def new_bind_secret() -> str:
    return secrets.token_urlsafe(32)


def _sign_key(bind_hash: str) -> bytes:
    """The key of one device's signed URLs, derived from the stored hash of its bind secret
    (so a new or revoked bind secret invalidates every URL signed before)."""
    return hmac.new(b"ppos-signed-url-v1", bind_hash.encode("utf-8"), hashlib.sha256).digest()


def _url_mac(bind_hash: str, device_id: str, path: str, expires: int) -> str:
    msg = f"GET\n{device_id}\n{path}\n{expires}".encode()
    return hmac.new(_sign_key(bind_hash), msg, hashlib.sha256).hexdigest()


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
        return self.lookup(key) is not None

    def lookup(self, key: str) -> dict[str, Any] | None:
        """The (copied) device row of a paired browser's key, noting that it was seen."""
        if not key or len(key) > 200:
            return None
        digest = _hash(key)
        with self._lock:
            rows = self._load()
            hit = next((r for r in rows if hmac.compare_digest(str(r["hash"]), digest)), None)
            if hit is None:
                return None
            self._touch(hit)
            return dict(hit)

    @staticmethod
    def row_id(row: dict[str, Any]) -> str:
        return str(row.get("id") or _hash(str(row["hash"]))[:8])

    @staticmethod
    def bind_ok(row: dict[str, Any], secret: str) -> bool:
        """True when ``secret`` is this device's bind secret (``X-PPOS-Bind``)."""
        stored = str(row.get("bind_hash", ""))
        if not stored or not secret or len(secret) > 200:
            return False
        return hmac.compare_digest(stored, _hash(secret))

    @staticmethod
    def sign(row: dict[str, Any], path: str, now: float | None = None) -> tuple[str, int] | None:
        """A signature for ``GET <path>``, valid SIGNED_URL_TTL seconds (None: no bind secret)."""
        stored = str(row.get("bind_hash", ""))
        if not stored:
            return None
        expires = int((time.time() if now is None else now) + SIGNED_URL_TTL)
        return _url_mac(stored, Devices.row_id(row), path, expires), expires

    def get(self, device_id: str) -> dict[str, Any] | None:
        with self._lock:
            hit = next((r for r in self._load() if self.row_id(r) == device_id), None)
            return dict(hit) if hit else None

    def verify_signature(
        self, device_id: str, path: str, expires: str, mac: str, now: float | None = None
    ) -> bool:
        """A signed URL: right device, right path, not expired, untampered."""
        try:
            exp = int(expires)
        except ValueError:
            return False
        stamp = time.time() if now is None else now
        if exp < stamp or exp > stamp + SIGNED_URL_TTL + 5:
            return False
        row = self.get(device_id)
        stored = str(row.get("bind_hash", "")) if row else ""
        if not row or not stored or len(mac) > 128:
            return False
        return hmac.compare_digest(_url_mac(stored, device_id, path, exp), mac)

    def set_bind(self, key: str, *, only_if_unbound: bool = False) -> str | None:
        """Give the device of ``key`` a new bind secret (returned once; only its hash is kept).

        ``only_if_unbound``: the one-time migration of a browser paired before bind secrets
        existed; refused (None) for a device that has one already."""
        digest = _hash(key)
        with self._lock:
            try:
                fresh = [
                    r for r in json.loads(self._path.read_text(encoding="utf-8")) if "hash" in r
                ]
            except (OSError, ValueError, TypeError):
                return None
            row = next((r for r in fresh if hmac.compare_digest(str(r["hash"]), digest)), None)
            if row is None or (only_if_unbound and row.get("bind_hash")):
                return None
            secret = new_bind_secret()
            row["bind_hash"] = _hash(secret)
            _write_private(self._path, json.dumps(fresh) + "\n")
            self._stamp = None
            return secret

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

    def register_bound(self, now: datetime | None = None, label: str = "") -> tuple[str, str]:
        """Pair a new browser with its bind secret: ``(device key, bind secret)``, both shown to
        the browser once (as a cookie, and in the URL fragment of the redirect)."""
        bind = new_bind_secret()
        return self.register(now, label, bind_hash=_hash(bind)), bind

    def register(self, now: datetime | None = None, label: str = "", bind_hash: str = "") -> str:
        """Pair a new browser: returns its device key (shown to the browser once, as a cookie).

        Without ``bind_hash`` the device has no bind secret yet (like one paired by an older
        version). Never signs another browser out to make room: at the limit it raises
        TooManyDevicesError."""
        key = secrets.token_urlsafe(32)
        stamp = (now or datetime.now(timezone.utc)).isoformat(timespec="seconds")
        row = {
            "id": secrets.token_hex(4),
            "hash": _hash(key),
            "paired_at": stamp,
            "label": clean_label(label),
        }
        if bind_hash:
            row["bind_hash"] = bind_hash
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
                    "bound": "yes" if r.get("bind_hash") else "no",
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
