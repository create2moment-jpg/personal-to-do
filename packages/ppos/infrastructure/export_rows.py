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
        "Tags#,Description,Notes,Part of,Goal,Sprint,Created@,Done@,Kind,Time,In the sprint as,"
        "With,With since@",
        "SELECT t.title, t.status, t.priority, p.name, t.area, t.due_date, t.scheduled_date,"
        " t.recurrence, t.estimate_minutes, t.actual_minutes, t.tags, t.description, t.notes,"
        " up.title, g.title, s.name, t.created_at, t.completed_at, t.kind, t.timebox_start,"
        " t.commitment, wp.name, CASE WHEN wp.id IS NULL THEN NULL ELSE t.with_since END"
        " FROM tasks t LEFT JOIN people wp ON wp.id = t.with_person_id"
        " LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN tasks up ON up.id = t.parent_id"
        " LEFT JOIN goals g ON g.id = t.goal_id LEFT JOIN sprints s ON s.id = t.sprint_id"
        " WHERE t.deleted_at IS NULL ORDER BY t.created_at, t.rowid",
    ),
    (
        "projects",
        "Name,Status,Area,Description,Created@,Kind,Next step",
        "SELECT name, status, area, description, created_at, kind, next_step FROM projects"
        " ORDER BY name",
    ),
    (
        "weeks",
        "Week from,Objectives#,Notes,Wins,Lessons,Risks,Next focus,Reviewed@",
        "SELECT week_start, objectives, notes, review_wins, review_lessons, review_risks,"
        " review_next_focus, review_completed_at FROM weekly_plans ORDER BY week_start",
    ),
    (
        "days",
        "Day,Objective,Unfinished,Blockers,Learning,Wins,Tomorrow,Reviewed@,Top priorities,"
        "Capacity (min)",
        "SELECT day, objective, review_unfinished, review_blockers, review_learning, review_wins,"
        " review_tomorrow, review_completed_at, (SELECT group_concat(t.title, '; ')"
        " FROM json_each(d.top_priority_ids) i JOIN tasks t ON t.id = i.value"
        " WHERE t.deleted_at IS NULL), capacity_minutes FROM daily_plans d ORDER BY day",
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
        "Title,Horizon,Period,Status,Part of,Description,Measured in,Start,Target,Now,Achieved@,"
        "Set by hand (%)",
        "SELECT g.title, g.horizon, g.period, g.status, up.title, g.description, g.metric_unit,"
        " g.metric_start, g.metric_target, g.metric_current, g.achieved_at, g.manual_progress"
        " FROM goals g"
        " LEFT JOIN goals up ON up.id = g.parent_id ORDER BY g.period, g.position",
    ),
    (
        "reviews",
        "Kind,Period,Status,Highlights,Challenges,Learnings,Next focus,Finished@",
        "SELECT kind, period, status, highlights, challenges, learnings, next_focus,"
        " finalized_at FROM reviews ORDER BY period, kind",
    ),
    (
        "dialogues",
        "Title,Kind,Date,From,To,With,What I want to ask,What I want to agree on",
        # typed for an occasion whose note is locked: stored encrypted, left out
        "SELECT d.title, d.kind, d.day, d.period_from, d.period_to, p.name,"
        " CASE WHEN d.sealed THEN 'left out: locked' ELSE json_extract(d.content, '$.ask') END,"
        " CASE WHEN d.sealed THEN 'left out: locked' ELSE json_extract(d.content, '$.agree') END"
        " FROM dialogues d LEFT JOIN people p ON p.id = d.person_id ORDER BY d.day",
    ),
    (
        "dialogue lines",
        "Dialogue,Date,Line,What it changed,What I learned,What I want next",
        # a chosen note is called as the lists call it now; one in the trash is not named
        "SELECT d.title, d.day, CASE WHEN json_extract(i.value, '$.kind') <> 'note'"
        " THEN json_extract(i.value, '$.text')"
        " ELSE coalesce(n.title, 'a note that is no longer here') END,"
        " json_extract(i.value, '$.changed'), json_extract(i.value, '$.learned'),"
        " json_extract(i.value, '$.next') FROM dialogues d,"
        " json_each(CASE WHEN d.sealed THEN '{}' ELSE d.content END, '$.items') i"
        " LEFT JOIN notes n ON json_extract(i.value, '$.kind') = 'note'"
        " AND n.id = json_extract(i.value, '$.ref') ORDER BY d.day, d.id, i.key",
    ),
    (
        "habits",
        "Name,How often,Days ticked",
        "SELECT h.name, h.cadence, (SELECT group_concat(day, ' ') FROM habit_checks c"
        " WHERE c.habit_id = h.id) FROM habits h ORDER BY h.position",
    ),
    (
        "mandala-charts",
        "Topic,Part,Step,Done,Changed@",
        "SELECT t.text, CASE WHEN d.place LIKE '_._' THEN p.text ELSE d.text END,"
        " CASE WHEN d.place LIKE '_._' THEN d.text END,"
        " CASE WHEN d.place LIKE '_._' AND (CASE WHEN k.id IS NOT NULL AND k.deleted_at IS NULL"
        " THEN k.status = 'done' ELSE coalesce(d.done, k.status = 'done', 0) END)"
        " THEN 'yes' END, m.updated_at FROM mandala_charts m"
        " LEFT JOIN mandala_cells t ON t.chart_id = m.id AND t.place = '0'"
        " LEFT JOIN mandala_cells d ON d.chart_id = m.id AND d.place <> '0' AND d.text <> ''"
        " LEFT JOIN mandala_cells p ON p.chart_id = m.id AND p.place = substr(d.place, 1, 1)"
        " LEFT JOIN tasks k ON k.id = d.task_id"
        " WHERE m.removed_at IS NULL ORDER BY t.text, m.id, d.place",
    ),
    (
        "renewals",
        "Name,Kind,Runs out,Every months#,Remind days before#,Cost,Note,Last renewed",
        "SELECT name, kind, due_on, every_months, remind_days, cost, note, renewed_on"
        " FROM renewals WHERE removed_at IS NULL ORDER BY due_on",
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
    (
        "task dependencies",
        "Task,Waits for",
        "SELECT t.title, o.title FROM task_dependencies d JOIN tasks t ON t.id = d.task_id"
        " JOIN tasks o ON o.id = d.depends_on WHERE t.deleted_at IS NULL AND o.deleted_at IS NULL"
        " ORDER BY t.title",
    ),
    (
        "links",
        "From kind,From,To kind,To",
        "WITH n(kind, id, name) AS (SELECT 'task', id, title FROM tasks WHERE deleted_at IS NULL"
        " UNION ALL SELECT 'note', id, title FROM notes"
        " UNION ALL SELECT 'meeting', id, title FROM meetings"
        " UNION ALL SELECT 'project', id, name FROM projects"
        " UNION ALL SELECT 'goal', id, title FROM goals"
        " UNION ALL SELECT 'document', id, title FROM documents"
        " UNION ALL SELECT 'person', id, name FROM people)"
        " SELECT l.source_type, coalesce(a.name, l.source_id), l.target_type,"
        " coalesce(b.name, l.target_id) FROM links l"
        " LEFT JOIN n a ON a.kind = l.source_type AND a.id = l.source_id"
        " LEFT JOIN n b ON b.kind = l.target_type AND b.id = l.target_id"
        " WHERE NOT (l.source_type = 'task' AND a.id IS NULL)"
        " AND NOT (l.target_type = 'task' AND b.id IS NULL) ORDER BY l.created_at, l.rowid",
    ),
    (
        "meeting notes",
        "Meeting,From@,Note",
        "SELECT m.title, m.start_at, n.title FROM meeting_notes mn"
        " JOIN meetings m ON m.id = mn.meeting_id JOIN notes n ON n.id = mn.note_id"
        " ORDER BY m.start_at",
    ),
    (
        # the owner's own lines on preparation sheets. Those of a meeting whose note is locked stay
        # out whatever was asked for: they are not locked, but what they were written for is
        "own lines",
        "Meeting,Person,Day@,Lines",
        "SELECT m.title, p.name, coalesce(m.start_at, d.updated_at), d.text FROM prepare_drafts d"
        " LEFT JOIN meetings m ON m.id = d.meeting_id LEFT JOIN people p ON p.id = d.person_id"
        " WHERE NOT EXISTS (SELECT 1 FROM meeting_notes mn"
        " LEFT JOIN notes n ON n.id = mn.note_id LEFT JOIN note_trash x ON x.id = mn.note_id"
        " WHERE mn.meeting_id = d.meeting_id"
        " AND coalesce(n.locked, json_extract(x.payload, '$.note.locked')))"
        " ORDER BY 3, 1, 2",
    ),
    (
        "meeting series",
        "Title,How often,Attending,Rating,Notes,Topic,Project",
        "SELECT s.title, s.cadence, s.default_status, s.rating, s.notes, t.name, p.name"
        " FROM meeting_series s LEFT JOIN topics t ON t.id = s.topic_id"
        " LEFT JOIN projects p ON p.id = s.project_id"
        " ORDER BY s.title COLLATE NOCASE",
    ),
    (
        "goal ties",
        "Goal,Tied to,Which",
        "SELECT g.title, 'project', p.name FROM goal_projects x JOIN goals g ON g.id = x.goal_id"
        " JOIN projects p ON p.id = x.project_id UNION ALL"
        " SELECT g.title, 'skill', s.name FROM goal_skills x JOIN goals g ON g.id = x.goal_id"
        " JOIN skills s ON s.id = x.skill_id UNION ALL"
        " SELECT g.title, 'career expectation', c.text FROM goal_expectations x"
        " JOIN goals g ON g.id = x.goal_id"
        " JOIN career_expectations c ON c.id = x.expectation_id ORDER BY 1, 2, 3",
    ),
    (
        "skill ratings",
        "Skill,Level,Note,Rated@",
        "SELECT s.name, r.level, r.note, r.rated_at FROM skill_ratings r"
        " JOIN skills s ON s.id = r.skill_id ORDER BY s.name COLLATE NOCASE, r.rated_at",
    ),
    (
        "skill evidence",
        "Skill,Evidence",
        "SELECT s.name, f.statement FROM skill_evidence e JOIN skills s ON s.id = e.skill_id"
        " JOIN facts f ON f.id = e.fact_id ORDER BY s.name COLLATE NOCASE",
    ),
    (
        "career evidence",
        "Expectation,Evidence,Note",
        "SELECT c.text, f.statement, e.note FROM evidence_links e"
        " JOIN career_expectations c ON c.id = e.expectation_id JOIN facts f ON f.id = e.fact_id"
        " ORDER BY c.level, c.position",
    ),
    (
        "sprint changes",
        "Sprint,Task,What,As,After the start,When@",
        "SELECT s.name, t.title, e.action, e.commitment,"
        " CASE WHEN e.after_start THEN 'yes' ELSE '' END, e.at FROM sprint_scope_events e"
        " JOIN sprints s ON s.id = e.sprint_id JOIN tasks t ON t.id = e.task_id"
        " WHERE t.deleted_at IS NULL ORDER BY e.at, e.id",
    ),
    (
        "boards",
        "Title,Starred,Template,Filed under,Created@,Changed@",
        "SELECT b.title, CASE WHEN b.starred THEN 'yes' ELSE '' END,"
        " CASE WHEN b.is_template THEN 'yes' ELSE '' END, coalesce(p.name, a.name),"
        " b.created_at, b.updated_at FROM boards b LEFT JOIN projects p ON p.id = b.project_id"
        " LEFT JOIN note_areas a ON a.id = b.area_id"
        " WHERE b.deleted_at IS NULL ORDER BY b.title COLLATE NOCASE, b.created_at",
    ),
]

