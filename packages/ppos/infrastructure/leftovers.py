"""What was locked or deleted for good must not stay readable in the free parts of the database.

SQLite only marks removed text as free space. ``db.connect`` turns on ``secure_delete``, so from
then on it is overwritten with zeros. The search index keeps removed words of its own until its
parts are merged (``UnitOfWork.wipe`` does that). A database written before this is cleaned once, as
a whole: ``clean``, run in the background by ``LeftoverCleaner``.
"""

from __future__ import annotations

import logging
import shutil
import sqlite3
import tempfile
import threading
from collections.abc import Callable
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

from ppos.infrastructure.db import connect, fold_in_the_log, using
from ppos.infrastructure.old_titles import any_left, forget_all

log = logging.getLogger("ppos.leftovers")

MERGE_SEARCH_INDEX = "INSERT INTO search_index(search_index) VALUES ('optimize')"
# ``PRAGMA user_version``: inside the database, so a backup, a restore and a moved folder keep it.
CLEAN = 1
# In the audit log, before each try: a restored older database has none, and is cleaned at once.
_TRY = ("database", "database", "clean_up")
RETRY_AFTER = timedelta(days=1)


def mark_clean(conn: sqlite3.Connection) -> None:
    conn.execute(f"PRAGMA user_version = {CLEAN}")


def needs_cleaning(conn: sqlite3.Connection) -> bool:
    """Something was locked, and parts of this file may be older than ``secure_delete``."""
    if conn.execute("PRAGMA user_version").fetchone()[0] >= CLEAN:
        return False
    return bool(
        conn.execute(
            "SELECT EXISTS (SELECT 1 FROM audit_log"
            " WHERE action = 'lock' AND entity_type IN ('note', 'board'))"
        ).fetchone()[0]
    )


def forget_old_titles(conn: sqlite3.Connection) -> None:
    """What locked things were called before, in the history. No mark for it: it is looked up each
    time, and there is nothing left to find after the first."""
    if not any_left(conn):
        return
    conn.execute("PRAGMA secure_delete = ON")
    conn.execute("BEGIN IMMEDIATE")
    try:
        forget_all(conn)
        conn.execute(MERGE_SEARCH_INDEX)
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise


def clean(conn: sqlite3.Connection) -> None:
    """Write the whole database anew, without its free space. Killed in here, SQLite goes back to
    the file as it was, and it runs again next time: the mark comes last."""
    conn.execute("PRAGMA secure_delete = ON")
    conn.execute(MERGE_SEARCH_INDEX)  # first: VACUUM copies the index as it is, old words included
    conn.execute("VACUUM")
    mark_clean(conn)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _size(path: Path) -> int:
    return path.stat().st_size if path.exists() else 0


class LeftoverCleaner:
    """Runs ``clean`` once for a database that needs it, on its own thread. Whatever stops it (no
    space, a busy database, a failed backup) is logged, and the next start or lock tries again. Once
    a backup was made for it, only a day later: each try makes a new one. Old titles in the history
    do not wait for any of that: they are a few rows, and no backup holds them."""

    def __init__(
        self,
        db_path: Path,
        backup: Callable[[], object],
        last_backup: Callable[[], datetime | None],
        space_for_backup: Callable[[], int],
        folders: Callable[[], list[Path]],
        write_later: Callable[[Callable[[], None]], None],
        alone: Callable[[Callable[[], None]], None],
    ) -> None:
        self._db = db_path
        self._backup = backup  # a normal backup, as before a migration
        self._last_backup = last_backup  # when the newest one for this was made
        self._space_for_backup = space_for_backup
        self._folders = folders  # where the backup and the database are written
        self._write_later = write_later  # a restore waits for it, and it waits for a restore
        self._alone = alone  # saves wait for it, however long it takes
        self._running = threading.Lock()

    def start(self) -> threading.Thread | None:
        """Never waits, never raises. None: nothing to do, or it is running already."""
        if not self._running.acquire(blocking=False):
            return None
        started = False
        try:
            with using(self._db):
                wanted = self._history_waits() or self._needed()
            if wanted:
                thread = threading.Thread(target=self._run, name="ppos-leftovers", daemon=True)
                thread.start()
                started = True
                return thread
        except Exception:
            log.warning("could not look for leftovers of locked text", exc_info=True)
        finally:
            if not started:
                self._running.release()
        return None

    def _needed(self) -> bool:
        with closing(connect(self._db)) as conn:
            return needs_cleaning(conn) and not self._tried_today(conn)

    def _history_waits(self) -> bool:
        with closing(connect(self._db)) as conn:
            return any_left(conn)

    def _forget(self) -> None:
        with closing(connect(self._db)) as conn:
            forget_old_titles(conn)
            fold_in_the_log(conn)

    def _tried_today(self, conn: sqlite3.Connection) -> bool:
        """It failed after its backup. The backup is not used for another try: the data may have
        changed since."""
        row = conn.execute(
            "SELECT max(at) FROM audit_log WHERE entity_type = ? AND entity_id = ? AND action = ?",
            _TRY,
        ).fetchone()
        made = self._last_backup()
        if row[0] is None or made is None:
            return False
        tried = datetime.fromisoformat(row[0])
        # a minute of grace: the times come from two clocks (some file systems round)
        return made > tried - timedelta(minutes=1) and _now() - tried < RETRY_AFTER

    def _note_the_try(self) -> None:
        with closing(connect(self._db)) as conn:
            conn.execute(
                "INSERT INTO audit_log (at, actor, entity_type, entity_id, action, details)"
                " VALUES (?, 'system', ?, ?, ?, '{}')",
                (_now().isoformat(), *_TRY),
            )

    def _run(self) -> None:
        try:
            self._write_later(self._try)
        except Exception:
            log.warning("leftovers of locked text stay until the next try", exc_info=True)
        finally:
            self._running.release()

    def _try(self) -> None:
        if self._history_waits():
            self._alone(self._forget)
        if not self._needed():
            return
        if not self._has_space():
            log.warning("leftovers of locked text stay for now: not enough free disk space")
            return
        self._note_the_try()  # when even this cannot be written, no backup is made
        self._backup()
        self._alone(self._clean)
        log.info("removed what was left of locked text in the database file")

    def _clean(self) -> None:
        with closing(connect(self._db)) as conn:
            clean(conn)

    def _has_space(self) -> bool:
        """VACUUM needs the database twice more: a temporary copy, and the write-ahead log."""
        db = _size(self._db) + _size(Path(f"{self._db}-wal"))
        need = 2 * db + self._space_for_backup()
        if shutil.disk_usage(tempfile.gettempdir()).free < db:
            return False
        return all(shutil.disk_usage(f).free >= need for f in self._folders() if f.is_dir())
