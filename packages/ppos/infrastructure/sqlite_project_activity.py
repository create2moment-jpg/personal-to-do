"""What a project's page reads of its meetings and weeks (B-179). Titles and times only: no text of
a note or board is selected here, so none of a locked one can reach the page."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime

from ppos.domain.project_activity import (
    DoneTask,
    HeldMeeting,
    LoggedTime,
    Met,
    PageMeeting,
    Week,
    WorkedOn,
)
from ppos.domain.tasks import TaskKind

# The project's meetings: those given it themselves, and those of its series that were not changed.
# Two indexed reads, however many meetings there are. ``skipped``: by itself, or by its series.
_MINE = """
WITH mine AS (
    SELECT m.*, s.default_status AS series_status FROM meetings m
      LEFT JOIN meeting_series s ON s.series_key = m.series_key
     WHERE m.project_own = 1 AND m.project_id = :project
    UNION ALL
    SELECT m.*, s.default_status FROM meeting_series s
      JOIN meetings m ON m.series_key = s.series_key
     WHERE s.project_id = :project AND m.project_own = 0
), on_ AS (
    SELECT * FROM mine WHERE cancelled = 0 AND source_cancelled = 0
       AND coalesce(status, CASE WHEN series_status = 'skipped' THEN 'skipped' END, '') <> 'skipped'
)
"""


# the twelve weeks as rows: number, first moment, the first moment after it
_WEEKS = ", ".join(f"({i}, :b{i}, :b{i + 1})" for i in range(12))


def _week(column: str) -> str:
    """Which week a stored moment is in: 0 is the oldest (only asked for moments inside them)."""
    return " + ".join(f"({column} >= :b{i})" for i in range(1, 12))


def _take_off(entries: list[list[object]], minutes: int) -> None:
    """Take ``minutes`` off the latest of these [moment, minutes] entries."""
    while minutes > 0 and entries:
        last = int(str(entries[-1][1]))
        if last > minutes:
            entries[-1][1] = last - minutes
        else:
            entries.pop()
        minutes -= last


class SqliteProjectActivity:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def meetings(
        self, project_id: str, now: datetime, limit: int
    ) -> tuple[list[PageMeeting], list[PageMeeting]]:
        """The next ones and the last ones, one for each series."""
        out = []
        for when, first, order in (
            ("end_at > :now", "min", "start_at, id"),
            ("end_at <= :now", "max", "start_at DESC, id"),
        ):
            rows = self._c.execute(
                f"{_MINE} SELECT e.id, e.title, e.kind, e.start_at, e.all_day, e.series_key,"
                " n.id, n.locked FROM ("
                f"  SELECT id, title, kind, {first}(start_at) AS start_at, all_day, series_key"
                f"  FROM on_ WHERE {when} GROUP BY coalesce(series_key, id)"
                f"  ORDER BY {order} LIMIT :limit) e"
                " LEFT JOIN meeting_notes mn ON mn.meeting_id = e.id"
                " LEFT JOIN notes n ON n.id = mn.note_id"
                f" ORDER BY e.{order.replace(', ', ', e.')}",
                {"project": project_id, "now": now.isoformat(), "limit": limit},
            )
            out.append([
                PageMeeting(
                    r[0], r[1], r[2], datetime.fromisoformat(r[3]), bool(r[4]), r[5] is not None,
                    r[6], bool(r[7]),
                )
                for r in rows
            ])  # fmt: skip
        return out[0], out[1]

    def met(self, project_id: str, now: datetime, limit: int) -> tuple[list[Met], int]:
        rows = self._c.execute(
            f"{_MINE} SELECT p.id, p.name, count(*), max(o.start_at), count(*) OVER ()"
            " FROM on_ o JOIN meeting_people mp ON mp.meeting_id = o.id"
            " JOIN people p ON p.id = mp.person_id WHERE o.end_at <= :now"
            " GROUP BY p.id ORDER BY max(o.start_at) DESC, lower(p.name) LIMIT :limit",
            {"project": project_id, "now": now.isoformat(), "limit": limit},
        ).fetchall()
        found = [Met(r[0], r[1], r[2], datetime.fromisoformat(r[3])) for r in rows]
        return found, rows[0][4] if rows else 0

    def fill(self, project_id: str, weeks: list[Week], edges: list[str], now: datetime) -> bool:
        """Put into the twelve ``weeks`` what happened in them. True: the project has boards."""
        assert len(edges) == len(weeks) + 1 == 13
        args: dict[str, object] = {f"b{i}": e for i, e in enumerate(edges)}
        args |= {"project": project_id, "now": now.isoformat(), "task": TaskKind.TASK.value}
        self._tasks(weeks, args)
        boards = self._files(weeks, args)
        self._meetings(weeks, args)
        self._logged(weeks, args)
        return boards

    def _tasks(self, weeks: list[Week], args: dict[str, object]) -> None:
        for r in self._c.execute(
            f"SELECT id, title, completed_at, {_week('completed_at')} FROM tasks"
            " WHERE project_id = :project AND deleted_at IS NULL AND kind = :task"
            " AND completed_at >= :b0 AND completed_at < :b12 ORDER BY completed_at, id",
            args,
        ):
            weeks[r[3]].tasks.append(DoneTask(r[0], r[1], datetime.fromisoformat(r[2])))

    def _files(self, weeks: list[Week], args: dict[str, object]) -> bool:
        """Notes: the ones filed here and the notes of its meetings, in the weeks they were made
        or saved. Boards: made, last changed, and the recorded changes."""
        found: list[set[tuple[str, str]]] = [set() for _ in weeks]
        files: dict[tuple[str, str], WorkedOn] = {}

        def look(kind: str, rows: list[sqlite3.Row], made: tuple[int, ...]) -> list[str]:
            for r in rows:
                files[kind, r[0]] = WorkedOn(kind, r[0], r[1], bool(r[2]))
                for column in made:
                    for i in range(12):
                        if str(args[f"b{i}"]) <= r[column] < str(args[f"b{i + 1}"]):
                            found[i].add((kind, r[0]))
            return [r[0] for r in rows]

        notes = self._c.execute(
            "SELECT id, title, locked, created_at FROM notes"
            " WHERE home = 'project' AND project_id = :project"
            " AND id NOT IN (SELECT note_id FROM dialogue_pages) UNION "
            f"SELECT * FROM ({_MINE} SELECT n.id, n.title, n.locked, n.created_at FROM mine"
            " JOIN meeting_notes mn ON mn.meeting_id = mine.id JOIN notes n ON n.id = mn.note_id"
            " WHERE n.id NOT IN (SELECT note_id FROM dialogue_pages))",
            args,
        ).fetchall()
        boards = self._c.execute(
            "SELECT id, title, locked, created_at, updated_at FROM boards"
            " WHERE project_id = :project AND deleted_at IS NULL AND is_template = 0",
            args,
        ).fetchall()
        for kind, ids, action, wanted in (
            (
                "note",
                look("note", notes, (3,)),
                "update",
                # a save that changed words, not one that only filed or tagged it
                " AND (instr(details, '\"body\"') OR instr(details, '\"title\"'))",
            ),
            ("board", look("board", boards, (3, 4)), "edit", ""),
        ):
            if not ids:
                continue
            # for each thing and week: is there one? The index is asked, however many saves a
            # note had: they are not read one by one
            for r in self._c.execute(
                f"WITH week(i, a, b) AS (VALUES {_WEEKS})"
                " SELECT j.value, sum(1 << week.i) FROM json_each(:ids) j CROSS JOIN week"
                " WHERE EXISTS (SELECT 1 FROM audit_log WHERE entity_type = :kind"
                "  AND entity_id = j.value AND at >= week.a AND at < week.b"
                f"  AND action = :action{wanted}) GROUP BY j.value",
                args | {"kind": kind, "action": action, "ids": json.dumps(ids)},
            ):
                for i in range(12):
                    if r[1] >> i & 1:
                        found[i].add((kind, r[0]))
        # sorted once, for every week
        for f in sorted(files.values(), key=lambda f: (f.kind, f.title.lower(), f.id)):
            for week, keys in zip(weeks, found, strict=True):
                if (f.kind, f.id) in keys:
                    week.files.append(f)
        return bool(boards)

    def _meetings(self, weeks: list[Week], args: dict[str, object]) -> None:
        for r in self._c.execute(
            f"{_MINE} SELECT o.id, o.title, o.start_at, o.all_day, CASE"
            " WHEN o.all_day THEN 0"
            " WHEN o.status = 'partial' AND o.attended_minutes IS NOT NULL THEN min("
            "  o.attended_minutes, cast(round((julianday(o.end_at) - julianday(o.start_at))"
            "  * 1440) AS INTEGER))"
            " ELSE cast(round((julianday(o.end_at) - julianday(o.start_at)) * 1440) AS INTEGER)"
            f" END, {_week('o.start_at')},"
            " (SELECT json_group_array(p.name) FROM meeting_people mp"
            "  JOIN people p ON p.id = mp.person_id WHERE mp.meeting_id = o.id)"
            " FROM on_ o WHERE o.start_at >= :b0 AND o.start_at < :b12 AND o.end_at <= :now"
            " ORDER BY o.start_at, o.id",
            args,
        ):
            weeks[r[5]].meetings.append(
                HeldMeeting(
                    r[0], r[1], datetime.fromisoformat(r[2]), bool(r[3]), r[4],
                    tuple(sorted(json.loads(r[6]), key=str.lower)),
                )
            )  # fmt: skip

    def _logged(self, weeks: list[Week], args: dict[str, object]) -> None:
        """Time entered on the project's tasks, in the week it was entered. A later correction
        downwards comes off the latest entries before it, so that the weeks never add up to more
        than the task says."""
        entries: dict[str, list[list[object]]] = {}  # task: what still counts, oldest first
        tasks: dict[str, tuple[str, int]] = {}
        for r in self._c.execute(
            "SELECT t.id, t.title, coalesce(t.actual_minutes, 0), a.at,"
            " coalesce(cast(json_extract(a.details, '$.actual_minutes.to') AS INTEGER), 0)"
            "  - coalesce(cast(json_extract(a.details, '$.actual_minutes.from') AS INTEGER), 0)"
            " FROM tasks t JOIN audit_log a INDEXED BY ix_audit_logged ON a.entity_id = t.id"
            " WHERE t.project_id = :project AND t.deleted_at IS NULL"
            " AND a.entity_type = 'task' AND a.action = 'update'"
            " AND instr(a.details, '\"actual_minutes\"') ORDER BY a.at, a.id",
            args,
        ):
            tasks[r[0]] = (r[1], r[2])
            if r[4] > 0:
                entries.setdefault(r[0], []).append([r[3], r[4]])
            else:
                _take_off(entries.get(r[0], []), -r[4])
        found: list[list[LoggedTime]] = [[] for _ in weeks]
        for ident, held in entries.items():
            title, says = tasks[ident]
            # changed without a record (an undo, say): the task has the last word
            _take_off(held, sum(int(str(m)) for _, m in held) - says)
            sums = [0] * len(weeks)
            for at, minutes in held:
                for i in range(len(weeks)):
                    if str(args[f"b{i}"]) <= str(at) < str(args[f"b{i + 1}"]):
                        sums[i] += int(str(minutes))
            for i, minutes in enumerate(sums):
                if minutes:
                    found[i].append(LoggedTime(ident, title, minutes))
        for week, logged in zip(weeks, found, strict=True):
            week.logged = sorted(logged, key=lambda t: (-t.minutes, t.title, t.id))

    def recorded_since(self, what: str) -> datetime | None:
        r = self._c.execute("SELECT at FROM recorded_since WHERE what = ?", (what,)).fetchone()
        return datetime.fromisoformat(r[0]) if r else None
