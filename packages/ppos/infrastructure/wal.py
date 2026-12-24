"""The write-ahead log of a database file that is about to be moved or used elsewhere.

The newest changes can be only in ``<database>-wal``. It is never removed here: it is folded into
the database by SQLite, and when SQLite could not read all of a damaged log (it stops at the first
bad part without a word, and folding empties the log) a copy of it is kept first.
"""

from __future__ import annotations

import filecmp
import shutil
import sqlite3
import struct
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

_HEADER = 32
_FRAME = 24
_MAGIC = 0x377F0682  # | 1: the check sums add up big-endian words
DAMAGED = "-wal.damaged-"


def _sum(data: bytes, order: str, start: tuple[int, int]) -> tuple[int, int]:
    """SQLite's check sum of a log (fileformat2, "the checksum algorithm")."""
    first, second = start
    words = struct.unpack(f"{order}{len(data) // 4}I", data)
    for i in range(0, len(words), 2):
        first = (first + words[i] + second) & 0xFFFFFFFF
        second = (second + words[i + 1] + first) & 0xFFFFFFFF
    return first, second


def loses_changes(log: Path) -> bool:
    """Is there a finished change in this log that SQLite will not read? A change is finished by
    a whole frame that names the size of the database (one cut short by a crash never was).
    SQLite reads up to the first bad frame. What an earlier round of the log left behind has
    other "salts" and does not count."""
    with log.open("rb") as fh:
        header = fh.read(_HEADER)
        if len(header) < _HEADER:
            return False
        magic, _, page, _, salt1, salt2, sum1, sum2 = struct.unpack(">8I", header)
        order = ">" if magic & 1 else "<"
        sound = (
            magic | 1 == _MAGIC | 1
            and 512 <= page <= 65536
            and page & (page - 1) == 0
            and _sum(header[:24], order, (0, 0)) == (sum1, sum2)
        )
        if not sound:  # nothing at all is read
            return log.stat().st_size >= _HEADER + _FRAME + 512
        running, broken = (sum1, sum2), False
        while True:
            head = fh.read(_FRAME)
            if len(head) < _FRAME:
                return False
            _, commit, one, two, check1, check2 = struct.unpack(">6I", head)
            data = fh.read(page)
            if len(data) < page:  # half written when the program died: it was never finished
                return False
            if not broken:
                if (one, two) == (salt1, salt2):
                    running = _sum(head[:8] + data, order, running)
                    broken = running != (check1, check2)
                else:
                    broken = True
            if broken and commit and (one == salt1 or two == salt2):
                return True


def keep_damaged_log(db: Path) -> str | None:
    """Before anything opens ``db``: when its log is damaged so that changes are lost, keep a copy
    of the log beside it and return the copy's name. Raises OSError when the copy cannot be made."""
    log = db.with_name(f"{db.name}-wal")
    if not db.is_file() or not log.is_file() or not loses_changes(log):
        return None
    for old in db.parent.glob(f"{db.name}{DAMAGED}*"):
        if filecmp.cmp(old, log, shallow=False):
            return old.name
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    copy = db.with_name(f"{db.name}{DAMAGED}{stamp}")
    shutil.copy2(log, copy)
    return copy.name


def fold_log(db: Path) -> None:
    """Write the log into the database file, as far as others who have it open let us. What stays
    in the log stays with the database, which is moved as a whole folder."""
    if not db.is_file() or not db.with_name(f"{db.name}-wal").exists():
        return
    try:
        with closing(sqlite3.connect(db, timeout=2)) as conn:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchall()
    except sqlite3.Error:  # damaged or busy: the log is left as it is
        pass
