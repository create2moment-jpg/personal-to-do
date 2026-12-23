"""Sprint and week use cases."""

from __future__ import annotations

import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any

from ppos.application.bases import one_line, refuse_stale
from ppos.application.meetings import MeetingService
from ppos.application.ports import TaskQuery, UnitOfWork, UnitOfWorkFactory
from ppos.application.settings import SettingsService
from ppos.domain import hidden
from ppos.domain.daily import DailyPlan, summarize_capacity
from ppos.domain.meetings import DayTime, Meeting, MeetingSeries, day_time
from ppos.domain.planning import (
    BurndownPoint,
    Commitment,
    ScopeEvent,
    Sprint,
    SprintStatus,
    WeeklyObjective,
    WeeklyPlan,
    burndown,
    monday_of,
)
from ppos.domain.repeat import is_short_routine, occurrence_on_or_after
from ppos.domain.tasks import Task, TaskKind, TaskStatus, article
from ppos.domain.timebox import parse_start
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError


def _next_sprint_number(existing: list[Sprint]) -> int:
    """One more than the highest "Sprint N" so far (counting sprints would repeat numbers)."""
    numbers = [
        int(m.group(1)) for s in existing if (m := re.fullmatch(r"Sprint (\d+)", s.name.strip()))
    ]
    return max(numbers, default=0) + 1


@dataclass
class SprintSummary:
    sprint: Sprint
    tasks: list[Task]
    committed_total: int
    committed_done: int
    stretch_total: int
    stretch_done: int
    committed_minutes: int
    remaining_minutes: int
    added_after_start: list[str]
    removed_after_start: list[str]
    burndown: list[BurndownPoint]
    days_total: int
    days_elapsed: int

    @property
    def completion_rate(self) -> float:
        return self.committed_done / self.committed_total if self.committed_total else 0.0


