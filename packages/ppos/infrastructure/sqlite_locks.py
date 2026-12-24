"""Storage for the lock's wrapped keys (one row)."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from typing import Any

from ppos.domain.locks import LockKeys


def _read_kdf(raw: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    """The settings for the password and for the recovery key.

    ``{"password": {...}, "recovery": {...}}``, or the older ``{"n":..,"r":..,"p":..}`` for both.
    Damaged text gives empty settings: the app still starts, and unlocking says what is wrong.
    """
    try:
        data = json.loads(raw)
    except (TypeError, ValueError, RecursionError):
        return {}, {}
    if not isinstance(data, dict):
        return {}, {}
    if "password" not in data and "recovery" not in data:
        return data, dict(data)
    slots = [data.get(name) for name in ("password", "recovery")]
    password, recovery = (s if isinstance(s, dict) else {} for s in slots)
    return password, recovery


def _blob(value: Any) -> bytes:
    return bytes(value) if isinstance(value, bytes | memoryview) else b""


class SqliteLockKeyRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn
        self.checked: bytes | None = None  # see the port

    def get(self) -> LockKeys | None:
        r = self._c.execute("SELECT * FROM lock_keys WHERE id = 1").fetchone()
        if r is None:
            return None
        kdf, recovery_kdf = _read_kdf(r["kdf"])
        return LockKeys(
            kdf=kdf,
            recovery_kdf=recovery_kdf,
            salt=_blob(r["salt"]),
            wrapped=_blob(r["wrapped"]),
            recovery_salt=_blob(r["recovery_salt"]),
            recovery_wrapped=_blob(r["recovery_wrapped"]),
            idle_minutes=int(r["idle_minutes"]),
            created_at=datetime.fromisoformat(r["created_at"]),
            changed_at=datetime.fromisoformat(r["changed_at"]),
        )

    def put(self, k: LockKeys) -> None:
        self.checked = None
        self._c.execute(
            "INSERT INTO lock_keys (id, kdf, salt, wrapped, recovery_salt, recovery_wrapped,"
            " idle_minutes, created_at, changed_at) VALUES (1,?,?,?,?,?,?,?,?)"
            " ON CONFLICT (id) DO UPDATE SET kdf=excluded.kdf, salt=excluded.salt,"
            " wrapped=excluded.wrapped, recovery_salt=excluded.recovery_salt,"
            " recovery_wrapped=excluded.recovery_wrapped, idle_minutes=excluded.idle_minutes,"
            " changed_at=excluded.changed_at",
            (json.dumps({"password": k.kdf, "recovery": k.recovery_kdf}), k.salt, k.wrapped, k.recovery_salt, k.recovery_wrapped,
             k.idle_minutes, k.created_at.isoformat(), k.changed_at.isoformat()),
        )  # fmt: skip

    def set_idle_minutes(self, minutes: int) -> None:
        self._c.execute("UPDATE lock_keys SET idle_minutes = ? WHERE id = 1", (minutes,))
