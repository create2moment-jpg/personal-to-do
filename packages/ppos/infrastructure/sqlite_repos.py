"""SQLite implementations of the application ports."""

from __future__ import annotations

import json
import re
import sqlite3
import tempfile
import threading
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, ClassVar

from ppos.application.ports import (
    Actor,
    NoteQuery,
    NoteText,
    PointRow,
    SearchGaps,
    SearchHit,
    SearchWords,
    TaskQuery,
    TaskText,
)
from ppos.domain.daily import DailyPlan, DailyReview
from ppos.domain.locks import SEALED_PREFIX
from ppos.domain.md_links import without_stored
from ppos.domain.note_marks import marked
from ppos.domain.note_points import points
from ppos.domain.note_properties import made_of
from ppos.domain.notes import (
    EntityType,
    Link,
    Note,
    NoteKind,
    NoteSummary,
    NoteVersion,
    inline_tags,
    without_mark_words,
)
from ppos.domain.pictures import Picture, pictures_in
from ppos.domain.projects import Project, ProjectKind, ProjectStatus
from ppos.domain.search_query import SearchQuery
from ppos.domain.task_links import without_links
from ppos.domain.tasks import Priority, Task, TaskKind, TaskStatus, TreeRow
from ppos.infrastructure.db import connect, fold_in_the_log, out_of_room, using
from ppos.infrastructure.leftovers import MERGE_SEARCH_INDEX
from ppos.infrastructure.mention_sql import HAS_UNUSUAL_SQL, phrase_query
from ppos.infrastructure.old_titles import forget_titles
from ppos.infrastructure.restore_count import DataRestoredError, let_in_at, read_restore_epoch
from ppos.infrastructure.search_similar import TitleWords, similar_match
from ppos.infrastructure.search_sql import UNLOCKED, index_clause, resolve
from ppos.infrastructure.sqlite_board_versions import SqliteBoardVersionRepository
from ppos.infrastructure.sqlite_boards import SqliteBoardRepository
from ppos.infrastructure.sqlite_book import SqliteBookRepository
from ppos.infrastructure.sqlite_career import SqliteCareerRepository
from ppos.infrastructure.sqlite_checklists import SqliteChecklistRepository
from ppos.infrastructure.sqlite_dialogues import SqliteDialogueRepository
from ppos.infrastructure.sqlite_documents import SqliteDocumentRepository
from ppos.infrastructure.sqlite_embeddings import SqliteEmbeddingStore
from ppos.infrastructure.sqlite_facts import SqliteFactRepository
from ppos.infrastructure.sqlite_goals import SqliteGoalRepository
from ppos.infrastructure.sqlite_habits import SqliteHabitRepository
from ppos.infrastructure.sqlite_locks import SqliteLockKeyRepository
from ppos.infrastructure.sqlite_mandala import SqliteMandalaRepository
from ppos.infrastructure.sqlite_note_homes import (
    SqliteNoteHomeRepository,
    note_order,
    note_page,
    note_where,
    rehome_payload,
)
from ppos.infrastructure.sqlite_note_properties import SqliteNotePropertyRepository
from ppos.infrastructure.sqlite_picture_text import SqlitePictureText
from ppos.infrastructure.sqlite_pictures import SqlitePictureUses
from ppos.infrastructure.sqlite_planning import (
    SqliteMeetingRepository,
    SqlitePeopleRepository,
    SqliteSettingsRepository,
    SqliteSprintRepository,
    SqliteTopicRepository,
    SqliteWeeklyPlanRepository,
)
from ppos.infrastructure.sqlite_project_activity import SqliteProjectActivity
from ppos.infrastructure.sqlite_project_pages import SqliteProjectPages
from ppos.infrastructure.sqlite_references import SqliteReferences
from ppos.infrastructure.sqlite_renewals import SqliteRenewalRepository
from ppos.infrastructure.sqlite_reviews import SqliteReviewRepository
from ppos.infrastructure.sqlite_scratch import SqliteScratchRepository
from ppos.infrastructure.sqlite_skills import SqliteSkillRepository
from ppos.infrastructure.sqlite_workflows import SqliteWorkflowRunRepository
from ppos.infrastructure.task_sql import NOT_A_SUBTASK, WAITS


def _ts(value: datetime | None) -> str | None:
    return value.astimezone(timezone.utc).isoformat() if value else None


