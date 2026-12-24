"""What a project's page reads of notes, boards and finished work (B-179). Titles and times only:
no text of a note or board is selected here, so none of a locked one can reach the page."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta

from ppos.domain.projects import ColumnTask, PageItem, Touched
from ppos.domain.tasks import TaskKind
from ppos.infrastructure.task_sql import NOT_A_SUBTASK, WAITS

# made and last changed this close together: it was added, not edited
_AT_ONCE = timedelta(minutes=1)

# (pages of reviews and dialogues are not collected under a project)
_NOT_A_PAGE = " AND id NOT IN (SELECT note_id FROM dialogue_pages)"
_NOTES = f"FROM notes WHERE home = 'project' AND project_id = ?{_NOT_A_PAGE}"
_BOARDS = "FROM boards WHERE project_id = ? AND deleted_at IS NULL AND is_template = 0"


def _what(created: str, updated: str, completed: str | None) -> str:
    changed = datetime.fromisoformat(updated)
    if completed and abs(changed - datetime.fromisoformat(completed)) < _AT_ONCE:
        return "done"
    return "added" if abs(changed - datetime.fromisoformat(created)) < _AT_ONCE else "edited"


class SqliteProjectPages:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def done_since(self, project_id: str, since: datetime) -> int:
        row = self._c.execute(
            "SELECT count(*) FROM tasks WHERE project_id = ? AND completed_at >= ?"
            " AND kind = ? AND deleted_at IS NULL",
            (project_id, since.isoformat(), TaskKind.TASK.value),
        ).fetchone()
        return int(row[0])

    def touched(self, project_id: str, limit: int) -> list[Touched]:
        found: list[Touched] = []
        for kind, columns, source in (
            (
                "task",
                "completed_at, 0",
                "FROM tasks WHERE project_id = ? AND deleted_at IS NULL",
            ),
            ("note", "NULL, locked", _NOTES),
            ("board", "NULL, locked", _BOARDS),
        ):
            rows = self._c.execute(
                f"SELECT id, title, created_at, updated_at, {columns} {source}"
                " ORDER BY updated_at DESC, id LIMIT ?",
                (project_id, limit),
            )
            found += [
                Touched(
                    kind, r[0], r[1], datetime.fromisoformat(r[3]),
                    _what(r[2], r[3], r[4]), bool(r[5]),
                )
                for r in rows
            ]  # fmt: skip
        return sorted(found, key=lambda t: (t.at, t.id), reverse=True)[:limit]

    def notes(self, project_id: str, limit: int) -> list[PageItem]:
        rows = self._c.execute(
            f"SELECT id, title, updated_at, locked {_NOTES} ORDER BY updated_at DESC, id LIMIT ?",
            (project_id, limit),
        )
        return [
            PageItem(r[0], r[1], datetime.fromisoformat(r[2]), bool(r[3])) for r in rows
        ]  # fmt: skip

    def boards(self, project_id: str, limit: int) -> list[PageItem]:
        rows = self._c.execute(
            f"SELECT id, title, updated_at, locked, emoji {_BOARDS}"
            " ORDER BY updated_at DESC, id LIMIT ?",
            (project_id, limit),
        )
        return [PageItem(r[0], r[1], datetime.fromisoformat(r[2]), bool(r[3]), r[4]) for r in rows]

    # The three below answer for every project at once: the side-by-side view asks once, however
    # many projects there are.

    def running(self, limit: int) -> dict[str, tuple[list[ColumnTask], int]]:
        return self._columns("status = 'in_progress'", limit)

    def stuck(self, limit: int) -> dict[str, tuple[list[ColumnTask], int]]:
        return self._columns(f"status IN ('planned', 'backlog', 'blocked') AND {WAITS}", limit)

    def _columns(self, where: str, limit: int) -> dict[str, tuple[list[ColumnTask], int]]:
        """The first ``limit`` such tasks of each project, and how many it has."""
        rows = self._c.execute(
            "SELECT project_id, id, title, priority, total FROM ("
            " SELECT project_id, id, title, priority, row_number() OVER w AS n,"
            " count(*) OVER (PARTITION BY project_id) AS total FROM tasks"
            f" WHERE project_id IS NOT NULL AND deleted_at IS NULL AND kind = ? AND {where}"
            f" AND {NOT_A_SUBTASK}"
            " WINDOW w AS (PARTITION BY project_id ORDER BY priority, created_at DESC))"
            " WHERE n <= ? ORDER BY project_id, n",
            (TaskKind.TASK.value, limit),
        )
        out: dict[str, tuple[list[ColumnTask], int]] = {}
        for project_id, task_id, title, priority, total in rows:
            out.setdefault(project_id, ([], total))[0].append(ColumnTask(task_id, title, priority))
        return out

    def last_activity(self) -> dict[str, datetime]:
        rows = self._c.execute(
            "SELECT project_id, max(updated_at) FROM tasks"
            " WHERE project_id IS NOT NULL AND deleted_at IS NULL GROUP BY project_id"
            " UNION ALL SELECT project_id, max(updated_at) FROM notes"
            f" WHERE home = 'project' AND project_id IS NOT NULL{_NOT_A_PAGE} GROUP BY project_id"
            " UNION ALL SELECT project_id, max(updated_at) FROM boards"
            " WHERE project_id IS NOT NULL AND deleted_at IS NULL AND is_template = 0"
            " GROUP BY project_id"
        )
        out: dict[str, datetime] = {}
        for project_id, stamp in rows:
            at = datetime.fromisoformat(stamp)
            out[project_id] = max(at, out.get(project_id, at))
        return out

    def note_count(self, project_id: str) -> int:
        return int(self._c.execute(f"SELECT count(*) {_NOTES}", (project_id,)).fetchone()[0])

    def board_count(self, project_id: str) -> int:
        return int(self._c.execute(f"SELECT count(*) {_BOARDS}", (project_id,)).fetchone()[0])
