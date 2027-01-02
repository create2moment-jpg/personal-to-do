"""When to remind (B-024, B-205), for the running app while its page cannot reach the owner.

The page has the same rules with the details (``lib/reminders.ts``, ``lib/renewals.ts``), and the
keys are the same, so what one has said the other does not say again. What is said outside the app
names nothing: a notification can be read by others, on a shared or a locked screen."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

from ppos.domain.meetings import Attendance, Meeting, MeetingSeries
from ppos.domain.renewals import Renewal
from ppos.domain.tasks import Task, TaskKind, TaskStatus

WINDOW = timedelta(minutes=10)  # a reminder is sent only this long after its moment
LEADS = (1, 2, 5, 10, 15)
TITLE = "Personal OS"
LOOK = "Something needs a look. Open the app to see it."


@dataclass(frozen=True)
class ReminderPrefs:
    enabled: bool = False
    meetings: bool = True
    meeting_lead: int = 5
    timeboxes: bool = True
    due_today: bool = True
    renewals: bool = True  # apart from "enabled"
    desktop: bool = True  # while the page is closed


@dataclass(frozen=True)
class Hint:
    key: str
    text: str


def starts_in(minutes: int) -> str:
    when = f"starts in {minutes} min" if minutes > 0 else "is starting"
    return f"Something {when}. Open the app to see it."


def stamp(at: datetime) -> str:
    """As the API writes a time, so the keys are the page's keys."""
    return at.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def due_hints(
    prefs: ReminderPrefs,
    now: datetime,
    day: date,
    local_minutes: int,
    work_start: int,
    meetings: Iterable[tuple[Meeting, MeetingSeries | None]],
    tasks: list[Task],
    due_today: list[Task],
) -> list[Hint]:
    if not prefs.enabled:
        return []
    out: list[Hint] = []
    if prefs.meetings:
        for m, series in meetings:
            if m.all_day or m.cancelled or m.effective_status(series) == Attendance.SKIPPED:
                continue
            at = m.start_at - timedelta(minutes=prefs.meeting_lead)
            if at <= now <= at + WINDOW and now < m.start_at + timedelta(minutes=1):
                left = max(0, round((m.start_at - now).total_seconds() / 60))
                out.append(Hint(f"meeting:{m.id}:{stamp(m.start_at)}", starts_in(left)))
    if prefs.timeboxes:
        for t in tasks:
            if not t.timebox_start or t.status == TaskStatus.DONE or t.scheduled_date != day:
                continue
            hour, minute = t.timebox_start.split(":")
            start = int(hour) * 60 + int(minute)
            if start <= local_minutes <= start + WINDOW.seconds // 60:
                out.append(Hint(f"timebox:{t.id}:{day}:{t.timebox_start}", starts_in(0)))
    if prefs.due_today and local_minutes >= work_start:
        planned = [t for t in tasks if t.due_date == day and t.status != TaskStatus.DONE]
        if planned or any(t.kind == TaskKind.TASK for t in due_today):
            out.append(Hint(f"due:{day}", LOOK))
    return out


def renewal_hints(prefs: ReminderPrefs, renewals: Iterable[Renewal], today: date) -> list[Hint]:
    """One step each: its own first reminder, a week before, the day before, the day, after it."""
    if not prefs.renewals:
        return []
    out = []
    for r in renewals:
        if r.state(today) == "later":
            continue
        left = r.days_left(today)
        near = next((str(s) for s in (0, 1, 7) if left <= s), "first")
        out.append(Hint(f"{r.id}:{r.due_on}:{'over' if left < 0 else near}", LOOK))
    return out
