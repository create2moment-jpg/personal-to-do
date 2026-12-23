"""SQLite connection management."""

from __future__ import annotations

import errno
import os
import shutil
import sqlite3
import threading
import weakref
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any


class Connection(sqlite3.Connection):
    """A plain connection that knows its file and can be weakly tracked (``close_connections``)."""

    file: Path
    watch: Callable[[str], None] | None = None  # sees each statement before it runs

    def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
        if self.watch is not None:
            self.watch(sql)
        return super().execute(sql, parameters)

    def executemany(self, sql: str, parameters: Any, /) -> sqlite3.Cursor:
        if self.watch is not None:
            self.watch(sql)
        return super().executemany(sql, parameters)


# Every open connection of this process, whichever workspace it belongs to: nothing reads it except
# ``close_connections``, which picks those of one file.
_open: weakref.WeakSet[Connection] = weakref.WeakSet()
_open_lock = threading.Lock()


def connect(path: Path | str) -> sqlite3.Connection:
    conn = sqlite3.connect(
        str(path), timeout=10, isolation_level=None, check_same_thread=False, factory=Connection
    )
    conn.file = _same_file(path)
    with _open_lock:
        _open.add(conn)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    # removed text is overwritten, not only marked as free (FAST leaves some; ON costs no more here)
    conn.execute("PRAGMA secure_delete = ON")
    if str(path) != ":memory:":
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
    return conn


# With less than this free, an I/O error of SQLite comes from the full disk: a connection needs room
# for its -shm file (32 KB and more). With more, it is another trouble (a bad disk, a lost share).
NO_ROOM = 1024 * 1024


def free_space(path: Path) -> int | None:
    """Free bytes on the disk of this path, which need not exist yet. None: not known."""
    for folder in (path, *path.parents):
        try:
            return shutil.disk_usage(folder).free
        except FileNotFoundError:
            continue
        except OSError:
            return None
    return None


def out_of_room(exc: BaseException, folders: Iterable[Path]) -> bool:
    """Is a full disk the cause of this error? ``folders``: where it may have been writing."""
    if isinstance(exc, sqlite3.Error):
        code = getattr(exc, "sqlite_errorcode", None)  # Python 3.11 and later
        text = str(exc)
        if (code is not None and code & 0xFF == 13) or "database or disk is full" in text:
            return True  # SQLITE_FULL
        if (code is not None and code & 0xFF != 10) or (code is None and "disk I/O" not in text):
            return False  # not SQLITE_IOERR
        free = (free_space(f) for f in folders)
        return any(f is not None and f < NO_ROOM for f in free)
    return isinstance(exc, OSError) and exc.errno == errno.ENOSPC


def fold_in_the_log(conn: sqlite3.Connection) -> bool:
    """Write the write-ahead log into the database file and cut it to nothing: until then the file
    still has the old text, and the log may. False when a reader is in the way; it never waits."""
    before = conn.execute("PRAGMA busy_timeout").fetchone()[0]
    conn.execute("PRAGMA busy_timeout = 0")
    try:
        return not conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0]
    except sqlite3.OperationalError:  # locked just now
        return False
    finally:
        conn.execute(f"PRAGMA busy_timeout = {before}")


def _same_file(path: Path | str) -> Path:
    return Path(os.path.realpath(path))


def close_connections(db_path: Path | str) -> int:
    """Close every connection this process still holds to this database (after a WAL checkpoint).

    A data folder cannot be renamed or deleted on Windows while SQLite has its file open, so
    the restore calls this once nothing else is running. Connections to another workspace's
    database are left alone. Returns how many were closed; a final checkpoint also folds the
    write-ahead log into the main file.
    """
    file = _same_file(db_path)
    with _open_lock:
        conns = [c for c in _open if c.file == file]
        _open.difference_update(conns)
    closed = 0
    for conn in conns:
        try:
            conn.close()
            closed += 1
        except sqlite3.Error:
            pass
    if Path(db_path).exists():
        try:
            last = sqlite3.connect(str(db_path), timeout=10)
            try:
                last.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            finally:
                last.close()
        except sqlite3.Error:
            pass
    return closed