def _dt(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value else None


def _d(value: str | None) -> date | None:
    return date.fromisoformat(value) if value else None


def _ds(value: date | None) -> str | None:
    return value.isoformat() if value else None


_TASK_COLS = (
    "id, title, description, notes, status, priority, estimate_minutes, actual_minutes, "
    "project_id, area, parent_id, tags, due_date, scheduled_date, recurrence, position, "
    "created_at, updated_at, completed_at, sprint_id, commitment, goal_id, deleted_at, "
    "timebox_start, repeat_anchor, kind, outline_position, with_person_id, with_since"
)


# What a read selects: the stored columns plus the parent's kind (a subtask is a task under a task).
_TASK_SELECT = (
    "id, title, description, notes, status, priority, estimate_minutes, actual_minutes, "
    "project_id, area, parent_id, tags, due_date, scheduled_date, recurrence, position, "
    "created_at, updated_at, completed_at, sprint_id, commitment, goal_id, deleted_at, "
    "timebox_start, repeat_anchor, kind, outline_position, with_person_id, with_since, "
    "(SELECT p.kind FROM tasks p WHERE p.id = tasks.parent_id) AS parent_kind"
)


def _task_row(t: Task) -> tuple[Any, ...]:
    return (
        t.id, t.title, t.description, t.notes, t.status.value, int(t.priority),
        t.estimate_minutes, t.actual_minutes, t.project_id, t.area, t.parent_id,
        json.dumps(t.tags), _ds(t.due_date), _ds(t.scheduled_date), t.recurrence,
        t.position, _ts(t.created_at), _ts(t.updated_at), _ts(t.completed_at),
        t.sprint_id, t.commitment, t.goal_id, _ts(t.deleted_at), t.timebox_start,
        _ds(t.repeat_anchor), t.kind.value, t.outline_position, t.with_person_id, _ts(t.with_since),
    )  # fmt: skip


def _task_from(row: sqlite3.Row) -> Task:
    created = _dt(row["created_at"])
    updated = _dt(row["updated_at"])
    assert created is not None and updated is not None
    return Task(
        id=row["id"],
        title=row["title"],
        description=row["description"],
        notes=row["notes"],
        status=TaskStatus(row["status"]),
        priority=Priority(row["priority"]),
        estimate_minutes=row["estimate_minutes"],
        actual_minutes=row["actual_minutes"],
        project_id=row["project_id"],
        area=row["area"],
        parent_id=row["parent_id"],
        tags=json.loads(row["tags"]),
        due_date=_d(row["due_date"]),
        scheduled_date=_d(row["scheduled_date"]),
        recurrence=row["recurrence"],
        position=row["position"],
        created_at=created,
        updated_at=updated,
        completed_at=_dt(row["completed_at"]),
        sprint_id=row["sprint_id"],
        commitment=row["commitment"],
        goal_id=row["goal_id"],
        deleted_at=_dt(row["deleted_at"]),
        timebox_start=row["timebox_start"],
        repeat_anchor=_d(row["repeat_anchor"]),
        kind=TaskKind(row["kind"]),
        outline_position=row["outline_position"],
        with_person_id=row["with_person_id"],
        with_since=_dt(row["with_since"]),
        parent_kind=TaskKind(row["parent_kind"]) if row["parent_kind"] else None,
    )


class SqliteTaskRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def add(self, task: Task) -> None:
        if task.outline_position <= 0:  # not placed: last among its siblings
            task.outline_position = self.max_outline_position(task.parent_id) + 1
        placeholders = ",".join("?" * len(_TASK_COLS.split(",")))  # derived, never hard-coded
        self._c.execute(
            f"INSERT INTO tasks ({_TASK_COLS}) VALUES ({placeholders})", _task_row(task)
        )

    def get(self, task_id: str) -> Task | None:
        row = self._c.execute(
            f"SELECT {_TASK_SELECT} FROM tasks WHERE id = ?", (task_id,)
        ).fetchone()
        return _task_from(row) if row else None

    def update(self, task: Task) -> None:
        cols = [c.strip() for c in _TASK_COLS.split(",")][1:]
        assignments = ", ".join(f"{c} = ?" for c in cols)
        values = _task_row(task)
        self._c.execute(f"UPDATE tasks SET {assignments} WHERE id = ?", (*values[1:], task.id))

    def delete(self, task_id: str) -> None:
        self._c.execute("DELETE FROM tasks WHERE id = ?", (task_id,))

    def purge_ids(self, ids: list[str]) -> None:
        """Delete exactly these tasks. Deleting a parent takes its subtasks along in the database,
        so a subtask that is not named here is made a task of its own first."""
        named = set(ids)
        for tid in ids:
            for (child,) in self._c.execute(
                "SELECT id FROM tasks WHERE parent_id = ?", (tid,)
            ).fetchall():
                if child not in named:
                    self._c.execute("UPDATE tasks SET parent_id = NULL WHERE id = ?", (child,))
        for tid in ids:
            self.delete(tid)

    @staticmethod
    def _where(query: TaskQuery) -> tuple[str, list[Any]]:
        where: list[str] = []
        args: list[Any] = []
        if query.statuses:
            where.append(f"status IN ({','.join('?' * len(query.statuses))})")
            args.extend(s.value for s in query.statuses)
        if query.scheduled_date is not None:
            where.append("scheduled_date = ?")
            args.append(query.scheduled_date.isoformat())
        if query.scheduled_before is not None:
            where.append("scheduled_date < ?")
            args.append(query.scheduled_before.isoformat())
        if query.unscheduled_only:
            where.append("scheduled_date IS NULL")
        if query.project_id is not None:
            where.append("project_id = ?")
            args.append(query.project_id)
        if query.stuck is not None:
            where.append(WAITS if query.stuck else f"NOT {WAITS}")
        if query.kinds:
            where.append(f"kind IN ({','.join('?' * len(query.kinds))})")
            args.extend(k.value for k in query.kinds)
        if query.parent_id is not None:
            where.append("parent_id = ?")
            args.append(query.parent_id)
        elif query.top_level_only or query.plannable_only:
            # not a step of another task: loose, or filed under an initiative, epic or story
            where.append(NOT_A_SUBTASK)
        if query.plannable_only:
            # an initiative, epic or story is only planned when it is scheduled directly
            where.append("(kind = 'task' OR scheduled_date IS NOT NULL)")
        where.append("deleted_at IS NOT NULL" if query.trashed else "deleted_at IS NULL")
        if query.with_person_id is not None:
            where.append("with_person_id = ?")
            args.append(query.with_person_id)
        if query.with_somebody:
            where.append("with_person_id IS NOT NULL")
        if query.goal_id is not None:
            where.append("goal_id = ?")
            args.append(query.goal_id)
        if query.sprint_id is not None:
            where.append("sprint_id = ?")
            args.append(query.sprint_id)
        if query.scheduled_from is not None:
            where.append("scheduled_date >= ?")
            args.append(query.scheduled_from.isoformat())
        if query.scheduled_to is not None:
            where.append("scheduled_date <= ?")
            args.append(query.scheduled_to.isoformat())
        if query.due_from is not None:
            where.append("due_date >= ?")
            args.append(query.due_from.isoformat())
        if query.due_to is not None:
            where.append("due_date <= ?")
            args.append(query.due_to.isoformat())
        if query.completed_from is not None:
            where.append("completed_at >= ?")
            args.append(_ts(query.completed_from))
        if query.completed_to is not None:
            where.append("completed_at < ?")
            args.append(_ts(query.completed_to))
        if query.tag is not None:
            where.append("EXISTS (SELECT 1 FROM json_each(tasks.tags) WHERE value = ?)")
            args.append(query.tag.lower())
        if query.text:
            needle = query.text.strip().lower()
            if needle.startswith("#") and len(needle) > 1:
                where.append("EXISTS (SELECT 1 FROM json_each(tasks.tags) WHERE value = ?)")
                args.append(needle[1:])
            elif needle:
                escaped = needle.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                where.append(
                    "(lower(title) LIKE ? ESCAPE '\\' OR EXISTS ("
                    "SELECT 1 FROM json_each(tasks.tags) WHERE value LIKE ? ESCAPE '\\'))"
                )
                args += [f"%{escaped}%", f"%{escaped}%"]
        return (f"WHERE {' AND '.join(where)}" if where else ""), args

    _ORDERS: ClassVar[dict[str, str]] = {
        "priority": "priority, position, created_at",
        "due": "due_date IS NULL, due_date, priority, position",
        "newest": "created_at DESC",
        "completed": "completed_at DESC",
        # what comes next: the planned ones (by their day), then the backlog by priority
        "next": (
            "status <> 'planned', scheduled_date IS NULL, scheduled_date, priority, created_at DESC"
        ),
    }

    _DEFAULT_ORDER = (
        "CASE status WHEN 'in_progress' THEN 0 WHEN 'planned' THEN 1 "
        "WHEN 'blocked' THEN 2 WHEN 'backlog' THEN 3 ELSE 4 END, "
        "position, priority, created_at"
    )

    def find(self, query: TaskQuery) -> list[Task]:
        clause, args = self._where(query)
        order = self._ORDERS.get(query.order or "", self._DEFAULT_ORDER)
        sql = f"SELECT {_TASK_SELECT} FROM tasks {clause} ORDER BY {order} LIMIT ? OFFSET ?"
        rows = self._c.execute(sql, (*args, query.limit, query.offset)).fetchall()
        return [_task_from(r) for r in rows]

    def count(self, query: TaskQuery) -> int:
        clause, args = self._where(query)
        return int(self._c.execute(f"SELECT count(*) FROM tasks {clause}", args).fetchone()[0])

    # The trash lists the items you deleted (a subtask that went with its parent is not listed
    # apart), newest first, one page at a time.
    _TRASH_ROOT = (
        "deleted_at IS NOT NULL AND (parent_id IS NULL OR parent_id NOT IN"
        " (SELECT id FROM tasks WHERE deleted_at IS NOT NULL))"
    )

    def trash_roots(self, limit: int, offset: int) -> list[Task]:
        rows = self._c.execute(
            f"SELECT {_TASK_SELECT} FROM tasks WHERE {self._TRASH_ROOT}"
            " ORDER BY deleted_at DESC, id LIMIT ? OFFSET ?",
            (limit, offset),
        ).fetchall()
        return [_task_from(r) for r in rows]

    def trash_counts(self) -> tuple[int, int]:
        """(items shown in the trash, every trashed row including subtasks)."""
        roots = self._c.execute(f"SELECT count(*) FROM tasks WHERE {self._TRASH_ROOT}").fetchone()
        total = self._c.execute(
            "SELECT count(*) FROM tasks WHERE deleted_at IS NOT NULL"
        ).fetchone()
        return int(roots[0]), int(total[0])

    def trashed_stamps(self) -> list[tuple[str, str]]:
        """Every trashed row as (id, deleted_at), deepest first (no row before the rows below it)."""
        rows = self._c.execute(
            "SELECT id, deleted_at FROM tasks WHERE deleted_at IS NOT NULL"
            " ORDER BY parent_id IS NULL"
        )
        return [(r[0], r[1]) for r in rows]

    def blocked_ids(self) -> set[str]:
        """Open tasks that wait for at least one unfinished dependency."""
        rows = self._c.execute(
            "SELECT DISTINCT d.task_id FROM task_dependencies d"
            " JOIN tasks me ON me.id = d.task_id JOIN tasks dep ON dep.id = d.depends_on"
            " WHERE me.status <> 'done' AND me.deleted_at IS NULL"
            " AND dep.status <> 'done' AND dep.deleted_at IS NULL"
        )
        return {r[0] for r in rows}

    # The live items of the roadmap: initiatives, epics and stories, and everything below them.
    _ROADMAP_IDS = (
        "WITH RECURSIVE d(id) AS ("
        " SELECT id FROM tasks WHERE deleted_at IS NULL AND (kind <> 'task'{loose})"
        " UNION SELECT t.id FROM d CROSS JOIN tasks t ON t.parent_id = d.id"
        " WHERE t.deleted_at IS NULL)"
    )
    _LOOSE = " OR (parent_id IS NULL AND status <> 'done')"
    _TREE_SELECT = (
        "SELECT id, parent_id, kind, title, status, estimate_minutes, scheduled_date, due_date"
        " FROM tasks"
    )
    _TREE_ORDER = " ORDER BY outline_position, created_at, rowid"

    def roadmap_items(self, include_loose: bool = False) -> list[Task]:
        """Every live item of the roadmap, by id; ``include_loose``: also the open tasks filed
        under nothing, with their steps."""
        ids = self._ROADMAP_IDS.format(loose=self._LOOSE if include_loose else "")
        rows = self._c.execute(
            f"{ids} SELECT {_TASK_SELECT} FROM tasks WHERE id IN (SELECT id FROM d) ORDER BY id"
        ).fetchall()
        return [_task_from(r) for r in rows]

    def roadmap_rows(self) -> list[TreeRow]:
        """The same items, lightly, in outline order: what the breadcrumb trails need."""
        ids = self._ROADMAP_IDS.format(loose="")
        return self._tree(f"{ids} {self._TREE_SELECT} WHERE id IN (SELECT id FROM d)")

    def nested_rows(self) -> list[TreeRow]:
        """The live tasks that sit under another item or hold one, lightly: what the rollups need.
        A loose task adds nothing to anybody, and nearly all tasks are loose."""
        return self._tree(
            f"{self._TREE_SELECT} WHERE deleted_at IS NULL AND (parent_id > ''"
            " OR id IN (SELECT parent_id FROM tasks WHERE parent_id > ''))"
        )

    def _tree(self, sql: str) -> list[TreeRow]:
        return [
            TreeRow(r[0], r[1], TaskKind(r[2]), r[3], TaskStatus(r[4]), r[5], _d(r[6]), _d(r[7]))
            for r in self._c.execute(sql + self._TREE_ORDER)
        ]

    def unestimated_ids(self) -> list[str]:
        rows = self._c.execute(
            "SELECT id FROM tasks WHERE deleted_at IS NULL AND status <> 'done' AND kind = 'task'"
            f" AND coalesce(estimate_minutes, 0) = 0 AND {NOT_A_SUBTASK} AND NOT EXISTS"
            " (SELECT 1 FROM tasks k WHERE k.parent_id = tasks.id AND k.deleted_at IS NULL)"
            f" ORDER BY {self._DEFAULT_ORDER}"
        )
        return [r[0] for r in rows]

    def open_texts(self, naming: Sequence[str] = ()) -> list[TaskText]:
        # For a few names, leave out in the database what cannot name them: each name's longest
        # word has to stand there. SQLite folds only ASCII, so other names are not narrowed.
        words = [max(n.split(), key=len).lower() for n in naming if n.split()]
        where, args = "", []
        if words and all(w.isascii() for w in words):
            either = "instr(lower(title), ?) OR instr(lower(description), ?)"
            where = f" AND ({' OR '.join([either] * len(words))})"
            args = [w for w in words for _ in range(2)]
        rows = self._c.execute(
            "SELECT id, title, description, status, due_date FROM tasks WHERE deleted_at IS NULL"
            f" AND status <> 'done'{where} ORDER BY {self._DEFAULT_ORDER}",
            args,
        )
        return [TaskText(r[0], r[1], r[2], TaskStatus(r[3]), _d(r[4])) for r in rows]

    def project_stats(self) -> dict[str, tuple[int, int]]:
        """Per project: (open, done) top-level tasks that are not in the trash."""
        rows = self._c.execute(
            "SELECT project_id, sum(status <> 'done'), sum(status = 'done') FROM tasks"
            f" WHERE project_id IS NOT NULL AND {NOT_A_SUBTASK} AND kind = 'task' AND deleted_at IS NULL"
            " GROUP BY project_id"
        )
        return {r[0]: (int(r[1]), int(r[2])) for r in rows}

    def waiting_on(self, task_ids: list[str]) -> dict[str, list[str]]:
        """For each of these tasks, the titles of the unfinished tasks it waits for."""
        out: dict[str, list[str]] = {}
        if not task_ids:
            return out
        rows = self._c.execute(
            "SELECT d.task_id, dep.title FROM task_dependencies d"
            " JOIN tasks dep ON dep.id = d.depends_on"
            f" WHERE d.task_id IN ({','.join('?' * len(task_ids))})"
            " AND dep.status <> 'done' AND dep.deleted_at IS NULL ORDER BY dep.created_at",
            task_ids,
        )
        for task_id, title in rows:
            out.setdefault(task_id, []).append(title)
        return out

    def spawned_followup(self, task_id: str) -> str | None:
        row = self._c.execute(
            "SELECT entity_id FROM audit_log WHERE entity_type = 'task' AND action = 'repeat'"
            " AND json_extract(details, '$.from') = ? ORDER BY id DESC LIMIT 1",
            (task_id,),
        ).fetchone()
        return str(row[0]) if row else None

    def repeat_followups(self) -> dict[str, str]:
        rows = self._c.execute(
            "SELECT json_extract(details, '$.from'), entity_id FROM audit_log"
            " WHERE entity_type = 'task' AND action = 'repeat' ORDER BY id"
        )
        return {str(r[0]): str(r[1]) for r in rows}

    def dependencies(self) -> dict[str, set[str]]:
        edges: dict[str, set[str]] = {}
        for task_id, dep in self._c.execute("SELECT task_id, depends_on FROM task_dependencies"):
            edges.setdefault(task_id, set()).add(dep)
        return edges

    def dependencies_of(self, task_id: str) -> list[str]:
        rows = self._c.execute(
            "SELECT depends_on FROM task_dependencies WHERE task_id = ?", (task_id,)
        ).fetchall()
        return [r[0] for r in rows]

    def add_dependency(self, task_id: str, depends_on: str) -> None:
        self._c.execute(
            "INSERT OR IGNORE INTO task_dependencies (task_id, depends_on) VALUES (?, ?)",
            (task_id, depends_on),
        )

    def remove_dependency(self, task_id: str, depends_on: str) -> None:
        self._c.execute(
            "DELETE FROM task_dependencies WHERE task_id = ? AND depends_on = ?",
            (task_id, depends_on),
        )

    def max_outline_position(self, parent_id: str | None) -> float:
        row = self._c.execute(
            "SELECT max(outline_position) FROM tasks WHERE parent_id IS ?", (parent_id,)
        ).fetchone()
        return float(row[0] or 0)

    def descendant_ids(
        self, task_id: str, *, trashed: bool = False, stamp: datetime | None = None
    ) -> list[str]:
        """Every item below this one, however deep and however many (no paging cap). ``trashed``:
        walk the trash instead of the live tree; ``stamp``: only what was deleted at that instant."""
        cond = "deleted_at IS NOT NULL" if trashed else "deleted_at IS NULL"
        args: list[Any] = []
        if trashed and stamp is not None:
            cond += " AND deleted_at = ?"
            args.append(_ts(stamp))
        rows = self._c.execute(
            "WITH RECURSIVE d(id) AS ("
            f" SELECT id FROM tasks WHERE parent_id = ? AND {cond}"
            f" UNION SELECT t.id FROM tasks t JOIN d ON t.parent_id = d.id WHERE t.{cond}"
            ") SELECT id FROM d",
            (task_id, *args, *args),
        ).fetchall()
        return [r[0] for r in rows]

    def max_position(self, status: TaskStatus, day: date | None) -> float:
        row = self._c.execute(
            "SELECT max(position) FROM tasks WHERE status = ? AND scheduled_date IS ?",
            (status.value, _ds(day)),
        ).fetchone()
        return float(row[0] or 0)


class SqliteProjectRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    @staticmethod
    def _from(row: sqlite3.Row) -> Project:
        created, updated = _dt(row["created_at"]), _dt(row["updated_at"])
        assert created is not None and updated is not None
        return Project(
            id=row["id"], name=row["name"], description=row["description"], area=row["area"],
            status=ProjectStatus(row["status"]), color=row["color"],
            created_at=created, updated_at=updated, emoji=row["emoji"],
            kind=ProjectKind(row["kind"]), next_step=row["next_step"],
        )  # fmt: skip

    def add(self, project: Project) -> None:
        self._c.execute(
            "INSERT INTO projects (id, name, description, area, status, color, created_at,"
            " updated_at, emoji, kind, next_step) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (project.id, project.name, project.description, project.area, project.status.value,
             project.color, _ts(project.created_at), _ts(project.updated_at), project.emoji,
             project.kind.value, project.next_step),
        )  # fmt: skip

    def get(self, project_id: str) -> Project | None:
        row = self._c.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        return self._from(row) if row else None

    def find_by_name(self, name: str) -> Project | None:
        row = self._c.execute(
            "SELECT * FROM projects WHERE lower(name) = lower(?)", (" ".join(name.split()),)
        ).fetchone()
        return self._from(row) if row else None

    def update(self, project: Project) -> None:
        self._c.execute(
            "UPDATE projects SET name=?, description=?, area=?, status=?, color=?, updated_at=?,"
            " emoji=?, kind=?, next_step=? WHERE id=?",
            (project.name, project.description, project.area, project.status.value,
             project.color, _ts(project.updated_at), project.emoji, project.kind.value,
             project.next_step, project.id),
        )  # fmt: skip

    def delete(self, project_id: str) -> None:
        # a meeting given this project itself follows its series again (B-179)
        self._c.execute("UPDATE meetings SET project_own = 0 WHERE project_id = ?", (project_id,))
        self._c.execute("DELETE FROM projects WHERE id = ?", (project_id,))

    def find(self, include_archived: bool = False) -> list[Project]:
        sql = "SELECT * FROM projects"
        if not include_archived:
            sql += " WHERE status <> 'archived'"
        return [self._from(r) for r in self._c.execute(sql + " ORDER BY lower(name)")]


