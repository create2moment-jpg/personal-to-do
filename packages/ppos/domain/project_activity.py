"""A project's meetings, the people met in them and what happened in each week (B-179). All of it is
read from what is recorded; titles only, never the text of a note or board."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone, tzinfo

WEEKS = 12


def week_bounds(today: date, tz: tzinfo, weeks: int = WEEKS) -> tuple[list[date], list[str]]:
    """The Mondays of the last ``weeks`` weeks, this one last, and the moments (UTC, as stored)
    at which each begins, plus the end of the last."""
    monday = today - timedelta(days=today.weekday())
    mondays = [monday - timedelta(weeks=weeks - 1 - i) for i in range(weeks)]
    edges = [
        datetime.combine(d, time.min, tzinfo=tz).astimezone(timezone.utc).isoformat()
        for d in [*mondays, monday + timedelta(weeks=1)]
    ]
    return mondays, edges


@dataclass(frozen=True)
class Met:
    """A person met in this project's meetings."""

    id: str
    name: str
    meetings: int
    last_at: datetime


@dataclass
class PageMeeting:
    id: str
    title: str
    kind: str  # meeting | call
    start_at: datetime
    all_day: bool
    series: bool
    note_id: str | None = None
    note_locked: bool = False
    open_points: list[str] = field(default_factory=list)
    open_total: int = 0


@dataclass(frozen=True)
class DoneTask:
    id: str
    title: str
    at: datetime


@dataclass(frozen=True)
class WorkedOn:
    kind: str  # note | board
    id: str
    title: str
    locked: bool


@dataclass(frozen=True)
class HeldMeeting:
    id: str
    title: str
    start_at: datetime
    all_day: bool
    minutes: int  # that count: none for a whole day
    people: tuple[str, ...]


@dataclass(frozen=True)
class LoggedTime:
    id: str
    title: str
    minutes: int


@dataclass
class Week:
    week: date  # its Monday
    tasks: list[DoneTask] = field(default_factory=list)
    files: list[WorkedOn] = field(default_factory=list)
    meetings: list[HeldMeeting] = field(default_factory=list)
    logged: list[LoggedTime] = field(default_factory=list)


@dataclass
class Activity:
    weeks: list[Week]  # oldest first
    # set when some of these weeks are older than the record of changes to boards: from when on
    boards_from: date | None = None
