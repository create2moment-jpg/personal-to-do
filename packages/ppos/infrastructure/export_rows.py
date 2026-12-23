"""What "export everything" (B-138) reads as tables: plain rows with column names, from one look
at the database. Read only. The trash is left out."""

from __future__ import annotations

import json
from datetime import datetime, tzinfo
from pathlib import Path
from typing import Any

from ppos.application.export_all import Page, Rows, Table
from ppos.infrastructure.db import connect


def _local(value: object, tz: tzinfo) -> str:
    """A stored moment as local "2026-03-01 09:30", which Excel reads as a date."""
    if not value:
        return ""
    try:
        at = datetime.fromisoformat(str(value))
    except ValueError:
        return str(value)
    return (at.astimezone(tz) if at.tzinfo else at).strftime("%Y-%m-%d %H:%M")


def _words(value: object) -> str:
    """A JSON list (tags, lines, objectives) as readable lines."""
    try:
        items = json.loads(str(value or "[]"))
    except ValueError:
        return str(value)
    if not isinstance(items, list):
        return str(value)
    lines = []
    for item in items:
        if isinstance(item, dict):
            box = "[x] " if item.get("done") else "[ ] " if "done" in item else ""
            lines.append(f"{box}{item.get('text', '')}")
        else:
            lines.append(str(item))
    return "\n".join(lines)


# name, column titles, query. A column marked "@" is a moment, "#" a JSON list.
_TABLES: list[tuple[str, str, str]] = [
    (
        "tasks",
        "Title,Status,Priority,Project,Area,Due,Planned for,Repeats,Estimate (min),Spent (min),"
        "Tags#,Description,Notes,Part of,Goal,Sprint,Created@,Done@,Kind",
        "SELECT t.title, t.status, t.priority, p.name, t.area, t.due_date, t.scheduled_date,"
        " t.recurrence, t.estimate_minutes, t.actual_minutes, t.tags, t.description, t.notes,"
        " up.title, g.title, s.name, t.created_at, t.completed_at, t.kind FROM tasks t"
        " LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN tasks up ON up.id = t.parent_id"
        " LEFT JOIN goals g ON g.id = t.goal_id LEFT JOIN sprints s ON s.id = t.sprint_id"
        " WHERE t.deleted_at IS NULL ORDER BY t.created_at, t.rowid",
    ),
    (
        "projects",
        "Name,Status,Area,Description,Created@",
        "SELECT name, status, area, description, created_at FROM projects ORDER BY name",
    ),
    (
        "weeks",
        "Week from,Objectives#,Notes,Wins,Lessons,Risks,Next focus,Reviewed@",
        "SELECT week_start, objectives, notes, review_wins, review_lessons, review_risks,"
        " review_next_focus, review_completed_at FROM weekly_plans ORDER BY week_start",
    ),
    (
        "days",
        "Day,Objective,Unfinished,Blockers,Learning,Wins,Tomorrow,Reviewed@",
        "SELECT day, objective, review_unfinished, review_blockers, review_learning, review_wins,"
        " review_tomorrow, review_completed_at FROM daily_plans ORDER BY day",
    ),
    (
        "sprints",
        "Name,From,To,Status,Goal,Summary,Lessons",
        "SELECT name, start_date, end_date, status, goal, review_summary, review_lessons"
        " FROM sprints ORDER BY start_date",
    ),
    (
        "people",
        "Name,Role,Talking points,Since@",
        "SELECT p.name, r.role, r.talking_points, p.created_at FROM people p"
        " LEFT JOIN person_profiles r ON r.person_id = p.id ORDER BY p.name COLLATE NOCASE",
    ),
    (
        "goals",
        "Title,Horizon,Period,Status,Part of,Description,Measured in,Start,Target,Now,Achieved@",
        "SELECT g.title, g.horizon, g.period, g.status, up.title, g.description, g.metric_unit,"
        " g.metric_start, g.metric_target, g.metric_current, g.achieved_at FROM goals g"
        " LEFT JOIN goals up ON up.id = g.parent_id ORDER BY g.period, g.position",
    ),
    (
        "reviews",
        "Kind,Period,Status,Highlights,Challenges,Learnings,Next focus,Finished@",
        "SELECT kind, period, status, highlights, challenges, learnings, next_focus,"
        " finalized_at FROM reviews ORDER BY period, kind",
    ),
    (
        "habits",
        "Name,How often,Days ticked",
        "SELECT h.name, h.cadence, (SELECT group_concat(day, ' ') FROM habit_checks c"
        " WHERE c.habit_id = h.id) FROM habits h ORDER BY h.position",
    ),
    (
        "checklists",
        "Name,Lines#",
        "SELECT name, lines FROM checklists ORDER BY name COLLATE NOCASE",
    ),
    (
        "skills",
        "Name,Category,Description,Target level,Last rating",
        "SELECT s.name, s.category, s.description, s.target_level, (SELECT level FROM"
        " skill_ratings r WHERE r.skill_id = s.id ORDER BY rated_at DESC LIMIT 1) FROM skills s"
        " ORDER BY s.name COLLATE NOCASE",
    ),
    (
        "career",
        "Level,Expectation,Competency",
        "SELECT level, text, competency FROM career_expectations ORDER BY level, position",
    ),
]

