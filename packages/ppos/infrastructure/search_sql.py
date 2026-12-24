"""The operators of a search as conditions on the rows of ``search_index``.

Used by the search itself and by the list of notes, so both read a query the same way. Once an
operator is used, locked notes and boards are left out: what they are filed under says as much
about them as their text.
"""

from __future__ import annotations

import sqlite3
from typing import Any

from ppos.domain.search_query import Filter, SearchQuery, parse
from ppos.domain.wikilinks import title_key
from ppos.infrastructure.fts_query import left_out_of, match_of

KINDS = {
    "note": "note", "notes": "note", "task": "task", "tasks": "task",
    "board": "board", "boards": "board", "document": "chunk", "documents": "chunk",
    "doc": "chunk", "docs": "chunk", "prompt": "page", "prompts": "page",
    "page": "page", "pages": "page",
}  # fmt: skip
HOMES = ("inbox", "library", "archive")

# no locked note or board: with an operator in the query, and for words spelled "a bit like it"
UNLOCKED = (
    "NOT (entity_type = 'note' AND entity_id IN (SELECT id FROM notes WHERE locked = 1))"
    " AND NOT (entity_type = 'board' AND entity_id IN (SELECT id FROM boards WHERE locked = 1))"
)
_AREAS = (
    "WITH RECURSIVE a(id) AS (SELECT id FROM note_areas WHERE lower(name) = ?"
    " UNION SELECT c.id FROM note_areas c JOIN a ON c.parent_id = a.id) SELECT id FROM a"
)


def resolve(conn: sqlite3.Connection, text: str) -> SearchQuery:
    """The parsed text; an ``in:`` that names nothing known is read as plain words."""
    query = parse(text)
    for f in query.filters:
        if f.op == "in" and f.value not in KINDS and f.value not in HOMES:
            known = conn.execute(
                "SELECT 1 FROM projects WHERE lower(name) = ?"
                " UNION SELECT 1 FROM note_areas WHERE lower(name) = ?",
                (f.value, f.value),
            ).fetchone()
            if not known:
                query = query.as_text(f)
    return query


def _like(s: str) -> str:
    return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


_INLINE = "COALESCE(inline_tags, '[]')"


def _tags(column: str) -> str:
    return f"EXISTS (SELECT 1 FROM json_each({column}) WHERE value = ? OR value LIKE ? ESCAPE '\\')"


def _one(f: Filter) -> tuple[str, list[Any]]:
    if f.op == "tag":  # a tag also matches its children: "work" finds "work/1on1"
        both = [f.value, _like(f.value) + "/%"]
        return (
            f"(entity_type = 'task' AND entity_id IN (SELECT id FROM tasks WHERE {_tags('tags')}))"
            " OR (entity_type = 'note' AND entity_id IN (SELECT id FROM notes WHERE"
            f" {_tags('tags')} OR {_tags(_INLINE)}))"
            " OR (entity_type = 'page' AND entity_id IN"
            f" (SELECT id FROM book_nodes WHERE {_tags('tags')}))",
            both * 4,
        )
    if f.op == "person":  # who is named in the title or the text, or linked from a note
        name = f.value.replace('"', " ")
        return (
            "search_index.rowid IN (SELECT rowid FROM search_index WHERE search_index MATCH ?)"
            " OR (entity_type = 'note' AND entity_id IN"
            " (SELECT source_id FROM note_links WHERE target_key = ?))"
            " OR (entity_type = 'task' AND entity_id IN (SELECT id FROM tasks WHERE"
            " with_person_id IN (SELECT id FROM people WHERE lower(name) = ?)))",
            [f'"{name}"', title_key(f.value), f.value],
        )
    if f.value in KINDS:
        return "entity_type = ?", [KINDS[f.value]]
    if f.value in HOMES:
        return "entity_type = 'note' AND entity_id IN (SELECT id FROM notes WHERE home = ?)", [
            f.value
        ]
    return (
        "(entity_type = 'note' AND entity_id IN (SELECT id FROM notes WHERE"
        " project_id IN (SELECT id FROM projects WHERE lower(name) = ?)"
        f" OR area_id IN ({_AREAS})))"
        " OR (entity_type = 'task' AND entity_id IN (SELECT id FROM tasks WHERE"
        " project_id IN (SELECT id FROM projects WHERE lower(name) = ?)))",
        [f.value] * 3,
    )


def filter_conditions(query: SearchQuery) -> tuple[list[str], list[Any]]:
    """Conditions for the operators (several ``in:`` are alternatives, everything else adds up)."""
    where: list[str] = []
    args: list[Any] = []
    places = [f for f in query.filters if f.op == "in" and not f.minus]
    if places:
        parts = [_one(f) for f in places]
        where.append(" OR ".join(f"({sql})" for sql, _ in parts))
        args += [a for _, more in parts for a in more]
    for f in query.filters:
        if f not in places:
            sql, more = _one(f)
            where.append(f"NOT ({sql})" if f.minus else sql)
            args += more
    if query.filters:
        where.append(UNLOCKED)
    return where, args


def index_clause(query: SearchQuery, match: str | None = None) -> tuple[str, list[Any], bool]:
    """(the WHERE clause on ``search_index``, its values, whether the index ranks the rows).
    ``match`` stands in for the query's own words (for words spelled a bit differently)."""
    where, args = filter_conditions(query)
    words = match_of(query) if match is None else match
    if words:
        where.insert(0, "search_index MATCH ?")
        args.insert(0, words)
    elif query.left_out:
        where.append(
            "search_index.rowid NOT IN (SELECT rowid FROM search_index WHERE search_index MATCH ?)"
        )
        args.append(left_out_of(query))
    return " AND ".join(f"({w})" for w in where), args, bool(words)
