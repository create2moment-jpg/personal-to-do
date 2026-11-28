"""Storage for the lock's wrapped keys (one row)."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime

from ppos.domain.locks import LockKeys


class SqliteLockKeyRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def get(self) -> LockKeys | None:
        r = self._c.execute("SELECT * FROM lock_keys WHERE id = 1").fetchone()
        if r is None:
            return None
        return LockKeys(
            kdf=json.loads(r["kdf"]),
            salt=bytes(r["salt"]),
            wrapped=bytes(r["wrapped"]),
            recovery_salt=bytes(r["recovery_salt"]),
            recovery_wrapped=bytes(r["recovery_wrapped"]),
            idle_minutes=int(r["idle_minutes"]),
            created_at=datetime.fromisoformat(r["created_at"]),
            changed_at=datetime.fromisoformat(r["changed_at"]),
        )

    def put(self, k: LockKeys) -> None:
        self._c.execute(
            "INSERT INTO lock_keys (id, kdf, salt, wrapped, recovery_salt, recovery_wrapped,"
            " idle_minutes, created_at, changed_at) VALUES (1,?,?,?,?,?,?,?,?)"
            " ON CONFLICT (id) DO UPDATE SET kdf=excluded.kdf, salt=excluded.salt,"
            " wrapped=excluded.wrapped, recovery_salt=excluded.recovery_salt,"
            " recovery_wrapped=excluded.recovery_wrapped, idle_minutes=excluded.idle_minutes,"
            " changed_at=excluded.changed_at",
            (json.dumps(k.kdf), k.salt, k.wrapped, k.recovery_salt, k.recovery_wrapped,
             k.idle_minutes, k.created_at.isoformat(), k.changed_at.isoformat()),
        )  # fmt: skip
