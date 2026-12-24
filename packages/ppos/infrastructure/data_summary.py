"""How much is in a database, for the question before it is replaced: numbers and times only,
never a title."""

from __future__ import annotations

import sqlite3
from contextlib import closing
from datetime import datetime
from pathlib import Path


def _when(value: str | None) -> str:
    if not value:
        return "none"
    try:
        return datetime.fromisoformat(value).astimezone().strftime("%Y-%m-%d %H:%M")
    except ValueError:
        return str(value)


def data_summary(db: Path) -> list[str]:
    """One line each for notes, boards and tasks. Read-only: the database is not changed."""
    if not db.is_file():
        return ["no database"]
    lines = []
    try:
        uri = f"{db.resolve().as_uri()}?mode=ro"
        with closing(sqlite3.connect(uri, uri=True, timeout=5)) as conn:
            for table in ("notes", "boards", "tasks"):
                columns = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
                if not columns:
                    lines.append(f"{table}: none")
                    continue
                there = "deleted_at IS NULL" if "deleted_at" in columns else "1"
                locked = "locked" if "locked" in columns else "0"
                count, closed, last = conn.execute(  # names of this program, not of the data
                    f"SELECT coalesce(sum({there}), 0),"
                    f" coalesce(sum(({there}) AND {locked}), 0), max(updated_at) FROM {table}"
                ).fetchone()
                shut = f" ({closed} locked)" if closed else ""
                lines.append(f"{table}: {count}{shut}, last change {_when(last)}")
    except sqlite3.Error:
        return ["the database cannot be read (it may be damaged)"]
    return lines