class SqliteNoteRepository:
    def __init__(self, conn: sqlite3.Connection, shown: set[Picture] | None = None) -> None:
        self._c = conn
        self._shown = set() if shown is None else shown  # pictures in what is stored readably

    def replace_links(
        self, source_id: str, links: list[tuple[str, str, str | None, str | None, int]]
    ) -> set[str]:
        lost = self._c.execute(
            "DELETE FROM note_links WHERE source_id = ? RETURNING target_key", (source_id,)
        ).fetchall()
        self._c.executemany(
            "INSERT INTO note_links (source_id, target_key, target, heading, alias, position)"
            " VALUES (?,?,?,?,?,?)",
            [(source_id, *link) for link in links],
        )
        return {r[0] for r in lost} - {link[0] for link in links}

    def links_from(self, source_id: str) -> list[tuple[str, str, str | None, str | None]]:
        rows = self._c.execute(
            "SELECT target_key, target, heading, alias FROM note_links WHERE source_id = ?"
            " ORDER BY position",
            (source_id,),
        )
        return [(r[0], r[1], r[2], r[3]) for r in rows]

    def sources_linking(self, target_key: str) -> list[str]:
        rows = self._c.execute(
            "SELECT DISTINCT source_id FROM note_links WHERE target_key = ?", (target_key,)
        )
        return [r[0] for r in rows]

    def all_links(self) -> list[tuple[str, str]]:
        return [
            (r[0], r[1]) for r in self._c.execute("SELECT source_id, target_key FROM note_links")
        ]

    def linking_texts(self, target_key: str) -> list[NoteText]:
        """The notes with a [[link]] to this title (one query, however many there are)."""
        return self._texts(
            "id IN (SELECT source_id FROM note_links WHERE target_key = ?)", (target_key,)
        )

    def texts(self, ids: list[str]) -> list[NoteText]:
        return self._texts("id IN (SELECT value FROM json_each(?))", (json.dumps(ids),))

    def holding(self, fragment: str) -> list[NoteText]:
        """Notes that are not locked and whose text has these letters, newest first."""
        return self._texts("locked = 0 AND instr(body, ?) > 0", (fragment,))

    def mention_candidates(self, title: str) -> list[NoteText]:
        """Every note whose text may name ``title`` (some do not: the domain rule decides), newest
        first. Never misses one; see ``mention_sql``."""
        phrase = phrase_query(title)
        if phrase is None:
            return self._texts("1", ())
        return self._texts(
            "id IN (SELECT entity_id FROM search_index WHERE search_index MATCH ?"
            " AND entity_type = 'note' UNION ALL"
            f" SELECT id FROM notes INDEXED BY ix_notes_unusual WHERE {HAS_UNUSUAL_SQL})",
            (phrase,),
        )

    def _texts(self, where: str, args: tuple[str, ...]) -> list[NoteText]:
        rows = self._c.execute(
            "SELECT id, title, CASE WHEN locked THEN '' ELSE body END, updated_at FROM notes"
            f" WHERE {where} ORDER BY updated_at DESC, rowid",
            args,
        )
        return [NoteText(r[0], r[1], r[2], r[3]) for r in rows]

    def link_count(self) -> int:
        return int(self._c.execute("SELECT count(*) FROM note_links").fetchone()[0])

    def titles(self) -> list[tuple[str, str, str, str]]:
        rows = self._c.execute(
            "SELECT id, title, kind, updated_at FROM notes ORDER BY updated_at DESC, rowid"
        )
        return [(r[0], r[1], r[2], r[3]) for r in rows]

    def lock_titles(self) -> list[tuple[str, str, bool]]:
        rows = self._c.execute("SELECT id, title, locked FROM notes")
        return [(r[0], r[1], bool(r[2])) for r in rows]

    @staticmethod
    def _from(row: sqlite3.Row) -> Note:
        created, updated = _dt(row["created_at"]), _dt(row["updated_at"])
        assert created is not None and updated is not None
        locked = bool(row["locked"])
        return Note(
            id=row["id"], title=row["title"], body="" if locked else row["body"],
            kind=NoteKind(row["kind"]), locked=locked, sealed=locked,
            starred=bool(row["starred"]), rev=row["rev"],
            project_id=row["project_id"], note_date=_d(row["note_date"]),
            home=row["home"], area_id=row["area_id"],
            tags=json.loads(row["tags"]), version=row["version"],
            inline_tags=json.loads(row["inline_tags"] or "[]"),
            last_snapshot_at=_dt(row["last_snapshot_at"]), created_at=created, updated_at=updated,
        )  # fmt: skip

    @staticmethod
    def _inline_json(note: Note) -> str:
        """The #tags in the text (a locked note's body is ciphertext: none)."""
        return json.dumps([] if note.locked else inline_tags(note.body))

    def add(self, note: Note) -> None:
        self._shown |= pictures_in(note.body)
        self._c.execute(
            "INSERT INTO notes (id, title, body, kind, project_id, note_date, tags, version,"
            " last_snapshot_at, created_at, updated_at, inline_tags, home, area_id)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (note.id, note.title, note.body, note.kind.value, note.project_id,
             _ds(note.note_date), json.dumps(note.tags), note.version,
             _ts(note.last_snapshot_at), _ts(note.created_at), _ts(note.updated_at),
             self._inline_json(note), note.home, note.area_id),
        )  # fmt: skip
        self._index(note.id, note.body, note.locked)

    def get(self, note_id: str) -> Note | None:
        row = self._c.execute(
            "SELECT *, EXISTS (SELECT 1 FROM dialogue_pages p WHERE p.note_id = notes.id)"
            " AS dialogue_page FROM notes WHERE id = ?",
            (note_id,),
        ).fetchone()
        if not row:
            return None
        note = self._from(row)
        note.dialogue_page = bool(row["dialogue_page"])
        return note

    def update(self, note: Note) -> None:
        # A locked note's body column holds ciphertext and changes only through set_body.
        body = "" if note.locked else ", body=?, inline_tags=?"
        if not note.locked:
            self._shown |= pictures_in(note.body)
        self._c.execute(
            f"UPDATE notes SET title=?{body}, kind=?, project_id=?, home=?, area_id=?, note_date=?,"
            " tags=?, version=?, last_snapshot_at=?, updated_at=?, rev=? WHERE id=? AND locked = ?",
            (note.title, *(() if note.locked else (note.body, self._inline_json(note))),
             note.kind.value,
             note.project_id, note.home, note.area_id, _ds(note.note_date),
             json.dumps(note.tags), note.version,
             _ts(note.last_snapshot_at), _ts(note.updated_at), note.rev, note.id,
             int(note.locked)),
        )  # fmt: skip
        if not note.locked:
            self._index(note.id, note.body, False)

    def sealed_body(self, note_id: str) -> str:
        row = self._c.execute("SELECT body FROM notes WHERE id = ?", (note_id,)).fetchone()
        return str(row[0]) if row else ""

    def set_body(self, note_id: str, body: str, locked: bool) -> None:
        # a sealed body has no readable #tags; an opened one is read again
        tags = "[]" if locked else json.dumps(inline_tags(body))
        self._shown |= pictures_in(body)
        self._c.execute(
            "UPDATE notes SET body = ?, locked = ?, inline_tags = ? WHERE id = ?",
            (body, int(locked), tags, note_id),
        )
        self._index(note_id, body, locked)

    def _index(self, note_id: str, body: str, locked: bool) -> None:
        """What is made from a note's text besides the triggers: its checklist lines (B-121), and
        the search row without the characters of task links. Every write of a text comes here, so
        a locked note never has either."""
        self._c.execute("DELETE FROM note_points WHERE note_id = ?", (note_id,))
        if locked:
            return
        self._c.executemany(
            "INSERT INTO note_points (note_id, position, heading, text, done, task, digest, names)"
            " VALUES (?,?,?,?,?,?,?,?)",
            [
                (
                    note_id,
                    p.position,
                    p.heading,
                    p.text,
                    int(p.done),
                    p.task,
                    p.digest,
                    json.dumps(p.names),
                )
                for p in points(body)
            ]
            + [
                (
                    note_id,
                    -p.position - 1,  # a marked line (B-155), see domain/note_marks
                    p.heading,
                    "".join("{" + m + "}" for m in p.marks) + p.text,
                    int(p.checklist),
                    None,
                    p.digest,
                    json.dumps(p.names),
                )
                for p in marked(body)
            ],
        )
        if "](#/task/" in body:  # the trigger has written the row with the links
            row = self._c.execute(
                "SELECT rowid, body FROM search_index WHERE rowid = (SELECT entry"
                " FROM search_index_rows WHERE entity_type = 'note' AND entity_id = ?)",
                (note_id,),
            ).fetchone()
            if row:
                self._c.execute(
                    "UPDATE search_index SET body = ? WHERE rowid = ?",
                    (without_links(row[1]), row[0]),
                )

    def index_pending(self) -> bool:
        return (
            self._c.execute("SELECT 1 FROM upgrade_steps WHERE name = 'note_points'").fetchone()
            is not None
        )

    def locked_ids(self) -> list[str]:
        return [r[0] for r in self._c.execute("SELECT id FROM notes WHERE locked = 1")]

    def marks_unread(self) -> list[str]:
        """Notes with marks that are not listed: written before the marks were kept, or saved since
        by an older version of the app, which keeps only the checklist lines."""
        rows = self._c.execute(
            "SELECT id, body FROM notes WHERE locked = 0 AND (body LIKE '%{important}%'"
            " OR body LIKE '%{decision}%' OR body LIKE '%{question%' OR body LIKE '%{follow up%')"
            " AND id NOT IN (SELECT note_id FROM note_points WHERE position < 0)"
        ).fetchall()
        return [r[0] for r in rows if marked(r[1])]

    def reindex(self, note_ids: list[str]) -> None:
        for note_id in note_ids:
            row = self._c.execute(
                "SELECT body FROM notes WHERE id = ? AND locked = 0", (note_id,)
            ).fetchone()
            if row:
                self._index(note_id, row[0], False)

    def build_index(self) -> int:
        """Work out what ``_index`` keeps for the notes written before it did (once)."""
        ids = [r[0] for r in self._c.execute("SELECT id FROM notes WHERE locked = 0")]
        for note_id in ids:
            row = self._c.execute("SELECT body FROM notes WHERE id = ?", (note_id,)).fetchone()
            self._index(note_id, row[0], False)
        self._c.execute("DELETE FROM upgrade_steps WHERE name = 'note_points'")
        return len(ids)

    def open_points(self, only: set[str] | None = None) -> list[PointRow]:
        """Checklist lines that may be open (unticked, or tied to a task, which then decides), of
        notes that count: not locked, not archived, not a template. Newest note first."""
        chosen = ""
        args: tuple[str, ...] = ()
        if only is not None:
            chosen, args = " AND id IN (SELECT value FROM json_each(?))", (json.dumps(list(only)),)
        notes = self._c.execute(
            "SELECT id, title, project_id, updated_at, rev FROM notes"
            f" WHERE locked = 0 AND home <> 'archive' AND kind <> 'template'{chosen}"
            " ORDER BY updated_at DESC, rowid DESC",
            args,
        ).fetchall()
        lines: dict[str, list[sqlite3.Row]] = {}
        for r in self._c.execute(
            "SELECT note_id, position, heading, text, done, task, digest, names FROM note_points"
            " WHERE position >= 0 AND (done = 0 OR task IS NOT NULL)"
            f"{chosen.replace(' id ', ' note_id ')} ORDER BY note_id, position",
            args,
        ):
            lines.setdefault(r[0], []).append(r)
        out: list[PointRow] = []
        read: dict[str, tuple[str, ...]] = {"[]": ()}  # the same names repeat from line to line
        for note_id, title, project_id, stamp, rev in notes:
            found = lines.get(note_id)
            if not found:
                continue
            updated = _dt(stamp)
            assert updated is not None
            for _, position, heading, text, done, task, digest, raw in found:
                names = read.get(raw)
                if names is None:
                    names = read[raw] = tuple(json.loads(raw))
                out.append(
                    PointRow(
                        note_id,
                        position,
                        heading,
                        text,
                        bool(done),
                        task,
                        digest,
                        names,
                        title,
                        project_id,
                        updated,
                        rev,
                    )
                )
        return out

    def marked_lines(self) -> list[PointRow]:
        """The rows of marked lines (B-155), of notes that count, newest note first."""
        rows = self._c.execute(
            "SELECT p.note_id, p.position, p.heading, p.text, p.done, p.digest, p.names, n.title,"
            " n.project_id, n.updated_at, n.rev, n.note_date FROM note_points p"
            " JOIN notes n ON n.id = p.note_id"
            " WHERE p.position < 0 AND n.locked = 0 AND n.home <> 'archive'"
            " AND n.kind <> 'template' ORDER BY n.updated_at DESC, n.rowid DESC, p.position DESC"
        ).fetchall()
        out: list[PointRow] = []
        for r in rows:
            updated = _dt(r[9])
            assert updated is not None
            names = tuple(json.loads(r[6]))
            out.append(
                PointRow(
                    r[0],
                    -r[1] - 1,
                    r[2],
                    r[3],
                    bool(r[4]),
                    None,
                    r[5],
                    names,
                    r[7],
                    r[8],
                    updated,
                    r[10],
                    r[11],
                )
            )
        return out

    def names_in_points(self, marks: bool = False) -> list[tuple[str, str]]:
        """(note id, title key) for every [[link]] inside a checklist line; with ``marks`` also
        inside a marked line that has no box."""
        which = "(position >= 0 OR done = 0)" if marks else "position >= 0"
        rows = self._c.execute(
            f"SELECT note_id, names FROM note_points WHERE names <> '[]' AND {which}"
        )
        read: dict[str, list[str]] = {}
        out: list[tuple[str, str]] = []
        for note_id, raw in rows:
            names = read.get(raw)
            if names is None:
                names = read[raw] = json.loads(raw)
            out += [(note_id, name) for name in names]
        return out

    def links_to(self, target_keys: list[str]) -> list[tuple[str, str, int]]:
        """(note id, title key, how many) of the [[links]] to one of these."""
        out: list[tuple[str, str, int]] = []
        for i in range(0, len(target_keys), 500):
            chunk = target_keys[i : i + 500]
            out += [
                (r[0], r[1], r[2])
                for r in self._c.execute(
                    "SELECT source_id, target_key, count(*) FROM note_links"
                    f" WHERE target_key IN ({','.join('?' * len(chunk))})"
                    " GROUP BY source_id, target_key",
                    chunk,
                )
            ]
        return out

    def fill_inline_tags(self) -> int:
        """Work out the #tags of notes saved before they were kept (once; later saves keep them up to date)."""
        rows = self._c.execute(
            "SELECT id, body, locked FROM notes WHERE inline_tags IS NULL"
        ).fetchall()
        for r in rows:
            tags = [] if r["locked"] else inline_tags(r["body"])
            self._c.execute(
                "UPDATE notes SET inline_tags = ? WHERE id = ?", (json.dumps(tags), r["id"])
            )
        return len(rows)

    def set_version_body(self, note_id: str, version: int, body: str) -> None:
        self._shown |= pictures_in(body)
        self._c.execute(
            "UPDATE note_versions SET body = ? WHERE note_id = ? AND version = ?",
            (body, note_id, version),
        )

    def command_notes(self) -> list[tuple[str, str, str, bool]]:
        """Unlocked notes that may hold a command to copy: (id, title, body, starred), newest first."""
        rows = self._c.execute(
            "SELECT id, title, body, starred FROM notes WHERE locked = 0"
            " AND (instr(body, '```') > 0 OR instr(body, '~~~') > 0)"
            " AND (starred OR instr(body, '{{') > 0) ORDER BY updated_at DESC, id"
        )
        return [(r[0], r[1], r[2], bool(r[3])) for r in rows]

    def set_starred(self, note_id: str, starred: bool) -> None:
        self._c.execute("UPDATE notes SET starred = ? WHERE id = ?", (int(starred), note_id))

    def tag_counts(self) -> list[tuple[str, int]]:
        """Notes per tag; a nested tag ("work/1on1") also counts for its parents, once per note."""
        counts: dict[str, int] = {}
        for raw, inline in self._c.execute(
            "SELECT tags, COALESCE(inline_tags, '[]') FROM notes"
            " WHERE tags != '[]' OR COALESCE(inline_tags, '[]') != '[]'"
        ):
            seen: set[str] = set()
            for tag in [*json.loads(raw), *json.loads(inline)]:
                parts = str(tag).split("/")
                seen.update("/".join(parts[:i]) for i in range(1, len(parts) + 1))
            for t in seen:
                counts[t] = counts.get(t, 0) + 1
        return sorted(counts.items())

    def delete(self, note_id: str) -> None:
        self._c.execute("DELETE FROM notes WHERE id = ?", (note_id,))

    # ---- trash: the stored rows, exactly as they are (a locked note stays ciphertext)
    def trash(self, note_id: str, at: datetime) -> bool:
        """Move a note (row + versions) into ``note_trash`` and delete it. False if it is not there."""
        row = self._c.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
        if row is None:
            return False
        versions = self._c.execute(
            "SELECT * FROM note_versions WHERE note_id = ?", (note_id,)
        ).fetchall()
        # its property values go along: the delete below takes their rows with it
        values = self._c.execute(
            "SELECT * FROM note_property_values WHERE note_id = ?", (note_id,)
        ).fetchall()
        seal = self._c.execute(
            "SELECT sealed FROM note_property_seals WHERE note_id = ?", (note_id,)
        ).fetchone()
        props = SqliteNotePropertyRepository(self._c).properties(removed=True)
        kept = {v["property_id"]: json.loads(v["value"]) for v in values}
        payload = json.dumps(
            {
                "made": made_of(props, kept),  # a lock may take these out of the definitions
                "note": dict(row),
                "versions": [dict(v) for v in versions],
                "values": [dict(v) for v in values],
                "sealed": seal[0] if seal else None,
            }
        )
        self._c.execute(
            "INSERT OR REPLACE INTO note_trash (id, title, deleted_at, payload) VALUES (?,?,?,?)",
            (note_id, row["title"], _ts(at), payload),
        )
        self._c.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        return True

    def trashed(
        self, limit: int = 50, offset: int = 0, ids: list[str] | None = None
    ) -> list[tuple[str, str, str, bool]]:
        where, args = ("", [])
        if ids is not None:
            where, args = f" WHERE id IN ({','.join('?' * len(ids))})", list(ids)
        rows = self._c.execute(
            "SELECT id, title, deleted_at, coalesce(json_extract(payload, '$.note.locked'), 0)"
            f" FROM note_trash{where}"
            " ORDER BY deleted_at DESC, id LIMIT ? OFFSET ?",
            (*args, limit, offset),
        )
        return [(r[0], r[1], r[2], bool(r[3])) for r in rows]

    def trash_count(self) -> int:
        return int(self._c.execute("SELECT count(*) FROM note_trash").fetchone()[0])

    def trash_stamps(self) -> list[tuple[str, str]]:
        return [(r[0], r[1]) for r in self._c.execute("SELECT id, deleted_at FROM note_trash")]

    def untrash(self, note_id: str) -> bool:
        """Put a trashed note back under its id (False when it is not in the trash)."""
        row = self._c.execute("SELECT payload FROM note_trash WHERE id = ?", (note_id,)).fetchone()
        if row is None:
            return False
        data = json.loads(row[0])
        rehome_payload(self._c, data["note"])
        # a property made before the database was taken back a version is not here any more
        known = {r[0] for r in self._c.execute("SELECT id FROM note_properties")}
        for table, rec in [
            ("notes", data["note"]),
            *[("note_versions", v) for v in data["versions"]],
            *(
                ("note_property_values", v)
                for v in data.get("values", [])
                if v["property_id"] in known
            ),
            *(
                [("note_property_seals", {"note_id": note_id, "sealed": data["sealed"]})]
                if data.get("sealed")
                else []
            ),
        ]:
            cols = list(rec)
            self._c.execute(
                f"INSERT OR REPLACE INTO {table} ({', '.join(cols)})"
                f" VALUES ({', '.join('?' for _ in cols)})",
                [rec[c] for c in cols],
            )
        self._c.execute("DELETE FROM note_trash WHERE id = ?", (note_id,))
        note = data["note"]
        self._index(note_id, note["body"], bool(note.get("locked")))
        return True

    def purge_trash(self, note_id: str) -> int:
        """Remove one trashed note for good. Only ever on a request."""
        return self._c.execute("DELETE FROM note_trash WHERE id = ?", (note_id,)).rowcount

    def purge_ids(self, ids: list[str]) -> int:
        """Remove these trashed notes for good (the ones an "Empty trash" was cleared for)."""
        n = 0
        for i in range(0, len(ids), 500):
            chunk = ids[i : i + 500]
            n += self._c.execute(
                f"DELETE FROM note_trash WHERE id IN ({','.join('?' * len(chunk))})", chunk
            ).rowcount
        return n

    def find(self, query: NoteQuery) -> list[Note]:
        clause, args = note_where(self._c, query)
        rows = self._c.execute(
            f"SELECT * FROM notes {clause} ORDER BY {note_order(query)} LIMIT ? OFFSET ?",
            (*args, query.limit, query.offset),
        ).fetchall()
        return [self._from(r) for r in rows]

    def page(self, query: NoteQuery) -> list[NoteSummary]:
        return note_page(self._c, query)

    def count(self, query: NoteQuery) -> int:
        clause, args = note_where(self._c, query)
        return int(self._c.execute(f"SELECT count(*) FROM notes {clause}", args).fetchone()[0])

    def add_version(self, version: NoteVersion) -> None:
        self._shown |= pictures_in(version.body)
        self._c.execute(
            "INSERT INTO note_versions (note_id, version, title, body, created_at, reason)"
            " VALUES (?,?,?,?,?,?) ON CONFLICT (note_id, version) DO UPDATE SET"
            " title = excluded.title, body = excluded.body, created_at = excluded.created_at",
            (version.note_id, version.version, version.title, version.body,
             _ts(version.created_at), version.reason),
        )  # fmt: skip

    def older_titles(self, note_id: str | None = None) -> list[tuple[str, int, str]]:
        """(note, version, title) of locked notes, in the trash too, where a version still says
        in the open what the note was called before."""
        only, args = (" AND n.id = ?", [note_id]) if note_id else ("", [])
        rows = self._c.execute(
            "SELECT n.id, v.version, v.title FROM notes n JOIN note_versions v ON v.note_id = n.id"
            f" WHERE n.locked = 1 AND v.title <> n.title{only}"
            " UNION ALL"
            " SELECT n.id, json_extract(v.value, '$.version'), json_extract(v.value, '$.title')"
            " FROM note_trash n, json_each(n.payload, '$.versions') v"
            " WHERE json_extract(n.payload, '$.note.locked') = 1"
            f" AND json_extract(v.value, '$.title') <> n.title{only}",
            args * 2,
        )
        return [(r[0], r[1], r[2]) for r in rows if not r[2].startswith(SEALED_PREFIX)]

    def set_version_title(self, note_id: str, version: int, title: str) -> None:
        done = self._c.execute(
            "UPDATE note_versions SET title = ? WHERE note_id = ? AND version = ?",
            (title, note_id, version),
        ).rowcount
        if done:
            return
        row = self._c.execute("SELECT payload FROM note_trash WHERE id = ?", (note_id,)).fetchone()
        held = json.loads(row[0])
        for v in held["versions"]:
            if v["version"] == version:
                v["title"] = title
        self._c.execute(
            "UPDATE note_trash SET payload = ? WHERE id = ?", (json.dumps(held), note_id)
        )

    def set_version_reason(self, note_id: str, version: int, reason: str) -> None:
        self._c.execute(
            "UPDATE note_versions SET reason = ? WHERE note_id = ? AND version = ?",
            (reason, note_id, version),
        )

    def versions(self, note_id: str) -> list[NoteVersion]:
        rows = self._c.execute(
            "SELECT * FROM note_versions WHERE note_id = ? ORDER BY version DESC", (note_id,)
        ).fetchall()
        return [self._version_from(r) for r in rows]

    def get_version(self, note_id: str, version: int) -> NoteVersion | None:
        row = self._c.execute(
            "SELECT * FROM note_versions WHERE note_id = ? AND version = ?", (note_id, version)
        ).fetchone()
        return self._version_from(row) if row else None

    @staticmethod
    def _version_from(row: sqlite3.Row) -> NoteVersion:
        created = _dt(row["created_at"])
        assert created is not None
        return NoteVersion(
            row["note_id"], row["version"], row["title"], row["body"], created, row["reason"]
        )

    def find_daily_journal(self, day: date) -> Note | None:
        row = self._c.execute(
            "SELECT * FROM notes WHERE kind = 'journal' AND note_date = ?", (day.isoformat(),)
        ).fetchone()
        return self._from(row) if row else None


class SqliteDailyPlanRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def get(self, day: date) -> DailyPlan | None:
        row = self._c.execute(
            "SELECT * FROM daily_plans WHERE day = ?", (day.isoformat(),)
        ).fetchone()
        if row is None:
            return None
        return DailyPlan(
            day=day,
            capacity_minutes=row["capacity_minutes"],
            objective=row["objective"],
            top_priority_ids=json.loads(row["top_priority_ids"]),
            review=DailyReview(
                unfinished=row["review_unfinished"],
                blockers=row["review_blockers"],
                learning=row["review_learning"],
                wins=row["review_wins"],
                tomorrow_first_task=row["review_tomorrow"],
                completed_at=_dt(row["review_completed_at"]),
            ),
            updated_at=_dt(row["updated_at"]),
            capacity_mode=row["capacity_mode"],
        )

    def upsert(self, plan: DailyPlan) -> None:
        r = plan.review
        self._c.execute(
            "INSERT INTO daily_plans (day, capacity_minutes, objective, top_priority_ids,"
            " review_unfinished, review_blockers, review_learning, review_wins, review_tomorrow,"
            " review_completed_at, updated_at, capacity_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
            " ON CONFLICT (day) DO UPDATE SET capacity_minutes=excluded.capacity_minutes,"
            " objective=excluded.objective, top_priority_ids=excluded.top_priority_ids,"
            " review_unfinished=excluded.review_unfinished,"
            " review_blockers=excluded.review_blockers,"
            " review_learning=excluded.review_learning, review_wins=excluded.review_wins,"
            " review_tomorrow=excluded.review_tomorrow,"
            " review_completed_at=excluded.review_completed_at, updated_at=excluded.updated_at,"
            " capacity_mode=excluded.capacity_mode",
            (plan.day.isoformat(), plan.capacity_minutes, plan.objective,
             json.dumps(plan.top_priority_ids), r.unfinished, r.blockers, r.learning, r.wins,
             r.tomorrow_first_task, _ts(r.completed_at), _ts(plan.updated_at),
             plan.capacity_mode),
        )  # fmt: skip


