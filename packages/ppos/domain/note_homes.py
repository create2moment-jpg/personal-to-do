"""Where a note lives (its home) and the saved views over notes.

Every note has exactly one home: the Inbox, a project, an area (a small folder tree, shown as "Folders"), the Library
or the Archive. Links and tags connect it to everything else. A saved view is a named filter: a
question asked again each time, never a copy of the notes.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field, fields
from datetime import date, datetime, timedelta
from enum import Enum
from typing import Any

from ppos.domain.notes import NoteKind
from ppos.domain.tasks import normalize_tags
from ppos.shared.errors import ValidationError

MAX_AREA_DEPTH = 4  # an area and up to three levels of sub-folders
MAX_NAME = 80


class NoteHome(str, Enum):
    INBOX = "inbox"
    PROJECT = "project"
    AREA = "area"
    LIBRARY = "library"
    ARCHIVE = "archive"


HOME_NAMES = {
    NoteHome.INBOX: "Inbox",
    NoteHome.PROJECT: "Projects",
    NoteHome.AREA: "Folders",
    NoteHome.LIBRARY: "Library",
    NoteHome.ARCHIVE: "Archive",
}


class NoteSort(str, Enum):
    UPDATED = "updated"  # last changed first
    CREATED = "created"  # newest first
    TITLE = "title"  # A to Z


def clean_name(name: str) -> str:
    name = unicodedata.normalize("NFC", " ".join(name.split()))
    if not name:
        raise ValidationError("a name is needed")
    if len(name) > MAX_NAME:
        raise ValidationError(f"a name can have at most {MAX_NAME} characters")
    return name


def free_name(name: str, taken: Iterable[str]) -> str:
    """The name itself, or with the first number that is free ("Feedback 2")."""
    used, new, n = {t.casefold() for t in taken}, name, 2
    while new.casefold() in used:
        new, n = f"{name[: MAX_NAME - len(str(n)) - 1].rstrip()} {n}", n + 1
    return new


@dataclass(frozen=True)
class Placement:
    """One note's home, complete: which project or area goes with it."""

    home: NoteHome
    project_id: str | None = None
    area_id: str | None = None

    def __post_init__(self) -> None:
        if self.home == NoteHome.PROJECT and not self.project_id:
            raise ValidationError("which project should the note go to?")
        if self.home == NoteHome.AREA and not self.area_id:
            raise ValidationError("which folder should the note go to?")
        # the Archive remembers where a note came from; every other home has only its own id
        if self.home not in (NoteHome.PROJECT, NoteHome.ARCHIVE):
            object.__setattr__(self, "project_id", None)
        if self.home not in (NoteHome.AREA, NoteHome.ARCHIVE):
            object.__setattr__(self, "area_id", None)


def placement(
    home: NoteHome | None = None, project_id: str | None = None, area_id: str | None = None
) -> Placement:
    """The home meant by what was given: only a project means that project, nothing the Inbox."""
    if home is None:
        home = NoteHome.PROJECT if project_id else NoteHome.AREA if area_id else NoteHome.INBOX
    return Placement(NoteHome(home), project_id, area_id)


@dataclass
class NoteArea:
    id: str
    name: str
    created_at: datetime
    updated_at: datetime
    parent_id: str | None = None
    position: float = 0.0

    def __post_init__(self) -> None:
        self.name = clean_name(self.name)


class AreaTree:
    """The areas as a tree: paths, descendants and the depth rule."""

    def __init__(self, areas: Iterable[NoteArea]) -> None:
        self.by_id = {a.id: a for a in areas}

    def path(self, area_id: str | None) -> list[str]:
        """Names from the top ("Career", "Feedback")."""
        return [self.by_id[i].name for i in self.trail(area_id)]

    def trail(self, area_id: str | None) -> list[str]:
        """The ids from the top area down to this one."""
        out: list[str] = []
        while area_id is not None and area_id in self.by_id and len(out) < 50:
            out.append(area_id)
            area_id = self.by_id[area_id].parent_id
        return out[::-1]

    def subtree(self, area_id: str) -> list[str]:
        """The area and everything under it, parents first."""
        out = [area_id]
        for current in out:
            out += [a.id for a in self.by_id.values() if a.parent_id == current and a.id not in out]
        return out

    def check_place(self, name: str, parent_id: str | None, moving: str | None = None) -> None:
        """Refuse a cycle, a tree that is too deep, or two folders of one name side by side."""
        if parent_id is not None and parent_id not in self.by_id:
            raise ValidationError("that folder does not exist any more")
        height = 1
        if moving is not None:
            below = self.subtree(moving)
            if parent_id in below:
                raise ValidationError("a folder cannot be moved into itself")
            height = max(len(self.path(a)) for a in below) - len(self.path(moving)) + 1
        if len(self.path(parent_id)) + height > MAX_AREA_DEPTH:
            raise ValidationError(
                f"folders can be {MAX_AREA_DEPTH} levels deep"
            )
        for a in self.by_id.values():
            if a.id != moving and a.parent_id == parent_id and a.name.casefold() == name.casefold():
                raise ValidationError(f"“{a.name}” already exists here")


