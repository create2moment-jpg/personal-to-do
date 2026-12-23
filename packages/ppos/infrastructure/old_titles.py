"""The history (``audit_log``) quotes titles. What is locked keeps its present title readable, but
not the ones it had before: the first one is often the first line of the text."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator

_QUOTED = ("title", "from", "name")  # what details of a note or board call a title


def forget_titles(conn: sqlite3.Connection, kind: str, item: str, present: str) -> int:
    """Blank every other title in the history of this note or board. Returns in how many rows."""
    n = 0
    for row, details in _with_others(conn, kind, item, present):
        # the log refuses UPDATE; the row keeps its number, time and everything else
        n += conn.execute(
            "INSERT OR REPLACE INTO audit_log (id, at, actor, entity_type, entity_id, action,"
            " details) SELECT id, at, actor, entity_type, entity_id, action, ? FROM audit_log"
            " WHERE id = ?",
            (json.dumps(details), row),
        ).rowcount
    return n


def forget_all(conn: sqlite3.Connection) -> int:
    """For everything that is locked, was locked when it was deleted, or lies in the trash."""
    return sum(forget_titles(conn, *found) for found in _locked(conn))


def any_left(conn: sqlite3.Connection) -> bool:
    return any(next(_with_others(conn, *found), None) for found in _locked(conn))


def _with_others(
    conn: sqlite3.Connection, kind: str, item: str, present: str
) -> Iterator[tuple[int, dict[str, object]]]:
    rows = conn.execute(
        "SELECT id, details FROM audit_log WHERE entity_type = ? AND entity_id = ?", (kind, item)
    ).fetchall()
    for row, raw in rows:
        details = json.loads(raw)
        others = [k for k in _QUOTED if k in details and details[k] not in ("", present)]
        if others:
            yield row, details | dict.fromkeys(others, "")


def _locked(conn: sqlite3.Connection) -> list[tuple[str, str, str]]:
    """(note or board, id, its title now)."""
    found = {
        (kind, r[0]): r[1]
        for kind, sql in (
            ("note", "SELECT id, title FROM notes WHERE locked = 1"),
            ("board", "SELECT id, title FROM boards WHERE locked = 1"),
            (
                "note",
                "SELECT id, title FROM note_trash WHERE json_extract(payload, '$.note.locked') = 1",
            ),
        )
        for r in _rows(conn, sql)
    }
    # deleted for good: only the history still knows
    gone = _rows(
        conn,
        "SELECT entity_type, entity_id, action FROM audit_log a WHERE action IN ('lock', 'unlock')"
        " AND entity_type IN ('note', 'board')"
        " AND NOT EXISTS (SELECT 1 FROM notes WHERE id = a.entity_id)"
        " AND NOT EXISTS (SELECT 1 FROM note_trash WHERE id = a.entity_id)"
        " AND NOT EXISTS (SELECT 1 FROM boards WHERE id = a.entity_id) ORDER BY a.id",
    )
    last = {(kind, item): action for kind, item, action in gone}
    for (kind, item), action in last.items():
        if action == "lock":
            title = conn.execute(
                "SELECT json_extract(details, '$.title') FROM audit_log WHERE entity_type = ?"
                " AND entity_id = ? AND json_extract(details, '$.title') IS NOT NULL"
                " ORDER BY id DESC LIMIT 1",
                (kind, item),
            ).fetchone()
            found[kind, item] = title[0] if title else ""
    return [(kind, item, title) for (kind, item), title in found.items()]


def _rows(conn: sqlite3.Connection, sql: str) -> list[sqlite3.Row]:
    try:
        return conn.execute(sql).fetchall()
    except sqlite3.OperationalError as exc:
        if "no such" in str(exc):  # a database from before that table or column
            return []
        raise
