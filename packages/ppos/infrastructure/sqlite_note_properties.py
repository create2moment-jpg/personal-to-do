"""Properties of notes, their values and the settings of the tables (B-068)."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterable
from dataclasses import asdict
from datetime import datetime
from typing import Any

from ppos.domain.note_properties import Made, Option, Property, PropertyType, Value


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


class SqliteNotePropertyRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    # ------------------------------------------------------------ definitions
    def properties(self, removed: bool = False) -> list[Property]:
        """In the order they are offered; ``removed``: the removed ones too."""
        where = "" if removed else " WHERE removed_at IS NULL"
        rows = self._c.execute(f"SELECT * FROM note_properties{where} ORDER BY position, rowid")
        return [
            Property(
                r["id"],
                r["name"],
                PropertyType(r["type"]),
                datetime.fromisoformat(r["created_at"]),
                datetime.fromisoformat(r["updated_at"]),
                [Option(**o) for o in json.loads(r["options"])],
                r["position"],
                datetime.fromisoformat(r["removed_at"]) if r["removed_at"] else None,
            )
            for r in rows
        ]

    def save(self, p: Property) -> None:
        # not INSERT OR REPLACE: that deletes the row first, and its values go with it
        self._c.execute(
            "INSERT INTO note_properties (id, name, type, options, position, created_at,"
            " updated_at, removed_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET"
            " name = excluded.name, type = excluded.type, options = excluded.options,"
            " position = excluded.position, updated_at = excluded.updated_at,"
            " removed_at = excluded.removed_at",
            (p.id, p.name, p.type.value, _dump([asdict(o) for o in p.options]), p.position,
             p.created_at.isoformat(), p.updated_at.isoformat(),
             p.removed_at.isoformat() if p.removed_at else None),
        )  # fmt: skip

    # ------------------------------------------------------------ values of notes
    def values(self, note_id: str) -> dict[str, Value]:
        return self.values_of([note_id]).get(note_id, {})

    def values_of(self, note_ids: Iterable[str]) -> dict[str, dict[str, Value]]:
        rows = self._c.execute(
            "SELECT note_id, property_id, value FROM note_property_values"
            " WHERE note_id IN (SELECT value FROM json_each(?))",
            (json.dumps(list(note_ids)),),
        )
        out: dict[str, dict[str, Value]] = {}
        for note_id, prop, value in rows:
            out.setdefault(note_id, {})[prop] = json.loads(value)
        return out

    def having(self, property_id: str) -> dict[str, Value]:
        """note id -> value, of the notes that are not locked."""
        rows = self._c.execute(
            "SELECT note_id, value FROM note_property_values WHERE property_id = ?", (property_id,)
        )
        return {r[0]: json.loads(r[1]) for r in rows}

    def put(self, note_id: str, property_id: str, value: Value) -> None:
        if value is None:
            self._c.execute(
                "DELETE FROM note_property_values WHERE note_id = ? AND property_id = ?",
                (note_id, property_id),
            )
            return
        self._c.execute(
            "INSERT INTO note_property_values (note_id, property_id, value) VALUES (?,?,?)"
            " ON CONFLICT (note_id, property_id) DO UPDATE SET value = excluded.value",
            (note_id, property_id, _dump(value)),
        )

    def clear(self, note_id: str) -> None:
        self._c.execute("DELETE FROM note_property_values WHERE note_id = ?", (note_id,))

    # ------------------------------------------------------------ values of locked notes
    def seal(self, note_id: str) -> str | None:
        row = self._c.execute(
            "SELECT sealed FROM note_property_seals WHERE note_id = ?", (note_id,)
        ).fetchone()
        return str(row[0]) if row else None

    def seals(self) -> dict[str, str]:
        rows = self._c.execute("SELECT note_id, sealed FROM note_property_seals")
        return {r[0]: r[1] for r in rows}

    def set_seal(self, note_id: str, sealed: str | None) -> None:
        if sealed is None:
            self._c.execute("DELETE FROM note_property_seals WHERE note_id = ?", (note_id,))
            return
        self._c.execute(
            "INSERT INTO note_property_seals (note_id, sealed) VALUES (?,?)"
            " ON CONFLICT (note_id) DO UPDATE SET sealed = excluded.sealed",
            (note_id, sealed),
        )

    # ------------------------------------------------------------ what the trash holds
    def trashed(self) -> list[tuple[str, dict[str, Value], str | None]]:
        """(note id, values, sealed values) of the notes in the trash."""
        rows = self._c.execute(
            "SELECT id, json_extract(payload, '$.values'), json_extract(payload, '$.sealed')"
            " FROM note_trash"
        )
        return [
            (i, {v["property_id"]: json.loads(v["value"]) for v in json.loads(values or "[]")}, s)
            for i, values, s in rows
        ]

    def trashed_made(self, note_id: str) -> Made:
        """The made choices a note in the trash took along."""
        row = self._c.execute(
            "SELECT json_extract(payload, '$.made') FROM note_trash WHERE id = ?", (note_id,)
        ).fetchone()
        return dict(json.loads(row[0] or "{}")) if row else {}

    # ------------------------------------------------------------ tables
    def tables(self) -> dict[str, dict[str, Any]]:
        rows = self._c.execute("SELECT place, settings FROM note_tables")
        return {r[0]: json.loads(r[1]) for r in rows}

    def set_table(self, place: str, settings: dict[str, Any], at: datetime) -> None:
        self._c.execute(
            "INSERT INTO note_tables (place, settings, updated_at) VALUES (?,?,?)"
            " ON CONFLICT (place) DO UPDATE SET settings = excluded.settings,"
            " updated_at = excluded.updated_at",
            (place, _dump(settings), at.isoformat()),
        )
