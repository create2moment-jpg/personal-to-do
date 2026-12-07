"""Capture a row and everything a delete would take with it, and put it back (Undo).

Deleting a goal, skill or career expectation cascades (links, ratings, evidence) and
detaches things that merely point at it (tasks, sub-goals). ``capture`` records all of
that before the delete, ``reinstate`` re-inserts the row with the same id and restores
the cascaded rows and the detached links, so Undo returns the very same record.
The tables are discovered from the schema, so a new link table is covered automatically.
"""

from __future__ import annotations

import sqlite3
from typing import Any

Snapshot = dict[str, Any]


def _children(conn: sqlite3.Connection, table: str) -> list[tuple[str, str, str]]:
    """(child table, its column, on-delete action) for every foreign key pointing at ``table``."""
    out = []
    names = [
        r[0]
        for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
        if not r[0].startswith("sqlite_")
    ]
    for child in names:
        for fk in conn.execute(f'PRAGMA foreign_key_list("{child}")').fetchall():
            if fk["table"] == table:
                out.append((child, fk["from"], str(fk["on_delete"]).upper()))
    return out


def capture(conn: sqlite3.Connection, table: str, row_id: str) -> Snapshot | None:
    row = conn.execute(f'SELECT * FROM "{table}" WHERE id = ?', (row_id,)).fetchone()
    if row is None:
        return None
    cascaded: list[dict[str, Any]] = []
    detached: list[dict[str, Any]] = []
    for child, col, action in _children(conn, table):
        rows = conn.execute(f'SELECT rowid AS _rid, * FROM "{child}" WHERE "{col}" = ?', (row_id,))
        for r in rows.fetchall():
            data = {k: r[k] for k in r.keys() if k != "_rid"}  # noqa: SIM118 - sqlite3.Row
            if action == "CASCADE":
                cascaded.append({"table": child, "row": data})
            elif action in ("SET NULL", "SET DEFAULT"):
                detached.append(
                    {
                        "table": child,
                        "column": col,
                        "rowid": r["_rid"],
                        "id": data.get("id"),  # the id is what identifies it later, not the rowid
                        "label": str(data.get("title") or data.get("name") or "") or None,
                    }
                )
    return {
        "table": table,
        "id": row_id,
        "row": {k: row[k] for k in row.keys()},  # noqa: SIM118 - sqlite3.Row
        "cascaded": cascaded,
        "detached": detached,
    }


def _insert(conn: sqlite3.Connection, table: str, data: dict[str, Any], verb: str) -> None:
    cols = list(data)
    conn.execute(
        f'{verb} INTO "{table}" ({", ".join(chr(34) + c + chr(34) for c in cols)})'
        f" VALUES ({','.join('?' * len(cols))})",
        [data[c] for c in cols],
    )


def reinstate(conn: sqlite3.Connection, snap: Snapshot) -> list[str]:
    """Put the row back; returns what could not be restored because it changed since.

    Only what is still as the delete left it is touched: a link is re-attached when its column
    is still empty (a sub-goal you moved elsewhere stays there), and a link row that exists
    again is not overwritten.
    """
    _insert(conn, snap["table"], snap["row"], "INSERT")
    skipped: list[str] = []
    for item in snap["cascaded"]:
        try:
            _insert(conn, item["table"], item["row"], "INSERT OR IGNORE")
        except sqlite3.IntegrityError:
            continue  # what it pointed at is gone meanwhile: skip that link
    for item in snap["detached"]:
        table, col = item["table"], item["column"]
        by_id = item.get("id") is not None
        where = "id = ?" if by_id else "rowid = ?"
        key = item["id"] if by_id else item["rowid"]
        done = conn.execute(
            f'UPDATE "{table}" SET "{col}" = ? WHERE {where} AND "{col}" IS NULL',
            (snap["id"], key),
        ).rowcount
        if not done:
            label = item.get("label") or table.rstrip("s")
            exists = conn.execute(f'SELECT 1 FROM "{table}" WHERE {where}', (key,)).fetchone()
            skipped.append(
                f"“{label}” was moved or changed since" if exists else f"“{label}” no longer exists"
            )
    return skipped
