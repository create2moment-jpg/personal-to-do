"""Task entity and its invariants."""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass, field
from datetime import date, datetime
from enum import Enum

from ppos.shared.errors import ConflictError, ValidationError

MAX_TITLE_LEN = 500
MAX_TAG_LEN = 64


class TaskStatus(str, Enum):
    BACKLOG = "backlog"
    PLANNED = "planned"
    IN_PROGRESS = "in_progress"
    BLOCKED = "blocked"  # blocked / waiting
    DONE = "done"


class TaskKind(str, Enum):
    """The level of an item in the roadmap: initiative > epic > story > task."""

    INITIATIVE = "initiative"
    EPIC = "epic"
    STORY = "story"
    TASK = "task"


# The kinds an item may sit directly under (advisory structure, but not nonsense).
ALLOWED_PARENT_KINDS: dict[TaskKind, tuple[TaskKind, ...]] = {
    TaskKind.INITIATIVE: (),
    TaskKind.EPIC: (TaskKind.INITIATIVE,),
    TaskKind.STORY: (TaskKind.EPIC, TaskKind.INITIATIVE),
    TaskKind.TASK: (TaskKind.STORY, TaskKind.EPIC, TaskKind.INITIATIVE, TaskKind.TASK),
}


def check_nesting(kind: TaskKind, parent_kind: TaskKind | None) -> None:
    """Raise a helpful error when ``kind`` cannot sit under ``parent_kind`` (None = top level)."""
    if parent_kind is None or parent_kind in ALLOWED_PARENT_KINDS[kind]:
        return
    allowed = ALLOWED_PARENT_KINDS[kind]
    if not allowed:
        raise ValidationError(
            f"{article(kind)} is a top-level item: it cannot sit under "
            f"{article(parent_kind)}".capitalize()
        )
    names = " or ".join(article(k) for k in allowed)
    raise ValidationError(
        f"{article(kind)} can only sit under {names}, not under {article(parent_kind)}".capitalize()
    )


def article(kind: TaskKind) -> str:
    return f"{'an' if kind.value[0] in 'aeiou' else 'a'} {kind.value}"


class Priority(int, Enum):
    """P1 is the most important. P4 is the default (unprioritised)."""

    P1 = 1
    P2 = 2
    P3 = 3
    P4 = 4


@dataclass(frozen=True)
class TreeRow:
    """The few fields of a live task that rollups and breadcrumbs need."""

    id: str
    parent_id: str | None
    kind: TaskKind
    title: str
    status: TaskStatus
    estimate_minutes: int | None
    scheduled_date: date | None
    due_date: date | None