_MEETINGS = (
    "SELECT m.title, m.start_at, m.end_at, m.kind, m.all_day, m.location, m.organizer,"
    " m.cancelled, m.note, m.status, m.attended_minutes, m.rating, t.name AS topic,"
    " (SELECT group_concat(p.name, ', ')"
    " FROM meeting_people mp JOIN people p ON p.id = mp.person_id WHERE mp.meeting_id = m.id)"
    " AS who, (SELECT max(coalesce(n.locked, json_extract(x.payload, '$.note.locked')))"
    " FROM meeting_notes mn LEFT JOIN notes n ON n.id = mn.note_id"
    " LEFT JOIN note_trash x ON x.id = mn.note_id"  # a deleted locked note keeps its box out too
    " WHERE mn.meeting_id = m.id) AS locked,"
    " (SELECT p.name FROM projects p WHERE p.id = CASE WHEN m.project_own THEN m.project_id"
    " ELSE (SELECT s.project_id FROM meeting_series s WHERE s.series_key = m.series_key) END)"
    " AS project FROM meetings m LEFT JOIN topics t ON t.id = m.topic_id"
    " ORDER BY m.start_at"
)


class ExportRows:
    def __init__(self, db_path: Path, data_dir: Path) -> None:
        self._db = db_path
        self._data = data_dir

    def size(self, include_locked: bool) -> int:
        """About how many bytes go into an export: pictures and files on disk, and the texts."""
        total = 0
        for folder in ("note-files", "boards"):
            for path in (self._data / folder).rglob("*"):
                if (include_locked or "locked" not in path.parts) and path.is_file():
                    total += path.stat().st_size
        conn = connect(self._db)
        try:
            row = conn.execute(
                "SELECT (SELECT coalesce(sum(size_bytes), 0) FROM documents)"
                " + (SELECT coalesce(sum(length(CAST(body AS BLOB))), 0) FROM notes)"
                " + (SELECT coalesce(sum(length(CAST(body AS BLOB))), 0) FROM book_nodes)"
                " + (SELECT coalesce(sum(length(CAST(body AS BLOB))), 0) FROM scratch_pads)"
            ).fetchone()
            return total + int(row[0])
        finally:
            conn.close()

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
                        m["status"] or "",
                        "" if m["attended_minutes"] is None else m["attended_minutes"],
                        "" if m["rating"] is None else m["rating"],
                        m["project"] or "",
                    ]
                )
            head = (
                "Title,From,To,Kind,All day,Where,Organizer,People,Topic,Cancelled,Notes box,"
                "Attending,Minutes attended,Rating,Project"
            )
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
