"""Where pictures are used, read from the whole database (see docs/specs/lock-pictures.md)."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterable, Iterator, Sequence

from ppos.domain.pictures import (
    OTHER_WRITING,
    PICTURES_DONE,
    SEALED_PICTURE,
    Picture,
    names_in,
    on_board,
    pictures_in,
)


def has_name(values: Iterable[object], names: Sequence[str]) -> bool:
    """One of these names stands in one of the values, written plainly or otherwise."""
    wanted = {n.lower() for n in names}
    return any(
        isinstance(v, str) and (any(n in v for n in names) or not wanted.isdisjoint(names_in(v)))
        for v in values
    )


def _has_nul(column: str) -> str:
    """SQLite's length() and lower() end at the first NUL sign; instr() reads on."""
    return f'instr("{column}", char(0))'


def may_show(column: str) -> str:
    """A quick look in SQL: whether ``pictures_in`` could find anything in this column."""
    signs = "".join(f" OR instr(\"{column}\", '{sign}')" for sign in OTHER_WRITING)
    shown = f'length("{column}") > 64 AND (instr(lower("{column}"), \'files\'){signs})'
    return f"({shown} OR {_has_nul(column)})"


def _texts(table: str, row: Iterable[object]) -> Iterator[str]:
    """The texts of a row; of a deleted note also the texts inside what was kept of it, which the
    table holds as JSON (there a tab or line break in raw HTML reads differently)."""
    for value in row:
        if not isinstance(value, str):
            continue
        yield value
        if table == "note_trash" and value.startswith("{"):
            held = json.loads(value)
            yield held["note"]["body"]
            yield from (v["body"] for v in held["versions"])