@dataclass
class Task:
    id: str
    title: str
    created_at: datetime
    updated_at: datetime
    description: str = ""
    notes: str = ""
    status: TaskStatus = TaskStatus.BACKLOG
    priority: Priority = Priority.P4
    estimate_minutes: int | None = None
    actual_minutes: int = 0
    project_id: str | None = None
    area: str | None = None
    parent_id: str | None = None
    tags: list[str] = field(default_factory=list)
    due_date: date | None = None
    scheduled_date: date | None = None
    recurrence: str | None = None  # RFC 5545 RRULE text; expansion engine lands in Phase 3
    position: float = 0.0
    completed_at: datetime | None = None
    sprint_id: str | None = None
    commitment: str | None = None  # committed | stretch (only with sprint_id)
    goal_id: str | None = None
    deleted_at: datetime | None = None  # in the trash since (kept until the trash is emptied)
    timebox_start: str | None = None  # "HH:MM" local start on scheduled_date (timeboxing)
    # The occurrence date the repeat rule itself produced. Moving or re-planning the task never
    # changes it, so the next occurrence keeps the rule's cadence and (bi)weekly phase.
    repeat_anchor: date | None = None
    kind: TaskKind = TaskKind.TASK  # roadmap level; a plain task by default
    # Handed to somebody of the People page (B-180): it stays the owner's task. ``with_since``
    # is when it was given to the person it is with now (only read while somebody has it).
    with_person_id: str | None = None
    with_since: datetime | None = None
    # Where it sits among the items under the same parent in the roadmap outline (0: not placed yet,
    # it goes last). Separate from ``position``, which orders the Today / Week / Backlog columns.
    outline_position: float = 0.0
    # The kind of the parent, filled in when the task is read (never stored): a task under a story,
    # epic or initiative is planned in its own right, only a task under a task is a subtask.
    parent_kind: TaskKind | None = None

    def __post_init__(self) -> None:
        self.title = normalize_title(self.title)
        self.tags = normalize_tags(self.tags)
        validate_minutes("estimate_minutes", self.estimate_minutes)
        validate_minutes("actual_minutes", self.actual_minutes)
        self.kind = TaskKind(self.kind)
        if self.parent_id is None:
            self.parent_kind = None
        if self.parent_id is not None and self.parent_id == self.id:
            raise ValidationError("a task cannot be its own parent")

    def transition(self, status: TaskStatus, at: datetime) -> None:
        """Move to a new state, maintaining completion timestamp invariants."""
        if status == self.status:
            return
        if status == TaskStatus.DONE:
            self.completed_at = at
        elif self.status == TaskStatus.DONE:
            self.completed_at = None
        if status == TaskStatus.BACKLOG:
            # Backlog means "not committed to a day".
            self.scheduled_date = None
        self.status = status
        self.updated_at = at

    def schedule(self, day: date | None, at: datetime) -> None:
        if day != self.scheduled_date:
            self.timebox_start = None  # a start time belongs to its day
        if (
            day is not None
            and self.scheduled_date is None
            and self.recurrence
            and self.repeat_anchor is None
        ):
            self.repeat_anchor = day  # the first day a routine gets is its phase
        self.scheduled_date = day
        if day is not None and self.status == TaskStatus.BACKLOG:
            self.status = TaskStatus.PLANNED
        elif day is None and self.status == TaskStatus.PLANNED:
            self.status = TaskStatus.BACKLOG
        self.updated_at = at

    @property
    def is_subtask(self) -> bool:
        """A step of another task (a checklist item), not a task of the roadmap."""
        return self.parent_id is not None and self.parent_kind in (None, TaskKind.TASK)

    @property
    def is_open(self) -> bool:
        return self.status != TaskStatus.DONE

    def remaining_minutes(self) -> int:
        if not self.is_open or self.estimate_minutes is None:
            return 0
        return max(self.estimate_minutes - self.actual_minutes, 0)


def blank_title(title: str) -> bool:
    """Nothing to read: only spaces and signs that are not seen (zero width and the like)."""
    return all(unicodedata.category(c)[0] in "ZC" for c in title)


def normalize_title(title: str) -> str:
    cleaned = " ".join(title.split())
    if blank_title(cleaned):
        raise ValidationError("title must not be empty")
    if len(cleaned) > MAX_TITLE_LEN:
        raise ValidationError(f"title must be at most {MAX_TITLE_LEN} characters")
    return cleaned


def normalize_tags(tags: list[str]) -> list[str]:
    seen: dict[str, None] = {}
    for raw in tags:
        tag = raw.strip().lstrip("#").lower()
        if not tag:
            continue
        if len(tag) > MAX_TAG_LEN or any(c.isspace() for c in tag):
            raise ValidationError(f"invalid tag {raw!r}")
        seen.setdefault(tag, None)
    return list(seen)


def validate_minutes(name: str, value: int | None) -> None:
    if value is not None and (value < 0 or value > 60 * 24 * 365):
        raise ValidationError(f"{name} must be between 0 and one year of minutes")


def detect_dependency_cycle(task_id: str, depends_on: str, edges: dict[str, set[str]]) -> None:
    """Raise if adding ``task_id -> depends_on`` would create a cycle.

    ``edges`` maps a task to the tasks it depends on.
    """
    if task_id == depends_on:
        raise ConflictError("a task cannot depend on itself")
    stack = [depends_on]
    seen: set[str] = set()
    while stack:
        current = stack.pop()
        if current == task_id:
            raise ConflictError("dependency would create a cycle")
        if current in seen:
            continue
        seen.add(current)
        stack.extend(edges.get(current, ()))