class SqliteLinkRepository:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def add(self, link: Link) -> None:
        self._c.execute(
            "INSERT INTO links (id, source_type, source_id, target_type, target_id, created_at)"
            " VALUES (?,?,?,?,?,?)",
            (link.id, link.source_type.value, link.source_id, link.target_type.value,
             link.target_id, _ts(link.created_at)),
        )  # fmt: skip

    def delete(self, link_id: str) -> None:
        self._c.execute("DELETE FROM links WHERE id = ?", (link_id,))

    def for_entity(self, entity_type: EntityType, entity_id: str) -> list[Link]:
        rows = self._c.execute(
            "SELECT * FROM links WHERE (source_type = ? AND source_id = ?)"
            " OR (target_type = ? AND target_id = ?) ORDER BY created_at",
            (entity_type.value, entity_id, entity_type.value, entity_id),
        ).fetchall()
        out: list[Link] = []
        for r in rows:
            created = _dt(r["created_at"])
            assert created is not None
            out.append(
                Link(r["id"], EntityType(r["source_type"]), r["source_id"],
                     EntityType(r["target_type"]), r["target_id"], created)
            )  # fmt: skip
        return out

    def delete_for_entity(self, entity_type: EntityType, entity_id: str) -> None:
        self._c.execute(
            "DELETE FROM links WHERE (source_type = ? AND source_id = ?)"
            " OR (target_type = ? AND target_id = ?)",
            (entity_type.value, entity_id, entity_type.value, entity_id),
        )


