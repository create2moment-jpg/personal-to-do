"""What a project's page reads of notes, boards and finished work (B-179). Titles and times only:
no text of a note or board is selected here, so none of a locked one can reach the page."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta

from ppos.domain.projects import PageItem, Touched
from ppos.domain.tasks import TaskKind

# made and last changed this close together: it was added, not edited
_AT_ONCE = timedelta(minutes=1)

_NOTES = "FROM notes WHERE home = 'project' AND project_id = ?"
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

    def note_count(self, project_id: str) -> int:
        return int(self._c.execute(f"SELECT count(*) {_NOTES}", (project_id,)).fetchone()[0])

    def board_count(self, project_id: str) -> int:
        return int(self._c.execute(f"SELECT count(*) {_BOARDS}", (project_id,)).fetchone()[0])
