"""Which stored pictures and files a write takes out of a text (B-093): a plain save, a deletion,
anything. An editor still open, or a second window with older text, can bring such a link back, so
whoever commits is told and the file counts as used for a while.

Triggers of this connection only (nothing in the database file, so no migration, and other programs
that open it need nothing), made just for the tables a statement is about to change. Encrypted text
shows no names: the services that hold it open say what they take out, and here only a deletion for
good of something locked is seen."""

from __future__ import annotations

import re
import sqlite3

from ppos.domain.pictures import names_in

_CHANGES = re.compile(
    r"\b(UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO)"
    r"\s+\"?(\w+)",
    re.IGNORECASE,
)
# a history of what happened, numbers, and words read from pictures hold no use of one
_NO_USE = ("audit_log", "embeddings", "board_image_marks", "picture_text")
# something locked is gone for good: which files it had cannot be read from encrypted text
_LOCKED_GONE = {
    "note_trash": "json_valid(OLD.payload) AND json_extract(OLD.payload, '$.note.locked')",
    "boards": "OLD.locked",
}
# by schema version: table -> (its text columns, tables a deletion in it cascades to)
Shapes = dict[int, dict[str, tuple[list[str], list[str]]]]


def _shape(conn: sqlite3.Connection, shapes: Shapes) -> dict[str, tuple[list[str], list[str]]]:
    def rows(sql: str) -> list[sqlite3.Row]:
        return sqlite3.Connection.execute(conn, sql).fetchall()

    key = int(rows("PRAGMA schema_version")[0][0])
    if key not in shapes:
        found: dict[str, tuple[list[str], list[str]]] = {}
        for row in rows(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
            " AND name NOT LIKE 'search_index%'"
        ):
            name = str(row[0])
            columns = rows(f'PRAGMA table_info("{name}")')
            texts = [c[1] for c in columns if "TEXT" in str(c[2]).upper()]
            found[name] = (texts if name not in _NO_USE else [], [])
        for table in found:
            for ref in rows(f'PRAGMA foreign_key_list("{table}")'):
                if ref["on_delete"] == "CASCADE" and ref["table"] in found:
                    found[ref["table"]][1].append(table)
        shapes[key] = found
    return shapes[key]


class TakenOut:
    def __init__(self, conn: sqlite3.Connection, shapes: Shapes) -> None:
        self._c = conn
        self._shapes = shapes  # kept by the factory, which is one database's
        self._watched: set[str] = set()
        self.names: set[str] = set()
        self.locked = False  # something locked was deleted for good

    def _gone(self, old: object, new: object) -> None:
        if isinstance(old, str):
            self.names |= names_in(old) - (names_in(new) if isinstance(new, str) else set())

    def _locked_gone(self) -> None:
        self.locked = True

    def before(self, sql: str) -> None:
        """Before a statement runs: see to it that what it changes is watched."""
        for how, table in _CHANGES.findall(sql):
            if "REPLACE" in how.upper():  # or a replaced row goes unseen
                sqlite3.Connection.execute(self._c, "PRAGMA recursive_triggers = ON")
            self._watch(table)

    def forget_triggers(self) -> None:
        """A savepoint was taken back, and perhaps triggers with it."""
        self._watched.clear()

    def _watch(self, table: str) -> None:
        shape = _shape(self._c, self._shapes)
        if table in self._watched or table not in shape:
            return
        if not self._watched:
            self._c.create_function("ppos_gone", 2, self._gone)
            self._c.create_function("ppos_locked_gone", 0, self._locked_gone)
        self._watched.add(table)
        columns, cascades = shape[table]
        run = sqlite3.Connection.execute
        if columns:
            update = "".join(
                f'SELECT ppos_gone(OLD."{c}", NEW."{c}")'
                f' WHERE length(OLD."{c}") > 64 AND OLD."{c}" IS NOT NEW."{c}";'
                for c in columns
            )
            delete = "".join(
                f'SELECT ppos_gone(OLD."{c}", NULL) WHERE length(OLD."{c}") > 64;' for c in columns
            )
            for how, body in (("UPDATE", update), ("DELETE", delete)):
                run(
                    self._c,
                    f'CREATE TEMP TRIGGER IF NOT EXISTS "taken_{how}_{table}"'
                    f' AFTER {how} ON main."{table}" BEGIN {body} END',
                )
        if table in _LOCKED_GONE:
            run(
                self._c,
                f'CREATE TEMP TRIGGER IF NOT EXISTS "taken_locked_{table}" AFTER DELETE'
                f' ON main."{table}" WHEN {_LOCKED_GONE[table]}'
                " BEGIN SELECT ppos_locked_gone(); END",
            )
        for child in cascades:
            self._watch(child)