_MD_ESCAPE = re.compile(r"\\([\\`*_{}\[\]()#+\-.!|<>~$])")


def _snippet_words(snip: str) -> str:
    return _MD_ESCAPE.sub(
        r"\1", without_stored(snip)
    )  # the editor's \[ \* \| escapes are noise here


class SqliteSearchIndex:
    def __init__(self, conn: sqlite3.Connection, titles: TitleWords | None = None) -> None:
        self._c = conn
        self._titles = titles or TitleWords()
        self._generation = self._titles.generation
        self._alike: dict[str, str | None] = {}  # the neighbours of a query, looked up once

    def search(
        self,
        query: str,
        limit: int = 20,
        entity_types: tuple[str, ...] | None = None,
        marks: tuple[str, str] = ("[", "]"),
    ) -> list[SearchHit]:
        """Best matches first. ``entity_types`` filters *before* the limit, so a rare kind
        (documents) is found however many notes match; ``marks`` wrap the matched words.
        A query of operators only lists what they ask for, the latest changed first."""
        q = resolve(self._c, query)
        if not q.narrows:
            return []
        return self._rows(q, None, limit, entity_types, marks)

    def best_of_each(self, query: str, limit: int, kinds: tuple[str, ...]) -> list[SearchHit]:
        """The best ``limit`` matches of each of ``kinds``, asked for in one go."""
        q = resolve(self._c, query)
        if not q.narrows:
            return []
        parts = [self._select(q, None, limit, (k,), ("[", "]")) for k in kinds]
        return self._hits(
            " UNION ALL ".join(f"SELECT * FROM ({sql})" for sql, _ in parts),
            [a for _, args in parts for a in args],
        )

    def similar(
        self,
        query: str,
        limit: int = 8,
        entity_types: tuple[str, ...] | None = None,
        marks: tuple[str, str] = ("[", "]"),
    ) -> list[SearchHit]:
        """Matches for words spelled a little differently (never for quoted words)."""
        q = resolve(self._c, query)
        if query not in self._alike:
            self._alike[query] = similar_match(self._c, q, self._titles, self._generation)
        match = self._alike[query]
        return self._rows(q, match, limit, entity_types, marks) if match else []

    def gaps(self) -> SearchGaps:
        def count(sql: str) -> int:
            return int(self._c.execute(sql).fetchone()[0])

        documents = "SELECT COUNT(*) FROM documents WHERE status IN "
        return SearchGaps(
            reading=count(documents + "('queued', 'processing')"),
            unreadable=count(documents + "('needs_ocr', 'failed')"),
            locked=count(
                "SELECT (SELECT COUNT(*) FROM notes WHERE locked = 1)"
                " + (SELECT COUNT(*) FROM boards WHERE locked = 1 AND deleted_at IS NULL)"
            ),
        )

    def suggestions(self) -> SearchWords:
        """Known tags and people, and what may follow ``in:`` (nothing from locked notes)."""

        def names(sql: str) -> list[str]:
            return [str(r[0]) for r in self._c.execute(sql)]

        return SearchWords(
            tags=names(
                "SELECT value FROM ("
                " SELECT j.value FROM tasks, json_each(tasks.tags) j WHERE tasks.deleted_at IS NULL"
                " UNION ALL SELECT j.value FROM notes, json_each(notes.tags) j WHERE locked = 0"
                " UNION ALL SELECT j.value FROM notes,"
                " json_each(COALESCE(notes.inline_tags, '[]')) j WHERE locked = 0"
                " UNION ALL SELECT j.value FROM book_nodes, json_each(book_nodes.tags) j"
                ") GROUP BY value ORDER BY COUNT(*) DESC, value LIMIT 500"
            ),
            people=names("SELECT name FROM people ORDER BY lower(name) LIMIT 500"),
            places=names("SELECT name FROM projects ORDER BY lower(name)")
            + names("SELECT DISTINCT name FROM note_areas ORDER BY lower(name)"),
        )

    def _rows(
        self,
        q: SearchQuery,
        match: str | None,
        limit: int,
        entity_types: tuple[str, ...] | None,
        marks: tuple[str, str],
    ) -> list[SearchHit]:
        return self._hits(*self._select(q, match, limit, entity_types, marks), lit=marks)

    def _select(
        self,
        q: SearchQuery,
        match: str | None,
        limit: int,
        entity_types: tuple[str, ...] | None,
        marks: tuple[str, str],
    ) -> tuple[str, list[Any]]:
        where, args, ranked = index_clause(q, match)
        if match is not None:  # words that are only like the typed ones: nothing locked
            where = f"{where} AND {UNLOCKED}"
        if entity_types:
            where += f" AND entity_type IN ({', '.join('?' for _ in entity_types)})"
            args += entity_types
        if ranked:
            sql = (
                "SELECT entity_type, entity_id, title,"
                " snippet(search_index, -1, ?, ?, '…', 12) AS snip,"
                " bm25(search_index, 0, 0, 5.0, 1.0) AS score"
                f" FROM search_index WHERE {where} ORDER BY score LIMIT ?"
            )
            args = [marks[0], marks[1], *args]
        else:  # no word to rank by: an item is indexed anew when it is changed
            sql = (
                "SELECT entity_type, entity_id, title, substr(body, 1, 80) AS snip, 0 AS score"
                f" FROM search_index WHERE {where} ORDER BY search_index.rowid DESC LIMIT ?"
            )
        return sql, [*args, limit]

    def _hits(self, sql: str, args: list[Any], lit: tuple[str, str] = ("", "")) -> list[SearchHit]:
        return [
            SearchHit(
                EntityType(r["entity_type"]),
                r["entity_id"],
                r["title"],
                _snippet(r["entity_type"], r["snip"], lit),
                -r["score"],
            )
            for r in self._c.execute(sql, args).fetchall()
        ]


