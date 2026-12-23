"""Homes of notes, areas, home names, saved views, and the note filter every list uses."""

from __future__ import annotations

import json
import re
import sqlite3
from datetime import date, datetime, timezone
from typing import Any

from ppos.application.ports import NoteQuery
from ppos.domain.note_homes import (
    HomeCounts,
    NoteArea,
    NoteFilter,
    NoteHome,
    NoteSort,
    NoteView,
    Placement,
)
from ppos.domain.notes import PREVIEW_SOURCE, NoteKind, NoteSummary, preview
from ppos.domain.wikilinks import title_key
from ppos.infrastructure.fts_query import to_fts_query
from ppos.infrastructure.search_sql import index_clause, resolve

_WORD = re.compile(r"\w+", re.UNICODE)
_SUBTREE = (
    "WITH RECURSIVE sub(id) AS (SELECT ? UNION SELECT a.id FROM note_areas a"
    " JOIN sub ON a.parent_id = sub.id) SELECT id FROM sub"
)
_TIME = {
    "updated": "updated_at",
    "created": "created_at",
    # a change counts as opening it; notes from before this was recorded have only that
    "opened": "max(COALESCE(opened_at, ''), updated_at)",
}
_ORDER = {
    NoteSort.UPDATED: "starred DESC, updated_at DESC, rowid DESC",
    NoteSort.CREATED: "starred DESC, created_at DESC, rowid DESC",
    NoteSort.TITLE: "starred DESC, title COLLATE NOCASE, rowid",
}


def _ts(v: datetime) -> str:
    return v.astimezone(timezone.utc).isoformat()


def _like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def note_where(conn: sqlite3.Connection, query: NoteQuery) -> tuple[str, list[Any]]:
    """A ``NoteQuery`` as a WHERE clause on ``notes`` and its arguments."""
    where: list[str] = []
    args: list[Any] = []

    def add(clause: str, *values: Any) -> None:
        where.append(clause)
        args.extend(values)

    if query.kind is not None:
        add("kind = ?", query.kind.value)
    if query.project_id is not None:
        add("project_id = ?", query.project_id)
    if query.home is not None:
        add("home = ?", query.home.value)
    if query.area_id is not None:
        add(f"area_id IN ({_SUBTREE})", query.area_id)
    if query.hide_archived:
        add("home <> 'archive'")
    if query.note_date is not None:
        add("note_date = ?", query.note_date.isoformat())
    for tag in dict.fromkeys([*([query.tag] if query.tag is not None else []), *query.tags]):
        # a tag also matches its children: "work" finds "work/1on1"
        below = _like(tag) + "/%"
        add(
            "(EXISTS (SELECT 1 FROM json_each(notes.tags)"
            " WHERE value = ? OR value LIKE ? ESCAPE '\\')"
            " OR EXISTS (SELECT 1 FROM json_each(COALESCE(notes.inline_tags, '[]'))"
            " WHERE value = ? OR value LIKE ? ESCAPE '\\'))",
            tag, below, tag, below,
        )  # fmt: skip
    if query.starred is not None:
        add("starred = ?", int(query.starred))
    if query.title_contains:
        add("lower(title) LIKE ? ESCAPE '\\'", f"%{_like(query.title_contains.lower())}%")
    q = resolve(conn, query.text) if query.text else None
    if q is not None and q.has_operators:
        # exact words, a minus or an operator: the index alone decides (it holds the titles too)
        if q.narrows:
            clause, more, _ranked = index_clause(q)
            add(
                "id IN (SELECT entity_id FROM search_index"
                f" WHERE entity_type = 'note' AND {clause})",
                *more,
            )  # fmt: skip
        else:
            add("0")  # only words to leave out: there is nothing to look for
    elif query.text:
        fts = to_fts_query(query.text)
        title = "lower(title) LIKE ? ESCAPE '\\'"
        needle = f"%{_like(query.text.lower())}%"
        if fts:
            add(
                f"({title} OR id IN (SELECT entity_id FROM search_index"
                " WHERE search_index MATCH ? AND entity_type = 'note'))",
                needle, fts,
            )  # fmt: skip
        else:
            add(title, needle)
    if query.person_name:
        phrase = " ".join(_WORD.findall(query.person_name))
        add(
            "id IN (SELECT source_id FROM note_links WHERE target_key = ?"
            " UNION SELECT entity_id FROM search_index"
            " WHERE search_index MATCH ? AND entity_type = 'note')",
            title_key(query.person_name), f'"{phrase}"',
        )  # fmt: skip
    if query.time_from is not None:
        add(f"{_TIME[query.time_field]} >= ?", _ts(query.time_from))
    if query.time_before is not None:
        add(f"{_TIME[query.time_field]} < ?", _ts(query.time_before))
    return (f"WHERE {' AND '.join(where)}" if where else ""), args


