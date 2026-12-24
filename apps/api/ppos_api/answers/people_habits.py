"""Habits, checklists, the people pages."""

from __future__ import annotations

from typing import Literal

from ppos_api.answers import Answer
from ppos_api.schemas import TaskOut


class HabitOut(Answer):
    """A habit as it is kept (the answer to adding one)."""

    id: str
    name: str
    created_at: str
    emoji: str | None
    cadence: Literal["daily", "weekdays", "weekly"]
    archived: bool
    position: float


class HabitRowOut(HabitOut):
    done_today: bool
    streak: int
    rate_30d: float
    last_7: list[bool]


class ChecklistOut(Answer):
    id: str
    name: str
    lines: list[str]
    uses: int
    created_at: str
    updated_at: str


class PersonRowOut(Answer):
    id: str
    name: str
    role: str
    meetings_90d: int
    minutes_90d: int
    last_met: str | None
    next_meeting: str | None
    follow_ups: int


class PersonMeetingOut(Answer):
    id: str
    title: str
    kind: str
    start_at: str
    day: str
    minutes: int
    rating: int | None
    note: str
    upcoming: bool
    skipped: bool
    cancelled: bool


class PersonFollowUpOut(Answer):
    id: str
    title: str
    status: str
    due_date: str | None


class PersonNoteOut(Answer):
    id: str
    title: str
    linked: bool
    snippet: str
    updated_at: str


class PersonDetailOut(Answer):
    """A person's page. ``follow_ups`` is the list here; in the overview it is their number."""

    id: str
    name: str
    role: str
    meetings_90d: int
    minutes_90d: int
    last_met: str | None
    next_meeting: str | None
    talking_points: str
    minutes_30d: int
    avg_rating: float | None
    meetings: list[PersonMeetingOut]
    follow_ups: list[PersonFollowUpOut]
    notes: list[PersonNoteOut]
    handed: list[TaskOut]  # the open tasks that are with them
    handed_done: list[TaskOut]  # and those finished in the last weeks


class RevOut(Answer):
    rev: int