def _snippet(entity_type: str, text: str, lit: tuple[str, str]) -> str:
    text = _snippet_words(text)
    return without_mark_words(text, lit) if entity_type == "note" else text


class SqliteAuditLog:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self._c = conn

    def record(
        self,
        entity_type: str,
        entity_id: str,
        action: str,
        actor: Actor = "user",
        details: dict[str, Any] | None = None,
    ) -> None:
        self._c.execute(
            "INSERT INTO audit_log (at, actor, entity_type, entity_id, action, details)"
            " VALUES (?,?,?,?,?,?)",
            (datetime.now(timezone.utc).isoformat(), actor, entity_type, entity_id, action,
             json.dumps(details or {}, default=str)),
        )  # fmt: skip

    def recorded_after(
        self, entity_type: str, entity_id: str, action: str, since: datetime
    ) -> bool:
        r = self._c.execute(
            "SELECT 1 FROM audit_log WHERE entity_type = ? AND entity_id = ? AND at >= ?"
            " AND action = ? LIMIT 1",
            (entity_type, entity_id, since.isoformat(), action),
        ).fetchone()
        return r is not None

    def made_from(self, board_id: str) -> list[str]:
        rows = self._c.execute(
            "SELECT entity_id FROM audit_log WHERE entity_type = 'board' AND action = 'create'"
            " AND json_extract(details, '$.of') = ?"
            " AND json_extract(details, '$.template') IN ('own', 'version') ORDER BY id",
            (board_id,),
        )
        return [r[0] for r in rows]

    def forget_titles(self, entity_type: str, entity_id: str, present: str) -> None:
        forget_titles(self._c, entity_type, entity_id, present)

    def meeting_texts(self, meeting_id: str) -> list[tuple[datetime, str]]:
        out: list[tuple[datetime, str]] = []
        for _row, at, details in self._meeting_rows(meeting_id):
            stamp = _dt(at)
            assert stamp is not None
            out.append((stamp, str(details["note"])))
        return out

    def forget_meeting_texts(self, meeting_id: str) -> None:
        # the log refuses UPDATE; the row keeps its number, time and everything else
        for row, _at, details in self._meeting_rows(meeting_id):
            self._c.execute(
                "INSERT OR REPLACE INTO audit_log (id, at, actor, entity_type, entity_id, action,"
                " details) SELECT id, at, actor, entity_type, entity_id, action, ? FROM audit_log"
                " WHERE id = ?",
                (json.dumps(details | {"note": ""}), row),
            )

    def _meeting_rows(self, meeting_id: str) -> list[tuple[int, str, dict[str, Any]]]:
        rows = self._c.execute(
            "SELECT id, at, details FROM audit_log WHERE entity_type = 'meeting'"
            " AND entity_id = ? ORDER BY id",
            (meeting_id,),
        ).fetchall()
        read = [(r[0], r[1], json.loads(r[2])) for r in rows]
        return [(i, at, d) for i, at, d in read if d.get("note")]

    def request_print(self, request: str) -> str | None:
        r = self._c.execute(
            "SELECT json_extract(details, '$.print') FROM audit_log WHERE entity_type = 'board'"
            " AND instr(details, ?) AND json_extract(details, '$.request') = ? LIMIT 1",
            (request, request),
        ).fetchone()
        return str(r[0]) if r else None

    def before_done(self, task_id: str) -> tuple[TaskStatus, date | None] | None:
        r = self._c.execute(
            "SELECT details FROM audit_log WHERE entity_type = 'task' AND entity_id = ?"
            " AND action = 'move' ORDER BY id DESC LIMIT 1",
            (task_id,),
        ).fetchone()
        move = json.loads(r[0]) if r and r[0] else {}
        was, now = move.get("from") or {}, move.get("to") or {}
        if now.get("status") != "done" or was.get("status") in (None, "done"):
            return None
        day = was.get("scheduled_date")
        return TaskStatus(was["status"]), date.fromisoformat(day) if day and day != "None" else None

    def made_by(self, request: str) -> tuple[str, str] | None:
        r = self._c.execute(
            "SELECT entity_type, json_extract(details, '$.print') FROM audit_log"
            " WHERE entity_type IN ('task', 'note', 'meeting', 'meeting_series')"
            " AND entity_id IN (?, 'app:' || ?) AND json_extract(details, '$.request') = ? LIMIT 1",
            (request, request, request),
        ).fetchone()
        return (str(r[0]), str(r[1])) if r else None

    def request_details(
        self, entity_type: str, entity_id: str, action: str, request: str
    ) -> dict[str, Any] | None:
        r = self._c.execute(
            "SELECT details FROM audit_log WHERE entity_type = ? AND entity_id = ? AND action = ?"
            " AND json_extract(details, '$.request') = ? LIMIT 1",
            (entity_type, entity_id, action, request),
        ).fetchone()
        return dict(json.loads(r[0])) if r else None