_MEETINGS = (
    "SELECT m.title, m.start_at, m.end_at, m.kind, m.all_day, m.location, m.organizer,"
    " m.cancelled, m.note, t.name AS topic, (SELECT group_concat(p.name, ', ')"
    " FROM meeting_people mp JOIN people p ON p.id = mp.person_id WHERE mp.meeting_id = m.id)"
    " AS who, (SELECT max(n.locked) FROM meeting_notes mn JOIN notes n ON n.id = mn.note_id"
    " WHERE mn.meeting_id = m.id) AS locked FROM meetings m LEFT JOIN topics t ON t.id = m.topic_id"
    " ORDER BY m.start_at"
)


class ExportRows:
    def __init__(self, db_path: Path) -> None:
        self._db = db_path

    def read(self, tz: tzinfo, include_locked: bool) -> Rows:
        conn = connect(self._db)
        try:
            conn.execute("BEGIN")
            tables: list[Table] = []
            for name, titles, sql in _TABLES:
                columns = titles.split(",")
                rows: list[list[Any]] = []
                for row in conn.execute(sql):
                    out: list[Any] = []
                    for column, value in zip(columns, row, strict=True):
                        if column.endswith("@"):
                            out.append(_local(value, tz))
                        elif column.endswith("#"):
                            out.append(_words(value))
                        else:
                            out.append("" if value is None else value)
                    rows.append(out)
                tables.append(Table(name, [c.rstrip("@#") for c in columns], rows))
            meetings: list[list[Any]] = []
            for m in conn.execute(_MEETINGS):
                # the small box is not locked with the meeting's note, but it was copied into it:
                # it is treated like the note
                box = "left out: locked" if m["locked"] and not include_locked else m["note"]
                meetings.append(
                    [
                        m["title"],
                        _local(m["start_at"], tz),
                        _local(m["end_at"], tz),
                        m["kind"],
                        "yes" if m["all_day"] else "",
                        m["location"] or "",
                        m["organizer"] or "",
                        m["who"] or "",
                        m["topic"] or "",
                        "yes" if m["cancelled"] else "",
                        box or "",
                    ]
                )
            head = "Title,From,To,Kind,All day,Where,Organizer,People,Topic,Cancelled,Notes box"
            tables.insert(4, Table("meetings", head.split(","), meetings))
            return Rows(tables, self._pages(conn))
        finally:
            conn.close()

    def _pages(self, conn: Any) -> list[Page]:
        """Scratch pads and the prompt book: texts that are files, not rows."""
        pages = [
            Page(["scratch", r["title"] or "Untitled"], r["body"])
            for r in conn.execute(
                "SELECT title, body FROM scratch_pads WHERE deleted_at IS NULL ORDER BY position"
            )
        ]
        nodes = {r["id"]: r for r in conn.execute("SELECT * FROM book_nodes ORDER BY position")}
        books = {r["id"]: r["title"] for r in conn.execute("SELECT id, title FROM books")}
        for node in nodes.values():
            if not node["body"]:
                continue
            path = [node["title"]]
            seen = {node["id"]}
            up = node["parent_id"]
            while up in nodes and up not in seen:
                seen.add(up)
                path.append(nodes[up]["title"])
                up = nodes[up]["parent_id"]
            path += [books.get(node["book_id"], "Book"), "prompt book"]
            pages.append(Page(path[::-1], node["body"]))
        return pages
