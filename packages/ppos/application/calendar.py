"""Month overview for the calendar gadget: what each day holds, counted."""

from __future__ import annotations

import calendar
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, tzinfo

from ppos.application.meetings import MeetingService
from ppos.application.ports import TaskQuery
from ppos.application.tasks import TaskService
from ppos.domain.meetings import Attendance
from ppos.domain.tasks import TaskStatus
from ppos.shared.errors import ValidationError


@dataclass(frozen=True)
class DayMarks:
    day: date
    meetings: int  # attended meetings and calls starting that day
    planned: int  # open tasks scheduled that day
    due: int  # open tasks due that day
    done: int  # tasks completed that day


def month_marks(
    month: str, tasks: TaskService, meetings: MeetingService, tz: Callable[[], tzinfo]
) -> list[DayMarks]:
    try:
        year, mon = (int(x) for x in month.split("-"))
        first = date(year, mon, 1)
    except ValueError as exc:
        raise ValidationError("month must look like 2026-11") from exc
    last = date(year, mon, calendar.monthrange(year, mon)[1])
    counts: dict[date, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    found, series = meetings.between(first, last)
    zone = tz()
    for m in found:
        if m.cancelled:
            continue
        if m.effective_status(series.get(m.series_key or "")) == Attendance.SKIPPED:
            continue
        counts[m.start_at.astimezone(zone).date()]["meetings"] += 1
    for t in tasks.find(TaskQuery(scheduled_from=first, scheduled_to=last, limit=5000)):
        if t.status != TaskStatus.DONE and t.scheduled_date:
            counts[t.scheduled_date]["planned"] += 1
    for t in tasks.find(TaskQuery(due_from=first, due_to=last, limit=5000)):
        if t.status != TaskStatus.DONE and t.due_date:
            counts[t.due_date]["due"] += 1
    start = datetime.combine(first, time.min, zone)
    end = datetime.combine(last + timedelta(days=1), time.min, zone)
    for t in tasks.find(TaskQuery(completed_from=start, completed_to=end, limit=5000)):
        if t.completed_at is not None:
            counts[t.completed_at.astimezone(zone).date()]["done"] += 1
    return [
        DayMarks(d, c["meetings"], c["planned"], c["due"], c["done"])
        for d, c in sorted(counts.items())
        if first <= d <= last
    ]