class SprintService:
    def __init__(
        self, uow_factory: UnitOfWorkFactory, clock: Clock, settings: SettingsService
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._settings = settings

    def find(self) -> list[Sprint]:
        with self._uow.read() as uow:
            return uow.sprints.find()

    def current(self) -> Sprint | None:
        """The active sprint, else the next planned one."""
        sprints = self.find()
        active = [s for s in sprints if s.status == SprintStatus.ACTIVE]
        if active:
            return active[0]
        planned = sorted(
            (s for s in sprints if s.status == SprintStatus.PLANNED), key=lambda s: s.start_date
        )
        return planned[0] if planned else None

    def create(
        self,
        name: str = "",
        goal: str = "",
        start_date: date | None = None,
        end_date: date | None = None,
    ) -> Sprint:
        today = self._clock.today()
        sprint_days = self._settings.get().sprint_length_days  # read before locking
        with self._uow() as uow:
            existing = uow.sprints.find()
            if start_date is None:
                latest_end = max(
                    (s.end_date for s in existing if s.status != SprintStatus.COMPLETED),
                    default=None,
                )
                start_date = max(today, latest_end + timedelta(days=1)) if latest_end else today
            end_date = end_date or start_date + timedelta(days=sprint_days - 1)
            now = self._clock.now()
            sprint = Sprint(
                id=new_id(),
                name=name or f"Sprint {_next_sprint_number(existing)}",
                goal=goal,
                start_date=start_date,
                end_date=end_date,
                created_at=now,
                updated_at=now,
            )
            for other in existing:
                if other.status != SprintStatus.COMPLETED and other.overlaps(sprint):
                    raise ConflictError(
                        f"overlaps with {other.name} ({other.start_date} – {other.end_date})"
                    )
            uow.sprints.add(sprint)
            uow.audit.record("sprint", sprint.id, "create", details={"name": sprint.name})
            uow.commit()
            return sprint

    def update(
        self, sprint_id: str, changes: Mapping[str, Any], base: Mapping[str, Any] | None = None
    ) -> Sprint:
        allowed = {"name", "goal", "start_date", "end_date", "review_summary", "review_lessons"}
        unknown = set(changes) - allowed
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        with self._uow() as uow:
            s = self._require(uow, sprint_id)
            refuse_stale(uow, f"sprint:{sprint_id}", base, changes, s, {"name": one_line})
            for k, v in changes.items():
                setattr(s, k, v)
            s.updated_at = self._clock.now()
            Sprint.__post_init__(s)
            for other in uow.sprints.find():
                if (
                    other.id != s.id
                    and other.status != SprintStatus.COMPLETED
                    and other.overlaps(s)
                ):
                    raise ConflictError(f"overlaps with {other.name}")
            uow.sprints.update(s)
            uow.commit()
            return s

    def start(self, sprint_id: str) -> Sprint:
        with self._uow() as uow:
            s = self._require(uow, sprint_id)
            if s.status != SprintStatus.PLANNED:
                raise ConflictError("only a planned sprint can be started")
            if any(o.status == SprintStatus.ACTIVE for o in uow.sprints.find()):
                raise ConflictError("another sprint is already active — complete it first")
            s.status = SprintStatus.ACTIVE
            s.updated_at = self._clock.now()
            uow.sprints.update(s)
            uow.audit.record("sprint", s.id, "start")
            uow.commit()
            return s

    def add_tasks(
        self, sprint_id: str, task_ids: list[str], commitment: Commitment = Commitment.COMMITTED
    ) -> list[Task]:
        now = self._clock.now()
        out: list[Task] = []
        with self._uow() as uow:
            s = self._require(uow, sprint_id)
            if s.status == SprintStatus.COMPLETED:
                raise ConflictError("the sprint is completed")
            for tid in task_ids:
                t = uow.tasks.get(tid)
                if t is None:
                    raise NotFoundError("task", tid)
                if t.is_subtask:
                    raise ValidationError("add the parent task; subtasks follow it")
                if t.kind != TaskKind.TASK:
                    raise ValidationError(
                        f"{t.title!r} is {article(t.kind)}: a sprint holds tasks, "
                        "so add the tasks under it instead"
                    )
                if t.sprint_id and t.sprint_id != sprint_id:
                    self._record_scope(uow, t.sprint_id, t, "remove", now)
                if t.sprint_id != sprint_id:
                    self._record_scope(
                        uow,
                        sprint_id,
                        t,
                        "add",
                        now,
                        commitment.value,
                        s.status == SprintStatus.ACTIVE,
                    )
                t.sprint_id = sprint_id
                t.commitment = commitment.value
                t.updated_at = now
                uow.tasks.update(t)
                out.append(t)
            uow.commit()
        return out

    def remove_task(self, task_id: str) -> Task:
        now = self._clock.now()
        with self._uow() as uow:
            t = uow.tasks.get(task_id)
            if t is None:
                raise NotFoundError("task", task_id)
            if t.sprint_id:
                s = self._require(uow, t.sprint_id)
                self._record_scope(
                    uow, s.id, t, "remove", now, after_start=s.status == SprintStatus.ACTIVE
                )
            t.sprint_id = None
            t.commitment = None
            t.updated_at = now
            uow.tasks.update(t)
            uow.commit()
            return t

    def summary(self, sprint_id: str) -> SprintSummary:
        today = self._clock.today()
        default = self._settings.get().default_task_minutes  # read before locking
        with self._uow.read() as uow:
            s = self._require(uow, sprint_id)
            tasks = uow.tasks.find(TaskQuery(sprint_id=sprint_id, plannable_only=True, limit=1000))
            events = uow.sprints.scope_events(sprint_id)
        committed = [t for t in tasks if t.commitment != Commitment.STRETCH.value]
        stretch = [t for t in tasks if t.commitment == Commitment.STRETCH.value]

        def w(t: Task) -> int:
            return t.estimate_minutes if t.estimate_minutes is not None else default

        added = [e.task_id for e in events if e.after_start and e.action == "add"]
        removed = [e.task_id for e in events if e.after_start and e.action == "remove"]
        elapsed = min(max((today - s.start_date).days + 1, 0), len(s.days))
        return SprintSummary(
            sprint=s,
            tasks=tasks,
            committed_total=len(committed),
            committed_done=sum(t.status == TaskStatus.DONE for t in committed),
            stretch_total=len(stretch),
            stretch_done=sum(t.status == TaskStatus.DONE for t in stretch),
            committed_minutes=sum(w(t) for t in committed),
            remaining_minutes=sum(w(t) for t in tasks if t.status != TaskStatus.DONE),
            added_after_start=added,
            removed_after_start=removed,
            burndown=burndown(s, tasks, events, today, default),
            days_total=len(s.days),
            days_elapsed=elapsed,
        )

    def complete(
        self, sprint_id: str, rollover: str, summary: str = "", lessons: str = ""
    ) -> tuple[Sprint, Sprint | None, int]:
        """Close the sprint. Open tasks roll over to the next sprint (created if
        needed) or back to the backlog."""
        if rollover not in ("next", "backlog"):
            raise ValidationError("rollover must be 'next' or 'backlog'")
        hidden.refuse(summary, lessons)
        now = self._clock.now()
        next_sprint: Sprint | None = None
        if rollover == "next":
            with self._uow.read() as uow:
                s = self._require(uow, sprint_id)
                planned = sorted(
                    (o for o in uow.sprints.find() if o.status == SprintStatus.PLANNED),
                    key=lambda o: o.start_date,
                )
            next_sprint = planned[0] if planned else None
            if next_sprint is None:
                start = max(self._clock.today(), s.end_date + timedelta(days=1))
                next_sprint = self.create(start_date=start)
        moved = 0
        with self._uow() as uow:
            s = self._require(uow, sprint_id)
            if s.status == SprintStatus.COMPLETED:
                raise ConflictError("sprint already completed")
            for t in uow.tasks.find(
                TaskQuery(sprint_id=sprint_id, plannable_only=True, limit=1000)
            ):
                if t.status == TaskStatus.DONE:
                    continue
                moved += 1
                self._record_scope(uow, s.id, t, "remove", now, after_start=False)
                if next_sprint is not None:
                    self._record_scope(uow, next_sprint.id, t, "add", now, t.commitment)
                    t.sprint_id = next_sprint.id
                else:
                    t.sprint_id = None
                    t.commitment = None
                t.updated_at = now
                uow.tasks.update(t)
            s.status = SprintStatus.COMPLETED
            s.completed_at = now
            s.review_summary = summary or s.review_summary
            s.review_lessons = lessons or s.review_lessons
            s.updated_at = now
            uow.sprints.update(s)
            uow.audit.record(
                "sprint", s.id, "complete", details={"rolled_over": moved, "to": rollover}
            )
            uow.commit()
        return s, next_sprint, moved

    def delete(self, sprint_id: str) -> None:
        with self._uow() as uow:
            s = self._require(uow, sprint_id)
            if s.status != SprintStatus.PLANNED:
                raise ConflictError("only planned sprints can be deleted")
            for t in uow.tasks.find(TaskQuery(sprint_id=sprint_id, limit=1000)):
                t.sprint_id = None
                t.commitment = None
                uow.tasks.update(t)
            uow.sprints.delete(sprint_id)
            uow.commit()

    @staticmethod
    def _record_scope(
        uow: UnitOfWork,
        sprint_id: str,
        t: Task,
        action: str,
        at: datetime,
        commitment: str | None = None,
        after_start: bool = False,
    ) -> None:
        uow.sprints.add_scope_event(
            ScopeEvent(sprint_id, t.id, action, commitment, after_start, at)
        )

    @staticmethod
    def _require(uow: UnitOfWork, sprint_id: str) -> Sprint:
        s = uow.sprints.get(sprint_id)
        if s is None:
            raise NotFoundError("sprint", sprint_id)
        return s


@dataclass
class WeekDay:
    day: date
    tasks: list[Task]
    time: DayTime
    capacity_minutes: int
    planned_minutes: int
    meetings: list[Meeting]
    # open tasks due this day that are planned for another day (or not planned at all)
    due: list[Task] = field(default_factory=list)


@dataclass
class WeekView:
    week_start: date
    plan: WeeklyPlan
    days: list[WeekDay]
    sprint: Sprint | None
    sprint_backlog: list[Task]
    series: dict[str, MeetingSeries] = field(default_factory=dict)


@dataclass
class WeekReview:
    week_start: date
    planned: int
    done: int
    open: int
    done_titles: list[str]
    open_titles: list[str]
    estimate_minutes: int
    actual_minutes: int
    meeting_minutes: int
    available_minutes: int
    work_minutes: int
    objectives: list[WeeklyObjective]
    missed_deadlines: list[Task] = field(default_factory=list)  # due this week, not done, past due


@dataclass
class WeekRollOver:
    moved: int
    kept_times: int  # repeating tasks keep their start time
    cleared_times: int  # every other task loses it (a start time belongs to its day)
    past_due: int = 0  # tasks whose due date is before the day they would land on
    spread: int = 0  # overdue tasks spread over the new week's workdays
    held: int = 0  # kept on their due day (before the new week) instead of passing their deadline
    kept_routines: list[str] = field(default_factory=list)  # slow routines left on their own date
    target: str = "next_week"  # "this_week" when an old week rolled into the current one
    # what a server-side Undo needs, per changed task (see WeekService.undo_roll_over)
    undo: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class _UndoItem:
    id: str
    stamp: datetime
    status: TaskStatus
    day: date | None
    start: str | None
    anchor: date | None
    position: float


def _read_undo_item(item: Mapping[str, Any]) -> _UndoItem:
    """One Undo record, checked: it can only describe a state a roll-over could have found
    (an open task; a planned or active one has a day, a backlog one has none)."""
    bad = ValidationError("this roll-over cannot be undone: unreadable record")
    try:
        status = TaskStatus(item["status"])
        stamp = datetime.fromisoformat(str(item["stamp"]))
        if stamp.tzinfo is None:
            raise bad
        day = date.fromisoformat(item["scheduled_date"]) if item.get("scheduled_date") else None
        anchor = date.fromisoformat(item["repeat_anchor"]) if item.get("repeat_anchor") else None
        position = float(item.get("position") or 0.0)
        start = parse_start(item.get("timebox_start")) if item.get("timebox_start") else None
        task_id = str(item["id"])
    except ValidationError:
        raise
    except (KeyError, ValueError, TypeError):
        raise bad from None
    if status == TaskStatus.DONE or not math.isfinite(position):
        raise bad
    if (status == TaskStatus.BACKLOG) != (day is None):
        raise bad  # planned work needs a day; the backlog has none
    if start and day is None:
        raise bad
    return _UndoItem(task_id, stamp, status, day, start, anchor, position)


class WeekService:
    def __init__(
        self,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        settings: SettingsService,
        meetings: MeetingService,
        sprints: SprintService,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._settings = settings
        self._meetings = meetings
        self._sprints = sprints

    def view(self, any_day: date | None = None) -> WeekView:
        week_start = monday_of(any_day or self._clock.today())
        week_end = week_start + timedelta(days=6)
        settings = self._settings.get()
        meetings, series = self._meetings.between(week_start, week_end)
        with self._uow.read() as uow:
            plan = uow.weeks.get(week_start) or WeeklyPlan(week_start=week_start)
            tasks = uow.tasks.find(
                TaskQuery(
                    scheduled_from=week_start,
                    scheduled_to=week_end,
                    plannable_only=True,
                    limit=2000,
                )
            )
            # The load counts subtasks too (a checklist is its steps), exactly as the day view does.
            scheduled_all = uow.tasks.find(
                TaskQuery(scheduled_from=week_start, scheduled_to=week_end, limit=5000)
            )
            due_open = uow.tasks.find(
                TaskQuery(
                    statuses=(
                        TaskStatus.BACKLOG,
                        TaskStatus.PLANNED,
                        TaskStatus.IN_PROGRESS,
                        TaskStatus.BLOCKED,
                    ),
                    plannable_only=True,
                    due_from=week_start,
                    due_to=week_end,
                    limit=500,
                )
            )
            plans: dict[date, DailyPlan | None] = {
                week_start + timedelta(days=i): uow.days.get(week_start + timedelta(days=i))
                for i in range(7)
            }
        sprint = self._sprint_for(week_start, week_end)
        backlog: list[Task] = []
        if sprint:
            with self._uow.read() as uow:
                backlog = [
                    t
                    for t in uow.tasks.find(
                        TaskQuery(sprint_id=sprint.id, plannable_only=True, limit=1000)
                    )
                    if t.status != TaskStatus.DONE and t.scheduled_date is None
                ]
        days: list[WeekDay] = []
        tz = settings.tz
        for i in range(7):
            d = week_start + timedelta(days=i)
            dt = day_time(d, meetings, series, settings)
            p = plans[d]
            cap = (
                p.capacity_minutes
                if p is not None and p.capacity_mode == "manual"
                else dt.capacity_minutes
            )
            day_tasks = [t for t in tasks if t.scheduled_date == d]
            planned = summarize_capacity(
                cap,
                [t for t in scheduled_all if t.scheduled_date == d],
                settings.default_task_minutes,
            ).planned_minutes
            day_meetings = [m for m in meetings if m.start_at.astimezone(tz).date() == d]
            days.append(
                WeekDay(
                    d,
                    sorted(day_tasks, key=lambda t: (t.status == TaskStatus.DONE, t.position)),
                    dt,
                    cap,
                    planned,
                    day_meetings,
                    [t for t in due_open if t.due_date == d and t.scheduled_date != d],
                )
            )
        return WeekView(week_start, plan, days, sprint, backlog, series)

    def update_plan(
        self, week_start: date, changes: Mapping[str, Any], base: Mapping[str, Any] | None = None
    ) -> WeeklyPlan:
        allowed = {
            "objectives",
            "notes",
            "review_wins",
            "review_lessons",
            "review_risks",
            "review_next_focus",
        }
        unknown = set(changes) - allowed - {"complete_review"}
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        week_start = monday_of(week_start)
        with self._uow() as uow:
            plan = uow.weeks.get(week_start) or WeeklyPlan(week_start=week_start)
            refuse_stale(uow, f"week:{week_start}", base, changes, plan)
            for k, v in changes.items():
                if k == "objectives":
                    plan.objectives = [
                        WeeklyObjective(
                            text=str(o["text"]),
                            done=bool(o.get("done", False)),
                            emoji=o.get("emoji") or None,
                        )
                        for o in v
                    ]
                elif k in allowed:
                    setattr(plan, k, v)
            if changes.get("complete_review"):
                plan.review_completed_at = self._clock.now()
            plan.updated_at = self._clock.now()
            WeeklyPlan.__post_init__(plan)
            uow.weeks.upsert(plan)
            uow.audit.record(
                "week", week_start.isoformat(), "update", details={"fields": sorted(changes)}
            )
            uow.commit()
            return plan

    def review(self, any_day: date) -> WeekReview:
        view = self.view(any_day)
        tasks = [t for d in view.days for t in d.tasks]
        done = [t for t in tasks if t.status == TaskStatus.DONE]
        open_ = [t for t in tasks if t.status != TaskStatus.DONE]
        today = self._clock.today()
        with self._uow.read() as uow:
            due_open = uow.tasks.find(
                TaskQuery(
                    statuses=(
                        TaskStatus.BACKLOG,
                        TaskStatus.PLANNED,
                        TaskStatus.IN_PROGRESS,
                        TaskStatus.BLOCKED,
                    ),
                    plannable_only=True,
                    due_from=view.week_start,
                    due_to=min(view.week_start + timedelta(days=6), today),
                    order="due",
                    limit=200,
                )
            )
        return WeekReview(
            week_start=view.week_start,
            planned=len(tasks),
            done=len(done),
            open=len(open_),
            done_titles=[t.title for t in done],
            open_titles=[t.title for t in open_],
            estimate_minutes=sum(t.estimate_minutes or 0 for t in done),
            actual_minutes=sum(t.actual_minutes for t in done),
            meeting_minutes=sum(d.time.meeting_minutes_total for d in view.days),
            available_minutes=sum(d.time.available_minutes for d in view.days),
            work_minutes=sum(d.time.work_minutes for d in view.days),
            objectives=view.plan.objectives,
            missed_deadlines=due_open,
        )

    def roll_over(self, any_day: date, to_week_start: date | None = None) -> int:
        return self.roll_over_week(any_day, to_week_start).moved

    def roll_over_week(self, any_day: date, to_week_start: date | None = None) -> WeekRollOver:
        """Move unfinished tasks of a week to the next one.

        - A routine that comes round at least weekly goes to its next occurrence on or after the
          new week, counted from its own date (so every-other-day or BYDAY phase is kept). A
          slower one (monthly, every other week) is left on its own date: moving it would shift
          its cadence, skipping it would lose it. They are listed in ``kept_routines``.
        - A task planned for a day still ahead keeps its weekday (Thursday stays Thursday).
        - A task that is already overdue is spread over the new week's workdays by free capacity,
          so the stale weekday does not just move the pile.
        - Nothing is moved past its due date: such a task lands on its due day when that day is
          still ahead, and otherwise stays where it is (visibly overdue). They are counted in
          ``past_due`` so the caller can say so.

        A start time belongs to its day: repeating tasks keep theirs, every other task loses it."""
        week_start = monday_of(any_day)
        today = self._clock.today()
        if to_week_start:
            new_start = monday_of(to_week_start)
        else:
            # "next week"; an old week rolls into the current one, never another past week
            new_start = max(week_start + timedelta(days=7), monday_of(today))
        if new_start <= week_start:
            raise ValidationError("roll-over target must be a later week")
        settings = self._settings.get()
        now = self._clock.now()
        default_minutes = settings.default_task_minutes
        if to_week_start is None and settings.workdays:
            # every workday of the target week is already gone (rolling an old week on a weekend):
            # go to the following week rather than into the past
            last_workday = max(new_start + timedelta(days=d) for d in settings.workdays)
            if last_workday < today:
                new_start += timedelta(days=7)
        shift = new_start - week_start
        target = "this_week" if new_start == monday_of(today) else "next_week"
        workdays = [new_start + timedelta(days=d) for d in sorted(settings.workdays)]
        workdays = [d for d in workdays if d >= today] or workdays  # not into days already gone
        # the same capacity a day shows on Today: working hours less the buffer
        capacity = int(settings.work_minutes * (1 - settings.buffer_percent / 100))
        moved = kept = cleared = past_due = spread_n = held = 0
        kept_routines: list[str] = []
        undo: list[dict[str, Any]] = []
        with self._uow() as uow:
            open_tasks = [
                t
                for t in uow.tasks.find(
                    TaskQuery(
                        scheduled_from=week_start,
                        scheduled_to=week_start + timedelta(days=6),
                        limit=2000,
                    )
                )
                if t.status != TaskStatus.DONE
            ]
            ids = {t.id for t in open_tasks}
            before = {
                t.id: {
                    "id": t.id,
                    "status": t.status.value,
                    "scheduled_date": t.scheduled_date.isoformat() if t.scheduled_date else None,
                    "timebox_start": t.timebox_start,
                    "repeat_anchor": t.repeat_anchor.isoformat() if t.repeat_anchor else None,
                    "position": t.position,
                }
                for t in open_tasks
            }
            load: dict[date, int] = {d: 0 for d in workdays}
            for t in uow.tasks.find(
                TaskQuery(
                    scheduled_from=new_start,
                    scheduled_to=new_start + timedelta(days=6),
                    limit=2000,
                )
            ):
                if t.status != TaskStatus.DONE and t.id not in ids and t.scheduled_date in load:
                    load[t.scheduled_date] += t.estimate_minutes or default_minutes

            def lands(t: Task, day: date) -> bool:
                """Plan ``t`` for ``day`` (or its due day); True when it went to the new week."""
                nonlocal moved, kept, cleared, past_due, held
                clamped = False
                if t.due_date is not None and day > t.due_date:
                    if t.due_date < today:
                        past_due += 1
                        return False  # already past due: stays where it is, visibly overdue
                    day = t.due_date  # on its due day (it is still ahead), not after it
                    clamped = True
                new_status = TaskStatus.PLANNED if t.status == TaskStatus.IN_PROGRESS else t.status
                was = before[t.id]
                anchor = t.repeat_anchor.isoformat() if t.repeat_anchor else None
                if (
                    day == t.scheduled_date
                    and new_status == t.status
                    and anchor == was["repeat_anchor"]
                ):
                    return False  # nothing would change: no write, no Undo, no deadline warning
                if clamped:
                    past_due += 1
                start = t.timebox_start
                undo.append(dict(was))
                t.schedule(day, now)
                if start and t.recurrence:
                    t.timebox_start = start
                    kept += 1
                elif start and not t.timebox_start:
                    cleared += 1
                if t.status == TaskStatus.IN_PROGRESS:
                    t.status = TaskStatus.PLANNED
                uow.tasks.update(t)
                undo[-1]["stamp"] = t.updated_at.astimezone(timezone.utc).isoformat()
                if day in load:
                    load[day] += t.estimate_minutes or default_minutes
                if day < new_start:
                    held += 1  # on its due day, still this week
                    return False
                moved += 1
                return True

            overdue: list[Task] = []
            for t in open_tasks:
                if t.recurrence:
                    if t.scheduled_date is not None and is_short_routine(t.recurrence):
                        try:
                            occ = occurrence_on_or_after(
                                t.recurrence,
                                t.repeat_anchor or t.scheduled_date,
                                max(new_start, today),
                            )
                            t.repeat_anchor = occ  # the rule's own date for this copy
                            lands(t, occ)
                        except ValidationError:
                            kept_routines.append(t.title)  # the rule has no later date
                    else:
                        kept_routines.append(t.title)
                elif t.scheduled_date is not None and t.scheduled_date < today:
                    overdue.append(t)
                else:
                    lands(t, (t.scheduled_date or week_start) + shift)
            for t in sorted(overdue, key=lambda x: (int(x.priority), x.due_date or date.max)):
                need = t.estimate_minutes or default_minutes
                fits = [d for d in workdays if load[d] + need <= capacity]
                day = fits[0] if fits else min(workdays, key=lambda d: load[d], default=new_start)
                if lands(t, day):
                    spread_n += 1
            if undo:
                uow.audit.record(
                    "week",
                    week_start.isoformat(),
                    "roll_over",
                    details={
                        "to": new_start.isoformat(),
                        "count": len(undo),
                        "tasks": [u["id"] for u in undo],
                    },
                )
            uow.commit()
        return WeekRollOver(
            moved, kept, cleared, past_due, spread_n, held, kept_routines, target, undo
        )

    def undo_roll_over(self, items: Sequence[Mapping[str, Any]]) -> tuple[int, int]:
        """Put tasks back as ``roll_over_week`` found them (day, state, start time, position and a
        routine's own repeat date). A task changed since the roll-over (its ``stamp`` no longer
        matches) is left alone, so a late Undo never reopens or re-plans later work.
        Returns ``(restored, skipped)``."""
        now = self._clock.now()
        parsed = [_read_undo_item(item) for item in items]  # all readable before any is changed
        restored = skipped = 0
        with self._uow() as uow:
            for rec in parsed:
                task = uow.tasks.get(rec.id)
                if task is None or task.deleted_at is not None:
                    skipped += 1
                    continue
                if task.updated_at.astimezone(timezone.utc) != rec.stamp.astimezone(timezone.utc):
                    skipped += 1
                    continue
                task.status = rec.status
                task.scheduled_date = rec.day
                task.timebox_start = rec.start if rec.day else None
                task.repeat_anchor = rec.anchor
                task.position = rec.position
                task.updated_at = now
                uow.tasks.update(task)
                restored += 1
            if parsed:
                uow.audit.record(
                    "week",
                    "roll-over",
                    "roll_over_undo",
                    details={"restored": restored, "skipped": skipped},
                )
            uow.commit()
        return restored, skipped

    def _sprint_for(self, start: date, end: date) -> Sprint | None:
        sprints = [s for s in self._sprints.find() if s.status != SprintStatus.COMPLETED]
        overlapping = [s for s in sprints if s.start_date <= end and start <= s.end_date]
        active = [s for s in overlapping if s.status == SprintStatus.ACTIVE]
        candidates = active or overlapping
        return candidates[0] if candidates else None
