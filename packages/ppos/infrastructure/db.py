"""SQLite connection management."""

from __future__ import annotations

import sqlite3
import threading
import weakref
from pathlib import Path


class _Connection(sqlite3.Connection):
    """A plain connection that can be weakly tracked (see ``close_all_connections``)."""


_open: weakref.WeakSet[_Connection] = weakref.WeakSet()
_open_lock = threading.Lock()


def connect(path: Path | str) -> sqlite3.Connection:
    conn = sqlite3.connect(
        str(path), timeout=10, isolation_level=None, check_same_thread=False, factory=_Connection
    )
    with _open_lock:
        _open.add(conn)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    if str(path) != ":memory:":
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
    return conn


def close_all_connections(db_path: Path | str | None = None) -> int:
    """Close every connection this process still holds (after a WAL checkpoint).

    A data folder cannot be renamed or deleted on Windows while SQLite has its file open, so
    the restore calls this once nothing else is running. Returns how many were closed; with
    ``db_path`` a final checkpoint also folds the write-ahead log into the main file.
    """
    with _open_lock:
        conns = list(_open)
        _open.clear()
    closed = 0
    for conn in conns:
        try:
            conn.close()
            closed += 1
        except sqlite3.Error:
            pass
    if db_path is not None and Path(db_path).exists():
        try:
            last = sqlite3.connect(str(db_path), timeout=10)
            try:
                last.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            finally:
                last.close()
        except sqlite3.Error:
            pass
    return closed
