"""Projects group tasks and notes; areas are free-text ongoing responsibilities."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum

from ppos.domain.book import clean_emoji
from ppos.shared.errors import ValidationError


class ProjectStatus(str, Enum):
    ACTIVE = "active"
    PAUSED = "paused"
    ARCHIVED = "archived"


class ProjectKind(str, Enum):
    ONGOING = "ongoing"  # a stream that goes on: no percent
    OUTCOME = "outcome"  # it has an end: done of total


NEXT_STEP_MAX = 500


def clean_next_step(text: str) -> str:
    """One line of the user's own: line breaks become spaces."""
    return " ".join(text.splitlines()).strip()


@dataclass
class Project:
    id: str
    name: str
    created_at: datetime
    updated_at: datetime
    description: str = ""
    area: str | None = None
    status: ProjectStatus = ProjectStatus.ACTIVE
    color: str | None = None
    emoji: str | None = None
    kind: ProjectKind = ProjectKind.OUTCOME
    next_step: str = ""

    def __post_init__(self) -> None:
        self.emoji = clean_emoji(self.emoji)
        self.kind = ProjectKind(self.kind)
        self.next_step = clean_next_step(self.next_step or "")
        if len(self.next_step) > NEXT_STEP_MAX:
            raise ValidationError(f"the next step is one line (up to {NEXT_STEP_MAX} characters)")
        self.name = " ".join(self.name.split())
        if not self.name:
            raise ValidationError("project name must not be empty")
        if self.color is not None and not (len(self.color) == 7 and self.color.startswith("#")):
            raise ValidationError("color must be a #rrggbb hex string")


@dataclass(frozen=True)
class Touched:
    """A thing of a project that was worked on last: its name and when, read from the data."""

    kind: str  # task | note | board
    id: str
    title: str
    at: datetime
    what: str  # added | edited | done
    locked: bool = False


@dataclass(frozen=True)
class PageItem:
    """A note or board on a project's page. Its title as the lists show it, never its text."""

    id: str
    title: str
    updated_at: datetime
    locked: bool
    emoji: str | None = None


@dataclass
class ColumnTask:
    """A task as the side-by-side view shows it: its title, and what it waits for when blocked."""

    id: str
    title: str
    priority: int
    waits_for: list[str] = field(default_factory=list)


@dataclass
class ProjectColumn:
    project: Project
    in_progress: list[ColumnTask] = field(default_factory=list)
    in_progress_total: int = 0
    blocked: list[ColumnTask] = field(default_factory=list)
    blocked_total: int = 0
    last_activity: datetime | None = None  # a task, note or board of it changed