class SqlitePictureUses:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn
        self.opened: set[Picture] = set()
        self.closed: set[Picture] = set()

    def used_openly(self, known: dict[str, set[Picture]] | None = None) -> set[Picture]:
        """Every table and column counts, those of later versions too. Encrypted text never has an
        address in it, so a locked note is not an open use.

        ``known``: what was found in each text before, filled here. A later look with it reads
        all that is there now and works out only the texts that are new or changed."""
        found: set[Picture] = set()
        tables = self._c.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
            " AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index%'"
            " AND name <> 'picture_text'"  # words read from pictures are no use of one
            " AND name <> 'board_versions'"  # compressed: its pictures are listed on their own
        ).fetchall()
        for (table,) in tables:
            columns = [r["name"] for r in self._c.execute(f'PRAGMA table_info("{table}")')]
            has = " OR ".join(may_show(c) for c in columns)
            for row in self._c.execute(f'SELECT * FROM "{table}" WHERE {has}'):
                for text in _texts(table, row):
                    if known is None:
                        found |= pictures_in(text)
                        continue
                    seen = known.get(text)
                    if seen is None:
                        seen = known[text] = pictures_in(text)
                    found |= seen
        for (name,) in self._c.execute(
            "SELECT i.text FROM board_items i JOIN boards b ON b.id = i.board_id"
            " WHERE i.kind = 'image' AND b.locked = 0"
            " UNION SELECT p.name FROM board_version_pictures p JOIN board_versions v"
            " ON v.board_id = p.board_id AND v.number = p.number WHERE v.sealed = 0"
        ):
            found.add(on_board(name))
        return found

    def mentioned(self) -> set[str]:
        """Every stored name that stands readably in any table, as an address or bare."""
        found: set[str] = set()
        tables = self._c.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
            " AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index%'"
            # a history of what happened, numbers, and words read from pictures are no use of one
            " AND name NOT IN"
            " ('audit_log', 'board_versions', 'embeddings', 'board_image_marks', 'picture_text')"
        ).fetchall()
        for (table,) in tables:
            columns = [r["name"] for r in self._c.execute(f'PRAGMA table_info("{table}")')]
            long = " OR ".join(f'length("{c}") > 64 OR {_has_nul(c)}' for c in columns)
            for row in self._c.execute(f'SELECT * FROM "{table}" WHERE {long}'):
                for text in _texts(table, row):
                    found |= names_in(text)
        return found

    def sealed_notes(self, note_id: str | None = None) -> Iterator[tuple[str, str]]:
        """(label, encrypted text) of locked notes: the text, every version, and in the trash."""
        only, args = ("", ()) if note_id is None else (" AND id = ?", (note_id,))
        for r in self._c.execute(f"SELECT id, body FROM notes WHERE locked = 1{only}", args):
            yield f"note:{r['id']}", r["body"]
        for r in self._c.execute(
            "SELECT note_id, version, body FROM note_versions"
            f" WHERE note_id IN (SELECT id FROM notes WHERE locked = 1{only})",
            args,
        ):
            yield f"note:{r['note_id']}@{r['version']}", r["body"]
        for r in self._c.execute(
            "SELECT id, payload FROM note_trash"
            f" WHERE json_extract(payload, '$.note.locked') = 1{only}",
            args,
        ):
            held = json.loads(r["payload"])
            yield f"note:{r['id']}", held["note"]["body"]
            for v in held["versions"]:
                yield f"note:{r['id']}@{v['version']}", v["body"]

    def uses(self, names: Sequence[str], owner: str) -> set[str]:
        """Who has one of these names in readable form, in words. The history of ``owner`` (a note's
        or board's earlier versions, and what is worked out from them) is not counted. A locked note
        or board is only called that."""
        found: set[str] = set()
        for table, held in self._rows(names):
            mine = owner in (held.get("note_id"), held.get("board_id"))
            if table == "notes":
                found.add("this note" if held["id"] == owner else self._named("note", held["id"]))
            elif table == "board_items":
                found.add("this board" if mine else self._named("board", held["board_id"]))
            elif mine:
                continue
            elif table == "note_versions":
                found.add("an earlier version of " + self._named("note", held["note_id"]))
            elif table == "board_version_pictures":
                found.add("an earlier version of " + self._named("board", held["board_id"]))
            elif table == "note_trash":
                found.add("a deleted note (in the trash)")
            else:
                found.add("other text in the app")
        return found

    def had(self, p: Picture, names: Sequence[str], owner: str) -> bool:
        """The note or board shows it, or an earlier version of it did."""
        return any(
            owner in (held.get("note_id"), held.get("board_id"))
            or (table == "notes" and held["id"] == owner)
            for table, held in self._rows(names)
        )

    def owner_exists(self, folder: str, owner: str) -> bool:
        table = "boards" if folder == "boards" else "notes"
        return bool(self._c.execute(f"SELECT 1 FROM {table} WHERE id = ?", (owner,)).fetchone())

    def _rows(self, names: Sequence[str]) -> Iterator[tuple[str, dict[str, object]]]:
        tables = self._c.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
            " AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index%'"
            # words read from a picture, and the like, are no use of it
            " AND name NOT IN"
            " ('audit_log', 'board_versions', 'embeddings', 'board_image_marks', 'picture_text')"
        ).fetchall()
        for (table,) in tables:
            columns = [r["name"] for r in self._c.execute(f'PRAGMA table_info("{table}")')]
            has = " OR ".join(f'instr("{c}", ?)' for c in columns for _ in names)
            encoded = " OR ".join(f"instr(\"{c}\", '{sign}')" for c in columns for sign in "&%<")
            values = [n for _ in columns for n in names]
            query = f'SELECT * FROM "{table}" WHERE {has} OR {encoded}'
            for row in self._c.execute(query, values):
                if has_name(_texts(table, row), names):
                    yield table, dict(row)

    def _named(self, kind: str, ident: object) -> str:
        table = "boards" if kind == "board" else "notes"
        row = self._c.execute(
            f"SELECT title, locked FROM {table} WHERE id = ?", (ident,)
        ).fetchone()
        if row is None:
            return f"a deleted {kind}"
        return f"a locked {kind}" if row["locked"] else f"the {kind} “{row['title']}”"

    def anything_locked(self) -> bool:
        return bool(
            self._c.execute(
                "SELECT EXISTS (SELECT 1 FROM notes WHERE locked = 1)"
                " OR EXISTS (SELECT 1 FROM boards WHERE locked = 1)"
                " OR EXISTS (SELECT 1 FROM note_trash"
                " WHERE json_extract(payload, '$.note.locked') = 1)"
                # what a lock left behind, taken off by an older version of the app
                " OR EXISTS (SELECT 1 FROM board_versions WHERE sealed = 1)"
                " OR EXISTS (SELECT 1 FROM board_items WHERE kind = 'image' AND instr(style, ?))",
                (SEALED_PICTURE,),
            ).fetchone()[0]
        )

    def locked_boards(self) -> list[str]:
        return [r[0] for r in self._c.execute("SELECT id FROM boards WHERE locked = 1")]

    def boards_with_sealed_names(self) -> list[str]:
        """Boards that are not locked, with pictures still named as on a locked one (an older
        version of the app removed the lock)."""
        rows = self._c.execute(
            "SELECT DISTINCT b.id FROM boards b JOIN board_items i ON i.board_id = b.id"
            " WHERE b.locked = 0 AND i.kind = 'image' AND instr(i.style, ?)",
            (SEALED_PICTURE,),
        )
        return [r[0] for r in rows]

    def everything_done(self) -> bool:
        return bool(
            self._c.execute(
                "SELECT EXISTS (SELECT 1 FROM audit_log WHERE entity_type = 'lock' AND action = ?)",
                (PICTURES_DONE,),
            ).fetchone()[0]
        )
