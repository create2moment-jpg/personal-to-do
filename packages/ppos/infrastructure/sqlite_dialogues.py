"""Occasions (B-180, step 3). Only titles of notes are selected here, never a text."""

from __future__ import annotations

import sqlite3
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timezone
from typing import Any

from ppos.domain.dialogues import Dialogue
from ppos.domain.skills import Rating

_COLUMNS = (
    "id, title, kind, day, period_from, period_to, person_id, review_id, meeting_id, note_id,"
    " content, sealed, created_at, updated_at"
)


# the finished tasks of a period; "starred": among a day's top priorities then
_DONE = """
WITH done AS (
    SELECT id, title, project_id, goal_id, completed_at,
           max(actual_minutes, coalesce(estimate_minutes, 0)) AS size,
           id IN (SELECT j.value FROM daily_plans p, json_each(p.top_priority_ids) j
                   WHERE p.day >= :first AND p.day <= :last) AS star
      FROM tasks WHERE completed_at >= :a AND completed_at < :b AND deleted_at IS NULL
       AND status = 'done' AND kind = 'task'
), of_goal AS (
    SELECT goal_id AS goal, * FROM done WHERE goal_id IS NOT NULL
    UNION
    SELECT g.goal_id, d.* FROM goal_projects g JOIN done d ON d.project_id = g.project_id
)
"""


def _ts(v: datetime) -> str:
    return v.astimezone(timezone.utc).isoformat()


def _row(r: sqlite3.Row) -> Dialogue:
    return Dialogue(
        id=r["id"],
        title=r["title"],
        kind=r["kind"],
        day=date.fromisoformat(r["day"]),
        period_from=date.fromisoformat(r["period_from"]),
        period_to=date.fromisoformat(r["period_to"]),
        created_at=datetime.fromisoformat(r["created_at"]),
        updated_at=datetime.fromisoformat(r["updated_at"]),
        person_id=r["person_id"],
        review_id=r["review_id"],
        meeting_id=r["meeting_id"],
        note_id=r["note_id"],
        content=r["content"],
        sealed=bool(r["sealed"]),
    )


class SqliteDialogueRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def all(self) -> list[Dialogue]:
        rows = self._c.execute(f"SELECT {_COLUMNS} FROM dialogues ORDER BY day DESC, created_at")
        return [_row(r) for r in rows]

    def get(self, ident: str) -> Dialogue | None:
        r = self._c.execute(f"SELECT {_COLUMNS} FROM dialogues WHERE id = ?", (ident,)).fetchone()
        return _row(r) if r else None

    def of_meeting(self, meeting_id: str) -> Dialogue | None:
        r = self._c.execute(
            f"SELECT {_COLUMNS} FROM dialogues WHERE meeting_id = ? ORDER BY created_at LIMIT 1",
            (meeting_id,),
        ).fetchone()
        return _row(r) if r else None

    def of_note(self, note_id: str) -> list[Dialogue]:
        rows = self._c.execute(f"SELECT {_COLUMNS} FROM dialogues WHERE note_id = ?", (note_id,))
        return [_row(r) for r in rows]

    def earlier(self, of: Dialogue) -> Dialogue | None:
        """The occasion before ``of`` of the same kind and with the same person (or, as ``of``,
        with nobody): what is kept for one person is taken up for no other. A conversation of
        no kind with nobody named ("other") follows none."""
        if of.person_id is None and of.kind == "other":
            return None
        r = self._c.execute(
            f"SELECT {_COLUMNS} FROM dialogues WHERE kind = ? AND person_id IS ? AND id <> ?"
            " AND (day < ? OR (day = ? AND created_at < ?))"
            " ORDER BY day DESC, created_at DESC LIMIT 1",
            (
                of.kind,
                of.person_id,
                of.id,
                of.day.isoformat(),
                of.day.isoformat(),
                _ts(of.created_at),
            ),
        ).fetchone()
        return _row(r) if r else None

    def pages(self) -> set[str]:
        """The notes that were made as pages of occasions, those deleted since too."""
        return {r[0] for r in self._c.execute("SELECT note_id FROM dialogue_pages")}

    def add_page(self, note_id: str) -> None:
        self._c.execute("INSERT OR IGNORE INTO dialogue_pages (note_id) VALUES (?)", (note_id,))

    def put(self, d: Dialogue) -> None:
        if d.note_id:
            self.add_page(d.note_id)
        values = (
            d.id,
            d.title,
            d.kind,
            d.day.isoformat(),
            d.period_from.isoformat(),
            d.period_to.isoformat(),
            d.person_id,
            d.review_id,
            d.meeting_id,
            d.note_id,
            d.content,
            int(d.sealed),
            _ts(d.created_at),
            _ts(d.updated_at),
        )
        updates = ", ".join(f"{c} = excluded.{c}" for c in _COLUMNS.split(", ")[1:])
        self._c.execute(
            f"INSERT INTO dialogues ({_COLUMNS}) VALUES ({','.join('?' * len(values))})"
            f" ON CONFLICT (id) DO UPDATE SET {updates}",
            values,
        )

    def delete(self, ident: str) -> None:
        self._c.execute("DELETE FROM dialogues WHERE id = ?", (ident,))

    # --- what a period holds ---------------------------------------------------
    # Counted and cut in SQL: what comes back does not grow with the years on record.

    def done_tasks(
        self, args: Mapping[str, Any], by: str, most: int, only: str | None = None
    ) -> list[sqlite3.Row]:
        """Finished tasks of the period, at most ``most`` for each project (``by="project"``) or
        goal (``by="goal"``): starred ones first, then the largest. Every row has ``n``, how many
        there are. ``only``: of this project ("" : of none) or goal."""
        source, group = "done", "coalesce(project_id, '')"
        if by == "goal":
            source, group = "of_goal", "goal"
        where = "" if only is None else f" WHERE {group} = :only"
        return self._c.execute(
            f"{_DONE} SELECT * FROM (SELECT *, {group} AS grp,"
            f" count(*) OVER (PARTITION BY {group}) AS n, row_number() OVER (PARTITION BY {group}"
            " ORDER BY star DESC, size DESC, completed_at DESC, id) AS r"
            f" FROM {source}{where}) WHERE r <= :most ORDER BY grp, r",
            {**args, "most": most, "only": only},
        ).fetchall()

    def finished_stories(self, a: str, b: str, most: int) -> list[sqlite3.Row]:
        """Finished initiatives, epics and stories, at most ``most`` for each project."""
        return self._c.execute(
            "SELECT * FROM (SELECT id, title, kind, project_id, goal_id, completed_at,"
            " coalesce(project_id, '') AS grp, count(*) OVER (PARTITION BY project_id) AS n,"
            " row_number() OVER (PARTITION BY project_id ORDER BY completed_at DESC, id) AS r"
            " FROM tasks WHERE completed_at >= ? AND completed_at < ? AND deleted_at IS NULL"
            " AND status = 'done' AND kind <> 'task') WHERE r <= ? ORDER BY grp, r",
            (a, b, most),
        ).fetchall()

    def weeks(self, edges: Sequence[str], now: str) -> list[tuple[str, str, int, int]]:
        """("tasks" | "meetings", project id or "", week number, how many). ``edges``: the first
        moment of each week and the one behind the last."""
        values = ",".join(f"({i}, ?, ?)" for i in range(len(edges) - 1))
        args: list[object] = []
        for i in range(len(edges) - 1):
            args += [edges[i], edges[i + 1]]
        out = [
            ("tasks", r[0], r[1], r[2])
            for r in self._c.execute(
                f"WITH w(i, a, b) AS (VALUES {values})"
                " SELECT coalesce(t.project_id, ''), w.i, count(*) FROM w JOIN tasks t"
                " ON t.completed_at >= w.a AND t.completed_at < w.b WHERE t.deleted_at IS NULL"
                " AND t.status = 'done' AND t.kind = 'task' GROUP BY 1, 2",
                args,
            )
        ]
        out += [
            ("meetings", r[0], r[1], r[2])
            for r in self._c.execute(
                f"WITH w(i, a, b) AS (VALUES {values})"
                " SELECT CASE WHEN m.project_own THEN m.project_id ELSE s.project_id END AS p,"
                " w.i, count(*) FROM w CROSS JOIN meetings m"
                " ON m.start_at >= w.a AND m.start_at < w.b"
                " LEFT JOIN meeting_series s ON s.series_key = m.series_key"
                " WHERE m.cancelled = 0 AND m.source_cancelled = 0 AND m.end_at <= ?"
                " AND coalesce(m.status, CASE WHEN s.default_status = 'skipped' THEN 'skipped'"
                " END, '') <> 'skipped' AND p IS NOT NULL GROUP BY 1, 2",
                [*args, now],
            )
        ]
        return out

    def handed(self, a: str, b: str, most: int, only: str | None = None) -> list[sqlite3.Row]:
        """Tasks that are with somebody and were handed over, changed or finished in the period,
        at most ``most`` for each person, the open ones first. ``n``: how many."""
        where = "" if only is None else " AND t.with_person_id = :only"
        return self._c.execute(
            "SELECT * FROM (SELECT t.id, t.title, t.status, t.project_id, t.goal_id,"
            " t.with_since, t.completed_at, t.with_person_id AS grp, p.name,"
            " count(*) OVER (PARTITION BY t.with_person_id) AS n,"
            " row_number() OVER (PARTITION BY t.with_person_id ORDER BY t.status = 'done',"
            " coalesce(t.completed_at, t.with_since) DESC, t.id) AS r"
            " FROM tasks t JOIN people p ON p.id = t.with_person_id"
            " WHERE t.with_person_id IS NOT NULL AND t.deleted_at IS NULL AND t.kind = 'task'"
            " AND coalesce(t.with_since, t.created_at) < :b"
            " AND (coalesce(t.with_since, t.created_at) >= :a"
            "  OR (t.completed_at >= :a AND t.completed_at < :b)"
            f"  OR (t.updated_at >= :a AND t.updated_at < :b)){where})"
            " WHERE r <= :most ORDER BY lower(name), grp, r",
            {"a": a, "b": b, "most": most, "only": only},
        ).fetchall()

    def evidence(
        self, kinds: Sequence[str], a: str, b: str, most: int
    ) -> tuple[list[sqlite3.Row], int]:
        marks = ",".join("?" * len(kinds))
        rows = self._c.execute(
            "SELECT f.id, f.statement, f.updated_at, f.document_id, d.title AS document,"
            " count(*) OVER () AS n FROM facts f JOIN documents d ON d.id = f.document_id"
            f" WHERE f.kind IN ({marks}) AND f.status = 'accepted'"
            " AND f.updated_at >= ? AND f.updated_at < ? ORDER BY f.updated_at DESC, f.id LIMIT ?",
            (*kinds, a, b, most),
        ).fetchall()
        return rows, rows[0]["n"] if rows else 0

    def evidence_goals(self) -> list[tuple[str, str]]:
        """(goal, fact): through the goal's career expectations and skills."""
        return [
            (r[0], r[1])
            for r in self._c.execute(
                "SELECT g.goal_id, e.fact_id FROM goal_expectations g"
                " JOIN evidence_links e ON e.expectation_id = g.expectation_id UNION "
                "SELECT g.goal_id, e.fact_id FROM goal_skills g"
                " JOIN skill_evidence e ON e.skill_id = g.skill_id"
            )
        ]

    def ratings_for(self, a: str, b: str) -> list[Rating]:
        """All ratings before ``b`` of the skills rated from ``a`` on, oldest first."""
        return [
            Rating(r["id"], r["skill_id"], r["level"], datetime.fromisoformat(r["rated_at"]),
                   r["note"])
            for r in self._c.execute(
                "SELECT * FROM skill_ratings WHERE skill_id IN (SELECT skill_id FROM skill_ratings"
                " WHERE rated_at >= ? AND rated_at < ?) AND rated_at < ? ORDER BY rated_at, rowid",
                (a, b, b),
            )
        ]  # fmt: skip

    def feedback(self, a: str, b: str, first: str, last: str, most: int) -> list[sqlite3.Row]:
        """Feedback documents and notes tagged "feedback": their titles."""
        return self._c.execute(
            "SELECT 'document' AS kind, id, title, created_at AS at FROM documents"
            " WHERE kind = 'feedback' AND created_at >= :a AND created_at < :b UNION ALL "
            "SELECT 'note', id, title, coalesce(note_date, created_at) FROM notes"
            " WHERE ((note_date IS NULL AND created_at >= :a AND created_at < :b)"
            "  OR (note_date >= :first AND note_date <= :last))"
            " AND EXISTS (SELECT 1 FROM json_each(notes.tags) WHERE value = 'feedback')"
            " ORDER BY at DESC LIMIT :most",
            {"a": a, "b": b, "first": first, "last": last, "most": most},
        ).fetchall()
