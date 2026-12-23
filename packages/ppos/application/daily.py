"""Today view, daily plan and end-of-day review use cases."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, replace
from datetime import date, timedelta, timezone
from typing import Any

from ppos.application.bases import refuse_stale
from ppos.application.ports import TaskQuery, UnitOfWorkFactory
from ppos.domain.daily import CapacitySummary, DailyPlan, summarize_capacity
from ppos.domain.meetings import DayTime, Meeting, MeetingSeries
from ppos.domain.notes import Note
from ppos.domain.tasks import Task, TaskKind, TaskStatus
from ppos.shared.clock import Clock
from ppos.shared.errors import NotFoundError, ValidationError

REVIEW_FIELDS = frozenset({"unfinished", "blockers", "learning", "wins", "tomorrow_first_task"})
OPEN_STATUSES = (TaskStatus.PLANNED, TaskStatus.IN_PROGRESS, TaskStatus.BLOCKED)


@dataclass
class TodayView:
    day: date
    plan: DailyPlan
    tasks: list[Task]
    overdue: list[Task]
    due_today_unscheduled: list[Task]
    capacity: CapacitySummary
    journal: Note | None
    completed: list[Task] = field(default_factory=list)
    time: DayTime | None = None
    meetings: list[Meeting] = field(default_factory=list)
    series: dict[str, MeetingSeries] = field(default_factory=dict)
    # Open tasks due this day (or, for today and earlier, already past due) that are planned for
    # another day: a deadline must show on its own day wherever the work was scheduled.
    due_elsewhere: list[Task] = field(default_factory=list)


@dataclass
class DayRollOver:
    target: date
    tasks: list[Task] = field(default_factory=list)  # the ones that changed day
    moved: int = 0  # landed on ``target``
    held: int = 0  # landed on their (earlier) due day instead of passing it
    past_due: int = 0  # would have passed their deadline (held ones plus those left where they are)
    undo: list[dict[str, Any]] = field(default_factory=list)


def next_workday(day: date, workdays: list[int]) -> date:
    """The first day after ``day`` whose weekday is a workday (tomorrow if none is set)."""
    days = set(workdays)
    for i in range(1, 8):
        candidate = day + timedelta(days=i)
        if candidate.weekday() in days:
            return candidate
    return day + timedelta(days=1)


class DayService:
    def __init__(
        self,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        default_capacity_minutes: int,
        day_meetings: Callable[[date], tuple[DayTime, list[Meeting], dict[str, MeetingSeries]]]
        | None = None,
        unestimated_minutes: Callable[[], int] = lambda: 30,
        workdays: Callable[[], list[int]] = lambda: [0, 1, 2, 3, 4],
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._default_capacity = default_capacity_minutes
        self._day_meetings = day_meetings
        self._unestimated = unestimated_minutes
        self._workdays = workdays

    def plan_for(self, day: date) -> DailyPlan:
        with self._uow.read() as uow:
            return uow.days.get(day) or DailyPlan(day=day, capacity_minutes=self._default_capacity)

    def today_view(self, day: date | None = None) -> TodayView:
        day = day or self._clock.today()
        with self._uow.read() as uow:
            plan = uow.days.get(day) or DailyPlan(day=day, capacity_minutes=self._default_capacity)
            tasks = uow.tasks.find(TaskQuery(scheduled_date=day, limit=500))
            overdue = (
                uow.tasks.find(TaskQuery(statuses=OPEN_STATUSES, scheduled_before=day, limit=200))
                if day <= self._clock.today()
                else []
            )
            due_unscheduled = [
                t
                for t in uow.tasks.find(
                    TaskQuery(
                        statuses=(TaskStatus.BACKLOG,),
                        unscheduled_only=True,
                        plannable_only=True,
                        limit=500,
                    )
                )
                if t.due_date is not None and t.due_date <= day
            ]
            seen = {t.id for t in (*tasks, *overdue, *due_unscheduled)}
            today = self._clock.today()
            due_elsewhere = [
                t
                for t in uow.tasks.find(
                    TaskQuery(
                        statuses=(TaskStatus.BACKLOG, *OPEN_STATUSES),
                        top_level_only=True,
                        kinds=(TaskKind.TASK,),  # a deadline on an epic is not work to plan
                        due_from=day if day > today else None,
                        due_to=day,
                        limit=200,
                    )
                )
                if t.id not in seen
            ]
            journal = uow.notes.find_daily_journal(day)
        time: DayTime | None = None
        meetings: list[Meeting] = []
        series: dict[str, MeetingSeries] = {}
        if self._day_meetings is not None:
            time, meetings, series = self._day_meetings(day)
            if plan.capacity_mode == "auto":
                plan.capacity_minutes = time.capacity_minutes
        return TodayView(
            day=day,
            plan=plan,
            tasks=tasks,
            overdue=overdue,
            due_today_unscheduled=due_unscheduled,
            capacity=summarize_capacity(plan.capacity_minutes, tasks, self._unestimated()),
            journal=journal,
            completed=[t for t in tasks if t.status == TaskStatus.DONE],
            time=time,
            meetings=meetings,
            series=series,
            due_elsewhere=due_elsewhere,
        )

    def update_plan(
        self, day: date, changes: Mapping[str, Any], base: Mapping[str, Any] | None = None
    ) -> DailyPlan:
        allowed = {"objective", "capacity_minutes", "top_priority_ids", "capacity_mode"}
        unknown = set(changes) - allowed
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        with self._uow() as uow:
            plan = uow.days.get(day) or DailyPlan(day=day, capacity_minutes=self._default_capacity)
            refuse_stale(uow, f"day:{day}", base, changes, plan)
            for tid in changes.get("top_priority_ids", []):
                if uow.tasks.get(tid) is None:
                    raise NotFoundError("task", tid)
            updated = DailyPlan(
                day=day,
                capacity_minutes=int(changes.get("capacity_minutes", plan.capacity_minutes)),
                objective=str(changes.get("objective", plan.objective)),
                top_priority_ids=list(changes.get("top_priority_ids", plan.top_priority_ids)),
                review=plan.review,
                updated_at=self._clock.now(),
                capacity_mode=(
                    "manual"
                    if "capacity_minutes" in changes
                    else str(changes.get("capacity_mode", plan.capacity_mode))
                ),
            )
            if updated.capacity_mode not in ("auto", "manual"):
                raise ValidationError("capacity_mode must be auto or manual")
            uow.days.upsert(updated)
            uow.audit.record("day", day.isoformat(), "update_plan", details=dict(changes))
            uow.commit()
            return updated

    def save_review(
        self,
        day: date,
        changes: Mapping[str, Any],
        complete: bool,
        base: Mapping[str, Any] | None = None,
    ) -> DailyPlan:
        unknown = set(changes) - REVIEW_FIELDS
        if unknown:
            raise ValidationError(f"unknown review fields: {sorted(unknown)}")
        now = self._clock.now()
        with self._uow() as uow:
            plan = uow.days.get(day) or DailyPlan(day=day, capacity_minutes=self._default_capacity)
            refuse_stale(uow, f"day_review:{day}", base, changes, plan.review)
            review = replace(plan.review, **dict(changes))
            if complete:
                review.completed_at = now
            plan.review = review
            plan.updated_at = now
            uow.days.upsert(plan)
            uow.audit.record("day", day.isoformat(), "review", details={"complete": complete})
            uow.commit()
            return plan

    def review_draft(self, day: date) -> dict[str, Any]:
        """Deterministic pre-fill for the end-of-day review (no LLM needed)."""
        view = self.today_view(day)
        unfinished = [t for t in view.tasks if t.is_open and not t.is_subtask]
        blocked = [t for t in unfinished if t.status == TaskStatus.BLOCKED]
        return {
            "completed": [t.title for t in view.completed if not t.is_subtask],
            "unfinished": "\n".join(f"- {t.title}" for t in unfinished),
            "blockers": "\n".join(f"- {t.title}" for t in blocked),
            "tomorrow_first_task": unfinished[0].title if unfinished else "",
        }

    def roll_over(self, day: date, to: date | None = None) -> list[Task]:
        """The tasks ``roll_over_day`` changed (see there)."""
        return self.roll_over_day(day, to).tasks

    def roll_over_day(self, day: date, to: date | None = None) -> DayRollOver:
        """Move unfinished (non-done) tasks of ``day`` to ``to`` (default: the next workday).

        Like any move to another day, this drops a task's timebox time. Like the week roll-over,
        nothing is moved past its due date: a task whose deadline is still ahead lands on its due
        day (``held``), and one that is due on ``day`` or already overdue stays where it is
        (``past_due``). ``undo`` is what ``WeekService.undo_roll_over`` needs to put it back."""
        today = self._clock.today()
        if to is None:
            # never into a day that has already gone: rolling an old day lands on the next
            # workday from today on
            start = max(day, today - timedelta(days=1))
            target = next_workday(start, self._workdays())
        else:
            target = to
        if target <= day:
            raise ValidationError("roll-over target must be after the source day")
        now = self._clock.now()
        out = DayRollOver(target=target)
        with self._uow() as uow:
            for task in uow.tasks.find(TaskQuery(scheduled_date=day, statuses=OPEN_STATUSES)):
                land = target
                if task.due_date is not None and target > task.due_date:
                    out.past_due += 1
                    if task.due_date <= day or task.due_date < today:
                        continue  # no later day keeps its deadline: it stays, visibly late
                    land = task.due_date
                    out.held += 1
                else:
                    out.moved += 1
                record: dict[str, Any] = {
                    "id": task.id,
                    "status": task.status.value,
                    "scheduled_date": task.scheduled_date.isoformat()
                    if task.scheduled_date
                    else None,
                    "timebox_start": task.timebox_start,
                    "repeat_anchor": task.repeat_anchor.isoformat() if task.repeat_anchor else None,
                    "position": task.position,
                }
                task.schedule(land, now)
                if task.status == TaskStatus.IN_PROGRESS:
                    task.status = TaskStatus.PLANNED
                uow.tasks.update(task)
                record["stamp"] = task.updated_at.astimezone(timezone.utc).isoformat()
                out.undo.append(record)
                out.tasks.append(task)
            uow.audit.record(
                "day",
                day.isoformat(),
                "roll_over",
                details={
                    "to": target.isoformat(),
                    "count": len(out.tasks),
                    "held": out.held,
                    "past_due": out.past_due,
                },
            )
            uow.commit()
        return out