class ReadOnlyUnitOfWorkError(RuntimeError):
    """A read unit of work was asked to commit."""


class SqliteUnitOfWork:
    def __init__(
        self,
        conn: sqlite3.Connection,
        *,
        read_only: bool = False,
        title_words: TitleWords | None = None,
    ) -> None:
        self.conn = conn
        self._title_words = title_words
        self._changes = conn.total_changes
        self.read_only = read_only
        self.wiped = False
        self.pictures = SqlitePictureUses(conn)
        self.picture_text = SqlitePictureText(conn)
        self.pictures_moved: tuple[set[Picture], set[Picture]] = (set(), set())  # committed
        self.tasks = SqliteTaskRepository(conn)
        self.projects = SqliteProjectRepository(conn)
        self.project_pages = SqliteProjectPages(conn)
        self.project_activity = SqliteProjectActivity(conn)
        self.notes = SqliteNoteRepository(conn, self.pictures.opened)
        self.note_homes = SqliteNoteHomeRepository(conn)
        self.note_properties = SqliteNotePropertyRepository(conn)
        self.days = SqliteDailyPlanRepository(conn)
        self.links = SqliteLinkRepository(conn)
        self.search = SqliteSearchIndex(conn, title_words)
        self.audit = SqliteAuditLog(conn)
        self.references = SqliteReferences(conn)
        self.settings = SqliteSettingsRepository(conn)
        self.sprints = SqliteSprintRepository(conn)
        self.weeks = SqliteWeeklyPlanRepository(conn)
        self.people = SqlitePeopleRepository(conn)
        self.topics = SqliteTopicRepository(conn)
        self.meetings = SqliteMeetingRepository(conn)
        self.books = SqliteBookRepository(conn)
        self.documents = SqliteDocumentRepository(conn)
        self.facts = SqliteFactRepository(conn)
        self.career = SqliteCareerRepository(conn)
        self.goals = SqliteGoalRepository(conn)
        self.skills = SqliteSkillRepository(conn)
        self.reviews = SqliteReviewRepository(conn)
        self.dialogues = SqliteDialogueRepository(conn)
        self.embeddings = SqliteEmbeddingStore(conn)
        self.workflows = SqliteWorkflowRunRepository(conn)
        self.boards = SqliteBoardRepository(conn, self.pictures.opened)
        self.board_versions = SqliteBoardVersionRepository(conn, self.pictures.opened)
        self.checklists = SqliteChecklistRepository(conn)
        self.habits = SqliteHabitRepository(conn)
        self.mandalas = SqliteMandalaRepository(conn)
        self.renewals = SqliteRenewalRepository(conn)
        self.scratch = SqliteScratchRepository(conn)
        self.lock_keys = SqliteLockKeyRepository(conn)

    def wipe(self) -> None:
        self.conn.execute(MERGE_SEARCH_INDEX)
        self.wiped = True

    def optional(self, work: Callable[[], object]) -> Exception | None:
        self.conn.execute("SAVEPOINT optional")
        try:
            work()
        except Exception as exc:
            if not self.conn.in_transaction:  # SQLite took back everything: no save without it
                raise
            self.conn.execute("ROLLBACK TO optional")
            self.conn.execute("RELEASE optional")
            file = self.conn.execute("PRAGMA database_list").fetchone()[2]
            if out_of_room(exc, [Path(file).parent, Path(tempfile.gettempdir())]):
                raise
            return exc
        self.conn.execute("RELEASE optional")
        return None

    def commit(self) -> None:
        if self.read_only:
            raise ReadOnlyUnitOfWorkError("commit() inside a read unit of work")
        if self.conn.in_transaction:
            # what a picture said goes in the same step as the lock that closes it
            if self.pictures.closed and self.picture_text.forget(self.pictures.closed):
                self.wipe()
            self.conn.execute("COMMIT")
            for done, new in zip(
                self.pictures_moved, (self.pictures.opened, self.pictures.closed), strict=True
            ):
                done |= new
        if self._title_words and self.conn.total_changes != self._changes:
            self._changes = self.conn.total_changes
            self._title_words.forget()
        self.lock_keys.checked = None  # another transaction begins
        # Keep later work in this unit transactional and serialised too.
        self.conn.execute("BEGIN IMMEDIATE")

    def rollback(self) -> None:
        self.lock_keys.checked = None
        if self.conn.in_transaction:
            self.conn.execute("ROLLBACK")

    # for work in portions on one connection: the write lock is let go between them
    def pause(self) -> None:
        """Let go of the write lock, keeping the connection."""
        self.rollback()

    def resume(self) -> None:
        self.conn.execute("BEGIN IMMEDIATE")

    def data_version(self) -> int:
        """Changes when another connection, of this program or another, has committed."""
        return int(self.conn.execute("PRAGMA data_version").fetchone()[0])


MAX_WAIT_FOR_CLEANING = 600.0  # seconds


class SqliteUnitOfWorkFactory:
    """One short-lived connection per unit of work (safe under the threadpool).

    Units start with ``BEGIN IMMEDIATE``: a deferred transaction that reads and
    then writes cannot be upgraded while another writer is active, and SQLite
    fails that immediately with "database is locked" (the busy timeout does not
    apply to lock upgrades). Taking the write lock up front makes concurrent
    writers queue on the busy timeout instead. WAL keeps reads from other
    connections unblocked.
    """

    def __init__(self, db_path: Path | str) -> None:
        self._db_path = db_path
        self._data_dir = Path(db_path).parent.parent
        self.title_words = TitleWords()
        self._log_waits = False  # wiped text may still be in the database file or its log
        self._open = threading.Event()  # cleared while the whole database is rewritten
        self._open.set()
        self.on_wiped: Callable[[], object] = lambda: None
        self.on_pictures: Callable[[set[Picture], set[Picture]], object] = lambda o, c: None

    def alone(self, work: Callable[[], None]) -> None:
        """Run ``work``, which holds the database for longer than a save would wait: new write
        units queue here instead of giving up. Reading goes on."""
        self._open.clear()
        try:
            work()
        finally:
            self._open.set()
        self._log_waits = True

    def _finish(self, uow: SqliteUnitOfWork) -> None:
        uow.rollback()  # anything not explicitly committed is discarded
        if uow.wiped or self._log_waits:
            self._log_waits = False  # first: another thread may set it meanwhile
            if not fold_in_the_log(uow.conn):
                self._log_waits = True  # a reader is in the way: the next unit tries

    def _begin(self) -> sqlite3.Connection:
        """A connection that has begun to write, and surely into the data the caller means: a
        restore from the command line can swap the folder while the database is being opened.
        When the number of restores is the same afterwards, the database and its log were opened
        before the swap: what is written goes away with the old data, never into the new."""
        let_in = let_in_at()
        while True:
            restores = read_restore_epoch(self._data_dir) if let_in is None else let_in
            conn = connect(self._db_path)
            try:
                conn.execute("BEGIN IMMEDIATE")
                if read_restore_epoch(self._data_dir) == restores:
                    return conn
            except BaseException:
                conn.close()
                raise
            conn.close()
            if let_in is not None:
                raise DataRestoredError("the data was restored; nothing was saved")

    @contextmanager
    def __call__(self) -> Iterator[SqliteUnitOfWork]:
        self._open.wait(MAX_WAIT_FOR_CLEANING)
        with using(self._db_path):
            conn = self._begin()
            uow = SqliteUnitOfWork(conn, title_words=self.title_words)
            try:
                yield uow
            finally:
                try:
                    self._finish(uow)
                finally:
                    conn.close()
        if any(uow.pictures_moved):
            self.on_pictures(*uow.pictures_moved)
        if uow.wiped:
            self.on_wiped()

    @contextmanager
    def read(self) -> Iterator[SqliteUnitOfWork]:
        with using(self._db_path):
            conn = connect(self._db_path)
            uow = SqliteUnitOfWork(conn, read_only=True, title_words=self.title_words)
            try:
                conn.execute("PRAGMA query_only = ON")
                conn.execute("BEGIN")
                yield uow
            finally:
                try:
                    self._finish(uow)
                finally:
                    conn.close()