# ---------------------------------------------------------------------- views
# Named periods: how many days back they reach. "week" is the current calendar week.
RANGES: dict[str, int] = {
    "today": 0,
    "week": 0,
    "7d": 7,
    "30d": 30,
    "90d": 90,
    "365d": 365,
}
OLDER = {"older_30d": 30, "older_180d": 183, "older_365d": 365}
DATE_FIELDS = ("updated", "created", "opened")


@dataclass(frozen=True)
class NoteFilter:
    """What a view shows. Every part that is set must match."""

    home: NoteHome | None = None
    project_id: str | None = None
    area_id: str | None = None  # with its sub-folders
    kind: NoteKind | None = None
    tags: tuple[str, ...] = ()
    person_id: str | None = None
    text: str | None = None
    starred: bool | None = None
    date_field: str = "updated"
    date_range: str | None = None
    date_from: date | None = None
    date_to: date | None = None

    def __post_init__(self) -> None:
        if self.date_field not in DATE_FIELDS:
            raise ValidationError(f"date_field must be one of {', '.join(DATE_FIELDS)}")
        if self.date_range is not None and self.date_range not in RANGES | OLDER:
            raise ValidationError(f"unknown period {self.date_range!r}")
        if self.date_from and self.date_to and self.date_from > self.date_to:
            raise ValidationError("the first day is after the last day")
        text = " ".join((self.text or "").split())[:200]
        object.__setattr__(self, "text", text or None)
        object.__setattr__(self, "tags", tuple(normalize_tags(list(self.tags))))

    def days(self, today: date) -> tuple[date | None, date | None]:
        """The first and last day the filter covers, as seen from ``today``."""
        first, last = self.date_from, self.date_to
        if self.date_range == "week":
            first = today - timedelta(days=today.weekday())
        elif self.date_range in RANGES:
            first = today - timedelta(days=RANGES[self.date_range])
        elif self.date_range in OLDER:
            last = today - timedelta(days=OLDER[self.date_range] + 1)
        return first, last

    def to_json(self) -> dict[str, Any]:
        """Only what is set, so an old view reads the same after new parts are added."""
        out: dict[str, Any] = {}
        for f in fields(self):
            value = getattr(self, f.name)
            if value is None or value == () or (f.name == "date_field" and value == "updated"):
                continue
            if isinstance(value, Enum):
                value = value.value
            elif isinstance(value, date):
                value = value.isoformat()
            elif isinstance(value, tuple):
                value = list(value)
            out[f.name] = value
        return out

    @classmethod
    def from_json(cls, data: Mapping[str, Any]) -> NoteFilter:
        """Unknown keys are ignored: a view written by a newer version still opens."""
        known = {f.name for f in fields(cls)}
        d = {k: v for k, v in data.items() if k in known and v is not None}
        try:
            if "home" in d:
                d["home"] = NoteHome(d["home"])
            if "kind" in d:
                d["kind"] = NoteKind(d["kind"])
            for key in ("date_from", "date_to"):
                if key in d and not isinstance(d[key], date):
                    d[key] = date.fromisoformat(d[key])
            if "tags" in d:
                d["tags"] = tuple(d["tags"])
        except (ValueError, TypeError) as exc:
            raise ValidationError(f"this view's filter is not valid: {exc}") from exc
        return cls(**d)


@dataclass
class NoteView:
    id: str
    name: str
    filter: NoteFilter
    created_at: datetime
    updated_at: datetime
    position: float = 0.0

    def __post_init__(self) -> None:
        self.name = clean_name(self.name)


@dataclass(frozen=True)
class HomeCounts:
    by_home: dict[NoteHome, int] = field(default_factory=dict)
    by_project: dict[str, int] = field(default_factory=dict)
    by_area: dict[str, int] = field(default_factory=dict)
