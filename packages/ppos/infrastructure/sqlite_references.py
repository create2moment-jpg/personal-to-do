"""Who mentions a record? Every table and column is looked at, so that a table added later counts too.

Used before something is taken back: whatever is mentioned anywhere is in use and stays. Ids are
random, so an id inside a text or a JSON value is a mention as much as one in a link column.
"""

from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Iterator, Mapping
from contextlib import suppress
from typing import Any

from ppos.domain.wikilinks import parse_links

# Not looked at. Everything else is, also tables this file has never heard of.
NOT_A_USE = {
    "audit_log": "a history of what happened",
    "embeddings": "the index, made from the records themselves",
    "note_points": "the checklist lines, made from the notes themselves",
    "upgrade_steps": "bookkeeping",
    "recorded_since": "bookkeeping",
    "search_index_rows": "where each thing is in the word index",
    "picture_text": "words read from pictures",
    "note_versions": "older texts of a note; its text now is looked at",
    "board_versions": "older states of a board; its items now are looked at",
    "board_version_pictures": "names of pictures",
    "prompt_versions": "older texts of a prompt",
    "document_chunks": "text of imported files",
    "schema_migrations": "bookkeeping",
}
# the rows that belong to a note rather than mention it
OWN_COLUMNS = {("note_links", "source_id")}

_ID = re.compile(r"(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])")


def scanned_tables(conn: sqlite3.Connection) -> list[str]:
    return [
        r["name"]
        for r in conn.execute("PRAGMA main.table_list")
        if r["type"] == "table"  # not the parts of the word index
        and not r["name"].startswith("sqlite_")
        and r["name"] not in NOT_A_USE
    ]


def _strings(value: Any) -> Iterator[str]:
    stack = [value]
    while stack:
        v = stack.pop()
        if isinstance(v, str):
            yield v
        elif isinstance(v, dict):
            stack += [*v.keys(), *v.values()]
        elif isinstance(v, list):
            stack += v


def _links(text: str) -> set[str]:
    """The keys of the ``[[links]]`` in a text, also when the text is inside a JSON value."""
    texts = [text]
    if text[:1] in "{[":
        with suppress(ValueError, RecursionError):
            texts = list(_strings(json.loads(text)))
    return {link.key for t in texts if "[[" in t or "[\\[" in t for link in parse_links(t)}


class SqliteReferences:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def find(self, names: Mapping[str, str]) -> dict[str, set[tuple[str, str]]]:
        """``names``: id -> title key ("" when it cannot be linked by title). Returns, for each
        id, the rows that mention it as (table, the row's id; "board/item" for a board item)."""
        out: dict[str, set[tuple[str, str]]] = {i: set() for i in names}
        by_key: dict[str, list[str]] = {}
        for i, key in names.items():
            if key:
                by_key.setdefault(key, []).append(i)
        keyed = {r["name"] for r in self._c.execute("PRAGMA main.table_list") if r["wr"]}
        for table in scanned_tables(self._c):
            info = self._c.execute(f'PRAGMA table_info("{table}")').fetchall()
            cols = [r["name"] for r in info]
            if table == "board_items":
                row_id = "board_id || '/' || id"
            elif "id" in cols:
                row_id = "id"
            elif table in keyed:  # made WITHOUT ROWID: its key, like "chart/place"
                row_id = " || '/' || ".join(f'"{r["name"]}"' for r in info if r["pk"])
            else:
                row_id = "rowid"
            for col in cols:
                if (table, col) in OWN_COLUMNS:
                    continue
                title_col = (table, col) == ("note_links", "target_key")
                where = "" if title_col else (
                    f" AND (length(\"{col}\") >= 32 OR instr(\"{col}\", '[[')"
                    f" OR instr(\"{col}\", char(0)))"  # length() ends at a NUL sign
                )  # fmt: skip
                rows = self._c.execute(
                    f'SELECT {row_id}, "{col}" FROM "{table}" WHERE typeof("{col}") = \'text\''
                    + where
                )
                for rid, text in rows:
                    found = {i for i in _ID.findall(text) if i in out}
                    for key in {text} if title_col else _links(text) if by_key else ():
                        found.update(by_key.get(key, ()))
                    for i in found:
                        out[i].add((table, str(rid)))
        return out