def note_order(query: NoteQuery) -> str:
    return _ORDER[query.sort]


def note_page(conn: sqlite3.Connection, query: NoteQuery) -> list[NoteSummary]:
    """One page of a list. The ids are found first (inner query), so only this page's texts are
    read, and of those only the beginning."""
    clause, args = note_where(conn, query)
    order = note_order(query)
    rows = conn.execute(
        "SELECT id, title, kind, home, project_id, area_id, note_date, tags, inline_tags,"
        " version, created_at, updated_at, locked, starred,"
        f" CASE WHEN locked = 1 THEN '' ELSE substr(body, 1, {PREVIEW_SOURCE}) END AS head"
        f" FROM notes WHERE id IN (SELECT id FROM notes {clause} ORDER BY {order} LIMIT ? OFFSET ?)"
        f" ORDER BY {order}",
        (*args, query.limit, query.offset),
    )
    return [_summary(r) for r in rows]


def _summary(r: sqlite3.Row) -> NoteSummary:
    return NoteSummary(
        id=r["id"], title=r["title"], kind=NoteKind(r["kind"]), home=r["home"],
        project_id=r["project_id"], area_id=r["area_id"],
        note_date=date.fromisoformat(r["note_date"]) if r["note_date"] else None,
        tags=json.loads(r["tags"]), inline_tags=json.loads(r["inline_tags"] or "[]"),
        version=r["version"], created_at=datetime.fromisoformat(r["created_at"]),
        updated_at=datetime.fromisoformat(r["updated_at"]), locked=bool(r["locked"]),
        starred=bool(r["starred"]), preview=preview(r["head"], r["title"]),
    )  # fmt: skip


def rehome_payload(conn: sqlite3.Connection, note: dict[str, Any]) -> None:
    """A note coming back from the trash: to the home it had, or to the Inbox when that project
    or area is gone (or the note was deleted before homes existed and had no project)."""
    note.setdefault("home", "project" if note.get("project_id") else "inbox")
    note.setdefault("area_id", None)
    for column, table, home in (
        ("project_id", "projects", "project"),
        ("area_id", "note_areas", "area"),
    ):
        ref = note.get(column)
        if ref and not conn.execute(f"SELECT 1 FROM {table} WHERE id = ?", (ref,)).fetchone():
            note[column] = None
        if note["home"] == home and not note.get(column):
            note["home"] = "inbox"


class SqliteNoteHomeRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    # ---------------------------------------------------------------- areas
    def areas(self) -> list[NoteArea]:
        return [
            NoteArea(
                r["id"], r["name"], datetime.fromisoformat(r["created_at"]),
                datetime.fromisoformat(r["updated_at"]), r["parent_id"], r["position"],
            )
            for r in self._c.execute(
                "SELECT * FROM note_areas ORDER BY position, name COLLATE NOCASE, id"
            )
        ]  # fmt: skip

    def save_area(self, area: NoteArea) -> None:
        self._c.execute(
            "INSERT INTO note_areas (id, name, parent_id, position, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET name = excluded.name,"
            " parent_id = excluded.parent_id, position = excluded.position,"
            " updated_at = excluded.updated_at",
            (area.id, area.name, area.parent_id, area.position,
             _ts(area.created_at), _ts(area.updated_at)),
        )  # fmt: skip

    def delete_area(self, area_id: str) -> None:
        self._c.execute("DELETE FROM note_areas WHERE id = ?", (area_id,))

    # ---------------------------------------------------------------- names
    def names(self) -> dict[str, str]:
        return {r[0]: r[1] for r in self._c.execute("SELECT home, name FROM note_home_names")}

    def set_name(self, home: str, name: str | None) -> None:
        if name is None:
            self._c.execute("DELETE FROM note_home_names WHERE home = ?", (home,))
        else:
            self._c.execute(
                "INSERT OR REPLACE INTO note_home_names (home, name) VALUES (?,?)", (home, name)
            )

    # ---------------------------------------------------------------- notes
    def counts(self) -> HomeCounts:
        out = HomeCounts()
        for home, project, area, n in self._c.execute(
            "SELECT home, project_id, area_id, count(*) FROM notes GROUP BY home, project_id, area_id"
        ):
            key = NoteHome(home)
            out.by_home[key] = out.by_home.get(key, 0) + n
            if key == NoteHome.PROJECT:
                out.by_project[project] = out.by_project.get(project, 0) + n
            elif key == NoteHome.AREA:
                out.by_area[area] = out.by_area.get(area, 0) + n
        return out

    def _placed(self, where: str, args: list[Any]) -> dict[str, Placement]:
        return {
            r["id"]: Placement(NoteHome(r["home"]), r["project_id"], r["area_id"])
            for r in self._c.execute(
                f"SELECT id, home, project_id, area_id FROM notes WHERE {where}", args
            )
        }

    def placements(self, note_ids: list[str]) -> dict[str, Placement]:
        out: dict[str, Placement] = {}
        for i in range(0, len(note_ids), 500):
            chunk = note_ids[i : i + 500]
            out |= self._placed(f"id IN ({','.join('?' * len(chunk))})", list(chunk))
        return out

    def notes_in(
        self, *, project_id: str | None = None, area_ids: list[str] | None = None
    ) -> dict[str, Placement]:
        """Notes of a project or of these areas, the archived ones that came from there included."""
        if project_id is not None:
            return self._placed("project_id = ?", [project_id])
        ids = area_ids or []
        return self._placed(f"area_id IN ({','.join('?' * len(ids))})", list(ids))

    def notes_at(
        self, home: NoteHome, project_id: str | None, area_ids: list[str]
    ) -> dict[str, Placement]:
        """Notes that live in this home now: of this project, or of these areas."""
        if home == NoteHome.AREA:
            marks = ",".join("?" * len(area_ids))
            return self._placed(f"home = 'area' AND area_id IN ({marks})", list(area_ids))
        if home == NoteHome.PROJECT:
            return self._placed("home = 'project' AND project_id = ?", [project_id])
        return self._placed("home = ?", [home.value])

    def project_used(self, project_id: str) -> bool:
        return any(
            self._c.execute(
                f"SELECT 1 FROM {t} WHERE project_id = ? LIMIT 1", (project_id,)
            ).fetchone()
            for t in ("tasks", "notes", "goal_projects")
        )

    def place(self, note_id: str, where: Placement) -> None:
        self._c.execute(
            "UPDATE notes SET home = ?, project_id = ?, area_id = ? WHERE id = ?",
            (where.home.value, where.project_id, where.area_id, note_id),
        )

    def mark_opened(self, note_id: str, at: datetime) -> bool:
        return (
            self._c.execute(
                "UPDATE notes SET opened_at = ? WHERE id = ?", (_ts(at), note_id)
            ).rowcount
            > 0
        )

    # ---------------------------------------------------------------- views
    def views(self) -> list[NoteView]:
        return [
            NoteView(
                r["id"], r["name"], NoteFilter.from_json(json.loads(r["filter"])),
                datetime.fromisoformat(r["created_at"]), datetime.fromisoformat(r["updated_at"]),
                r["position"],
            )
            for r in self._c.execute("SELECT * FROM note_views ORDER BY position, created_at, id")
        ]  # fmt: skip

    def save_view(self, view: NoteView) -> None:
        self._c.execute(
            "INSERT INTO note_views (id, name, filter, position, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET name = excluded.name,"
            " filter = excluded.filter, position = excluded.position,"
            " updated_at = excluded.updated_at",
            (view.id, view.name, json.dumps(view.filter.to_json()), view.position,
             _ts(view.created_at), _ts(view.updated_at)),
        )  # fmt: skip

    def delete_view(self, view_id: str) -> bool:
        return self._c.execute("DELETE FROM note_views WHERE id = ?", (view_id,)).rowcount > 0
