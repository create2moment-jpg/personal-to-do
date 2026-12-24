"""Task and project use cases."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict
from datetime import date, datetime
from typing import Any

from ppos.application.bases import one_line, refuse_stale
from ppos.application.idempotency import Request
from ppos.application.ports import TaskQuery, UnitOfWork, UnitOfWorkFactory
from ppos.application.trash import plan_empty, require_same_stamp
from ppos.domain.notes import EntityType
from ppos.domain.projects import Project, ProjectStatus, clean_next_step
from ppos.domain.repeat import next_after, normalize_rule, parse_rule, repeats_from_completion
from ppos.domain.rollup import Crumb, Rollup, compute_rollups, compute_trails
from ppos.domain.tasks import (
    Priority,
    Task,
    TaskKind,
    TaskStatus,
    article,
    check_nesting,
    detect_dependency_cycle,
    normalize_tags,
    normalize_title,
    validate_minutes,
)
from ppos.domain.timebox import parse_start
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import NotFoundError, ValidationError

TASK_EDITABLE_FIELDS = frozenset(
    {
        "title",
        "description",
        "notes",
        "priority",
        "estimate_minutes",
        "actual_minutes",
        "project_id",
        "area",
        "parent_id",
        "tags",
        "due_date",
        "recurrence",
        "position",
        "outline_position",
        "goal_id",
        "kind",
        "with_person_id",
    }
)
# status and scheduled_date go through move() so invariants are applied in one place.

PROJECT_EDITABLE_FIELDS = frozenset(
    {"name", "description", "area", "status", "color", "emoji", "kind", "next_step"}
)


class _Unset:
    """Marks an argument that was not given (None means "clear it")."""


UNSET = _Unset()


class TaskService:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock) -> None:
        self._uow = uow_factory
        self._clock = clock

    # -- queries ---------------------------------------------------------
    def get(self, task_id: str) -> Task:
        with self._uow.read() as uow:
            return _require_task(uow, task_id)

    def find(self, query: TaskQuery) -> list[Task]:
        with self._uow.read() as uow:
            return uow.tasks.find(query)

    def count(self, query: TaskQuery) -> int:
        with self._uow.read() as uow:
            return uow.tasks.count(query)

    def rollups(self) -> dict[str, Rollup]:
        """What the work below each item adds up to (only items that have something below)."""
        with self._uow.read() as uow:
            rows = uow.tasks.nested_rows()
        return compute_rollups(rows, self._clock.today())

    def roadmap(self, include_loose: bool = False) -> list[Task]:
        """Everything the roadmap outline shows: initiatives, epics and stories, whatever sits
        below them, and (optionally) the open tasks that are filed under nothing."""
        with self._uow.read() as uow:
            return uow.tasks.roadmap_items(include_loose)

    def trails(self) -> dict[str, list[Crumb]]:
        """The initiative / epic / story an item sits under, outermost first."""
        with self._uow.read() as uow:
            return compute_trails(uow.tasks.roadmap_rows())

    def without_estimate(self) -> list[str]:
        """Open tasks with no estimate; steps of a task and tasks with steps are left alone."""
        with self._uow.read() as uow:
            return uow.tasks.unestimated_ids()

    def blocked_ids(self) -> set[str]:
        with self._uow.read() as uow:
            return uow.tasks.blocked_ids()

    def dependencies_of(self, task_id: str) -> list[str]:
        with self._uow.read() as uow:
            _require_task(uow, task_id)
            return uow.tasks.dependencies_of(task_id)

    def dependents_of(self, task_id: str) -> list[str]:
        """Every task that waits (directly or through others) on this one: none of them can be
        made a blocker of it without a cycle."""
        with self._uow.read() as uow:
            _require_task(uow, task_id)
            edges = uow.tasks.dependencies()
        found: set[str] = set()
        stack = [task_id]
        while stack:
            current = stack.pop()
            for waiter, needs in edges.items():
                if current in needs and waiter not in found:
                    found.add(waiter)
                    stack.append(waiter)
        found.discard(task_id)
        return sorted(found)

    # -- commands --------------------------------------------------------
    def create(
        self,
        title: str,
        *,
        status: TaskStatus = TaskStatus.BACKLOG,
        scheduled_date: date | None = None,
        completed_at: datetime | None = None,
        request: Request | None = None,
        timebox_start: str | None = None,
        **fields: Any,
    ) -> Task:
        """``completed_at`` only matters for a task created as done (an import keeps the day it
        was really finished); otherwise a done task counts as finished now.

        ``request``: the quick add it comes from; it is noted, so a repeat makes nothing."""
        with self._uow() as uow:
            task = self.create_in(
                uow,
                title,
                request=request,
                timebox_start=timebox_start,
                status=status,
                scheduled_date=scheduled_date,
                completed_at=completed_at,
                **fields,
            )
            uow.commit()
            return task

    def now(self) -> datetime:
        return self._clock.now()

    def create_in(
        self,
        uow: UnitOfWork,
        title: str,
        *,
        task_id: str | None = None,
        request: Request | None = None,
        private: bool = False,
        timebox_start: str | None = None,
        status: TaskStatus = TaskStatus.BACKLOG,
        scheduled_date: date | None = None,
        completed_at: datetime | None = None,
        **fields: Any,
    ) -> Task:
        """``create`` as one step of a larger transaction: the caller commits. ``private``: the
        title comes from locked text, so the history does not repeat it."""
        unknown = set(fields) - TASK_EDITABLE_FIELDS
        if unknown:
            raise ValidationError(f"unknown task fields: {sorted(unknown)}")
        now = self._clock.now()
        if fields.get("project_id"):
            _require_project(uow, fields["project_id"])
        if fields.get("goal_id") and uow.goals.get(fields["goal_id"]) is None:
            raise NotFoundError("goal", fields["goal_id"])
        if fields.get("with_person_id"):
            _require_person(uow, fields["with_person_id"])
            fields.setdefault("with_since", now)
        if "recurrence" in fields:
            fields["recurrence"] = normalize_rule(fields["recurrence"])
            if fields["recurrence"] and scheduled_date is not None:
                fields.setdefault("repeat_anchor", scheduled_date)
        kind = _kind(fields.get("kind", TaskKind.TASK))
        fields["kind"] = kind
        if fields.get("parent_id"):
            parent = _require_task(uow, fields["parent_id"])
            check_nesting(kind, parent.kind)
            fields["parent_kind"] = parent.kind
        if scheduled_date is not None and status == TaskStatus.BACKLOG:
            status = TaskStatus.PLANNED
        fields.setdefault("position", uow.tasks.max_position(status, scheduled_date) + 1)
        task = Task(
            id=task_id or (request.id if request else new_id()),
            title=title,
            created_at=now,
            updated_at=now,
            status=status,
            scheduled_date=scheduled_date,
            completed_at=(completed_at or now) if status == TaskStatus.DONE else None,
            timebox_start=parse_start(timebox_start),
            **fields,
        )
        uow.tasks.add(task)
        details = {} if private else {"title": task.title}
        if request:
            details |= request.details
        uow.audit.record("task", task.id, "create", details=details)
        return task

    def update(
        self, task_id: str, changes: Mapping[str, Any], base: Mapping[str, Any] | None = None
    ) -> Task:
        changes = dict(changes)
        since = changes.pop("with_since", None)  # Undo of a handover: the date it had
        if since is not None and not changes.get("with_person_id"):
            raise ValidationError("with_since goes with with_person_id")
        unknown = set(changes) - TASK_EDITABLE_FIELDS
        if unknown:
            raise ValidationError(f"fields not editable here: {sorted(unknown)}")
        with self._uow() as uow:
            task = _require_task(uow, task_id)
            refuse_stale(uow, f"task:{task_id}", base, changes, task, {"title": one_line})
            before = asdict(task)
            _check_structure(uow, task, changes)
            for key, value in changes.items():
                if key == "kind":
                    value = _kind(value)
                elif key == "title":
                    value = normalize_title(value)
                elif key == "tags":
                    value = normalize_tags(value)
                elif key in ("estimate_minutes", "actual_minutes"):
                    validate_minutes(key, value)
                    if key == "actual_minutes" and value is None:
                        value = 0
                elif key == "priority":
                    value = Priority(value)
                elif key == "outline_position":
                    if value is None:
                        raise ValidationError("outline_position needs a number")
                    value = float(value)
                elif key == "project_id" and value:
                    _require_project(uow, value)
                elif key == "goal_id" and value and uow.goals.get(value) is None:
                    raise NotFoundError("goal", value)
                elif key == "with_person_id":
                    value = value or None
                    if value != task.with_person_id:  # since when, for the one who has it now
                        if value:
                            _require_person(uow, value)
                        task.with_since = self._clock.now() if value else None
                elif key == "recurrence":
                    value = normalize_rule(value)
                    if value != task.recurrence:  # a new rule starts from where the task is planned
                        task.repeat_anchor = task.scheduled_date if value else None
                elif key == "parent_id" and value:
                    _validate_parent(uow, task, value)
                setattr(task, key, value)
            if "parent_id" in changes:
                parent = uow.tasks.get(task.parent_id) if task.parent_id else None
                task.parent_kind = parent.kind if parent else None
                if "outline_position" not in changes and task.parent_id != before["parent_id"]:
                    # filed under another parent without a place: last among its new siblings
                    task.outline_position = uow.tasks.max_outline_position(task.parent_id) + 1
            if since is not None:
                task.with_since = since
            task.updated_at = self._clock.now()
            uow.tasks.update(task)
            uow.audit.record("task", task.id, "update", details=_diff(before, asdict(task)))
            uow.commit()
            return task

    def timebox(self, task_id: str, day: date, start: str | None) -> Task:
        """Give a task a start time on ``day`` (scheduling it there), or clear it."""
        return self.timebox_many(day, [(task_id, start)])[0]

    def timebox_many(self, day: date, items: list[tuple[str, str | None]]) -> list[Task]:
        """Set several start times in one transaction (all or nothing)."""
        checked = [(task_id, parse_start(start)) for task_id, start in items]
        now = self._clock.now()
        out = []
        with self._uow() as uow:
            for task_id, start in checked:
                task = _require_task(uow, task_id)
                if task.status == TaskStatus.DONE and start is not None:
                    raise ValidationError("a finished task cannot be timeboxed")
                before = task.timebox_start
                if start is not None and task.scheduled_date != day:
                    task.schedule(day, now)
                    task.position = uow.tasks.max_position(task.status, day) + 1
                task.timebox_start = start
                task.updated_at = now
                uow.tasks.update(task)
                uow.audit.record(
                    "task",
                    task.id,
                    "timebox",
                    details={"day": day.isoformat(), "from": before, "to": start},
                )
                out.append(task)
            uow.commit()
        return out

    def move(
        self,
        task_id: str,
        *,
        status: TaskStatus | None = None,
        scheduled_date: date | None = None,
        unschedule: bool = False,
        position: float | None = None,
        due_date: date | _Unset | None = UNSET,
        timebox_start: str | _Unset | None = UNSET,
    ) -> Task:
        """Drag/drop: change state and/or day in one atomic step.

        ``due_date`` and ``timebox_start`` (None clears) ride along in the same transaction, so a
        deadline change and the re-plan it causes (and their Undo) are never half-applied."""
        start = parse_start(timebox_start) if not isinstance(timebox_start, _Unset) else None
        now = self._clock.now()
        with self._uow() as uow:
            task = _require_task(uow, task_id)
            before = {"status": task.status.value, "scheduled_date": str(task.scheduled_date)}
            was_unplanned = task.scheduled_date is None
            before_start = task.timebox_start
            before_slot = (task.status, task.scheduled_date)
            if unschedule:
                task.schedule(None, now)
            elif scheduled_date is not None:
                task.schedule(scheduled_date, now)
            spawn = False
            was_scheduled = task.scheduled_date  # before completion auto-dates it
            if status is not None and status != TaskStatus.DONE and task.status == TaskStatus.DONE:
                self._withdraw_followup(uow, task)
            if status is not None:
                if status == TaskStatus.DONE:
                    self._assert_dependencies_done(uow, task)
                    spawn = task.recurrence is not None and task.status != TaskStatus.DONE
                task.transition(status, now)
                if status != TaskStatus.BACKLOG and task.scheduled_date is None:
                    # Planned/active work without a day lands on today.
                    task.scheduled_date = self._clock.today()
            if (
                was_unplanned
                and task.recurrence
                and task.repeat_anchor is None
                and task.scheduled_date
            ):
                task.repeat_anchor = task.scheduled_date  # first day a routine gets = its phase
            if not isinstance(due_date, _Unset):
                task.due_date = due_date
            if not isinstance(timebox_start, _Unset):
                task.timebox_start = start if task.scheduled_date is not None else None
            if position is not None:
                task.position = position
            elif (task.status, task.scheduled_date) != before_slot:
                # only a task that changed column goes to the end of its new one; a write that
                # leaves it where it is (a start time, a no-op) keeps its place
                task.position = uow.tasks.max_position(task.status, task.scheduled_date) + 1
            task.updated_at = now  # every write counts: a late roll-over Undo must see it
            start_before = before_start
            uow.tasks.update(task)
            if spawn:
                self._spawn_next(uow, task, now, was_scheduled)
            if not isinstance(timebox_start, _Unset) and task.timebox_start != start_before:
                uow.audit.record(
                    "task",
                    task.id,
                    "timebox",
                    details={
                        "day": str(task.scheduled_date),
                        "from": start_before,
                        "to": task.timebox_start,
                    },
                )
            uow.audit.record(
                "task",
                task.id,
                "move",
                details={
                    "from": before,
                    "to": {"status": task.status.value, "scheduled_date": str(task.scheduled_date)},
                },
            )
            uow.commit()
            return task

    @staticmethod
    def _withdraw_followup(uow: UnitOfWork, reopened: Task) -> None:
        """Undoing the completion of a repeating task: drop the untouched next occurrence
        it spawned and give the repeat rule back, so the undo is a true undo."""
        if reopened.recurrence is not None:
            return
        follow_id = uow.tasks.spawned_followup(reopened.id)
        follow = uow.tasks.get(follow_id) if follow_id else None
        if (
            follow is None
            or follow.deleted_at is not None
            or follow.status == TaskStatus.DONE
            or follow.updated_at != follow.created_at  # edited since: keep it
        ):
            return
        reopened.recurrence = follow.recurrence
        uow.tasks.delete(follow.id)
        uow.links.delete_for_entity(EntityType.TASK, follow.id)
        uow.audit.record("task", follow.id, "repeat_withdrawn", details={"for": reopened.id})

    def _spawn_next(
        self, uow: UnitOfWork, done: Task, now: datetime, scheduled: date | None
    ) -> Task:
        """A repeating task was completed: create its next occurrence and hand the rule over."""
        assert done.recurrence is not None
        today = self._clock.today()
        # The occurrence the rule produced, not where the task happens to be planned now: a routine
        # moved by roll-over, "Move all to today" or a drag keeps its cadence and biweekly phase.
        anchor = done.repeat_anchor or scheduled or done.due_date or today
        # "From completion" counts from today; otherwise from the task's own date. Either way the
        # next occurrence is never in the past: a daily habit missed for a week does not leave a
        # week of overdue copies to tick through.
        count_from = anchor
        if repeats_from_completion(done.recurrence):
            count_from = today
            rule = parse_rule(done.recurrence)
            if rule is not None and rule.month_day and anchor > today:
                # "on the 15th", finished early: the occurrence just done was this month's,
                # so the next is the following one, not the next day
                count_from = anchor
        nxt = next_after(done.recurrence, count_from)
        for _ in range(1000):
            if nxt > today:
                break
            nxt = next_after(done.recurrence, nxt)
        shift = nxt - anchor
        status = TaskStatus.PLANNED if scheduled else TaskStatus.BACKLOG
        follow = Task(
            id=new_id(),
            title=done.title,
            created_at=now,
            updated_at=now,
            description=done.description,
            notes=done.notes,
            status=status,
            priority=done.priority,
            estimate_minutes=done.estimate_minutes,
            project_id=done.project_id,
            area=done.area,
            tags=list(done.tags),
            kind=done.kind,
            # still filed where it was when that is an initiative, epic or story (a step of another
            # task is not copied: the checklist belongs to the occurrence that had it)
            parent_id=done.parent_id if done.parent_kind not in (None, TaskKind.TASK) else None,
            parent_kind=done.parent_kind if done.parent_kind != TaskKind.TASK else None,
            due_date=done.due_date + shift if done.due_date else None,
            scheduled_date=nxt if scheduled else None,
            recurrence=done.recurrence,
            goal_id=done.goal_id,
            with_person_id=done.with_person_id,  # the routine stays with them
            with_since=done.with_since,
            position=uow.tasks.max_position(status, nxt if scheduled else None) + 1,
            timebox_start=done.timebox_start if scheduled else None,  # same time next time
            repeat_anchor=nxt,
        )
        uow.tasks.add(follow)
        done.recurrence = (
            None  # the rule lives on in the next occurrence; re-completing won't duplicate
        )
        uow.tasks.update(done)
        uow.audit.record(
            "task", follow.id, "repeat", details={"from": done.id, "on": nxt.isoformat()}
        )
        return follow

    def delete(self, task_id: str) -> list[str]:
        """Move a task and its subtasks to the trash (kept in the trash until you empty it)."""
        now = self._clock.now()
        with self._uow() as uow:
            task = _require_task(uow, task_id)
            ids = [task.id, *uow.tasks.descendant_ids(task.id)]
            for tid in ids:
                t = uow.tasks.get(tid)
                if t is not None and t.deleted_at is None:
                    t.deleted_at, t.updated_at = now, now
                    uow.tasks.update(t)
            uow.audit.record(
                "task", task_id, "delete", details={"title": task.title, "count": len(ids)}
            )
            uow.commit()
            return ids

    def restore(self, task_id: str) -> Task:
        """Take a task (with the subtasks deleted together with it) out of the trash."""
        now = self._clock.now()
        with self._uow() as uow:
            task = uow.tasks.get(task_id)
            if task is None or task.deleted_at is None:
                raise NotFoundError("deleted task", task_id)
            chain = [task]
            parent_id = task.parent_id
            while parent_id:  # a subtask needs its parent back too
                parent = uow.tasks.get(parent_id)
                if parent is None or parent.deleted_at is None:
                    break
                chain.append(parent)
                parent_id = parent.parent_id
            # everything below the item, and below each ancestor brought back with it, that went to
            # the trash in the same delete (the same instant); a sibling trashed earlier stays
            below: dict[str, Task] = {}
            chain_ids = {c.id for c in chain}
            for root in chain:
                for tid in uow.tasks.descendant_ids(root.id, trashed=True, stamp=root.deleted_at):
                    if tid not in below and tid not in chain_ids:
                        got = uow.tasks.get(tid)
                        if got is not None:
                            below[tid] = got
            for t in [*chain, *below.values()]:
                t.deleted_at, t.updated_at = None, now
                uow.tasks.update(t)
            uow.audit.record("task", task_id, "restore")
            uow.commit()
            return task

    def trash(self, limit: int = 50, offset: int = 0) -> list[Task]:
        """The deleted items, newest first, one page at a time."""
        with self._uow.read() as uow:
            return uow.tasks.trash_roots(limit, offset)

    def trash_counts(self) -> tuple[int, int]:
        """(items the trash list shows, every trashed row including subtasks)."""
        with self._uow.read() as uow:
            return uow.tasks.trash_counts()

    def purge(self, task_id: str, deleted_at: str | None = None) -> int:
        """Delete a trashed task (and its trashed subtasks) for good. ``deleted_at``: the stamp
        the list showed; refused (409) when it was restored and deleted again since."""
        with self._uow() as uow:
            task = uow.tasks.get(task_id)
            if task is None or task.deleted_at is None:
                raise NotFoundError("deleted task", task_id)
            require_same_stamp(task_id, task.deleted_at, deleted_at)
            ids = [task.id, *uow.tasks.descendant_ids(task.id, trashed=True)]
            uow.tasks.purge_ids(ids)
            for tid in ids:
                uow.links.delete_for_entity(EntityType.TASK, tid)
            uow.audit.record("task", task_id, "purge", details={"count": len(ids)})
            uow.wipe()
            uow.commit()
            return len(ids)

    def empty_trash(self, until: str, expect: int) -> dict[str, int]:
        """Remove what the trash list showed (see ``application.trash``): rows deleted at or
        before ``until``, only if there are still ``expect`` of them; later ones are kept."""
        with self._uow() as uow:
            plan = plan_empty(uow.tasks.trashed_stamps(), until, expect)
            uow.tasks.purge_ids(plan.delete)
            for tid in plan.delete:
                uow.links.delete_for_entity(EntityType.TASK, tid)
            if plan.delete:
                uow.audit.record("task", "trash", "empty", details={"removed": len(plan.delete)})
                uow.wipe()
            uow.commit()
            return {"removed": len(plan.delete), "skipped": len(plan.skipped)}

    def add_dependency(self, task_id: str, depends_on: str) -> None:
        with self._uow() as uow:
            _require_task(uow, task_id)
            _require_task(uow, depends_on)
            detect_dependency_cycle(task_id, depends_on, uow.tasks.dependencies())
            uow.tasks.add_dependency(task_id, depends_on)
            uow.audit.record("task", task_id, "add_dependency", details={"on": depends_on})
            uow.commit()

    def remove_dependency(self, task_id: str, depends_on: str) -> None:
        with self._uow() as uow:
            uow.tasks.remove_dependency(task_id, depends_on)
            uow.audit.record("task", task_id, "remove_dependency", details={"on": depends_on})
            uow.commit()

    @staticmethod
    def _assert_dependencies_done(uow: UnitOfWork, task: Task) -> None:
        for dep_id in uow.tasks.dependencies_of(task.id):
            dep = uow.tasks.get(dep_id)
            if dep is not None and dep.is_open and dep.deleted_at is None:
                raise ValidationError(f"blocked by unfinished dependency: {dep.title!r}")


class ProjectService:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock) -> None:
        self._uow = uow_factory
        self._clock = clock

    def find(self, include_archived: bool = False) -> list[Project]:
        with self._uow.read() as uow:
            return uow.projects.find(include_archived)

    def stats(self) -> dict[str, tuple[int, int]]:
        with self._uow.read() as uow:
            return uow.tasks.project_stats()

    def delete(self, project_id: str) -> None:
        """Remove a project; its tasks and notes stay, just without a project."""
        with self._uow() as uow:
            project = _require_project(uow, project_id)
            uow.projects.delete(project_id)
            uow.audit.record("project", project_id, "delete", details={"name": project.name})
            uow.commit()

    def create(self, name: str, **fields: Any) -> Project:
        unknown = set(fields) - PROJECT_EDITABLE_FIELDS
        if unknown:
            raise ValidationError(f"unknown project fields: {sorted(unknown)}")
        now = self._clock.now()
        with self._uow() as uow:
            if uow.projects.find_by_name(name):
                raise ValidationError(f"project {name!r} already exists")
            project = Project(id=new_id(), name=name, created_at=now, updated_at=now, **fields)
            uow.projects.add(project)
            uow.audit.record("project", project.id, "create", details={"name": project.name})
            uow.commit()
            return project

    def update(
        self, project_id: str, changes: Mapping[str, Any], base: Mapping[str, Any] | None = None
    ) -> Project:
        unknown = set(changes) - PROJECT_EDITABLE_FIELDS
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        with self._uow() as uow:
            project = _require_project(uow, project_id)
            made = {"name": one_line, "next_step": clean_next_step}
            refuse_stale(uow, f"project:{project_id}", base, changes, project, made)
            data = asdict(project) | dict(changes)
            data["status"] = ProjectStatus(data["status"])
            data["updated_at"] = self._clock.now()
            updated = Project(**data)  # re-run invariants
            clash = uow.projects.find_by_name(updated.name)
            if clash is not None and clash.id != project_id:
                raise ValidationError(f"project {updated.name!r} already exists")
            uow.projects.update(updated)
            uow.audit.record("project", project_id, "update", details=dict(changes))
            uow.commit()
            return updated


def _require_task(uow: UnitOfWork, task_id: str) -> Task:
    task = uow.tasks.get(task_id)
    if task is None or task.deleted_at is not None:  # trashed tasks are only reachable via restore
        raise NotFoundError("task", task_id)
    return task


def _require_person(uow: UnitOfWork, person_id: str) -> None:
    if uow.people.get(person_id) is None:
        raise NotFoundError("person", person_id)


def _require_project(uow: UnitOfWork, project_id: str) -> Project:
    project = uow.projects.get(project_id)
    if project is None:
        raise NotFoundError("project", project_id)
    return project


def _validate_parent(uow: UnitOfWork, task: Task, parent_id: str) -> None:
    if parent_id == task.id:
        raise ValidationError("a task cannot be its own parent")
    current: str | None = parent_id
    while current is not None:
        parent = _require_task(uow, current)
        if parent.parent_id == task.id:
            raise ValidationError("subtask nesting would create a cycle")
        current = parent.parent_id


def _kind(value: Any) -> TaskKind:
    try:
        return TaskKind(value)
    except ValueError:
        levels = ", ".join(k.value for k in TaskKind)
        raise ValidationError(f"{value!r} is not a kind of item (use one of: {levels})") from None


def _check_structure(uow: UnitOfWork, task: Task, changes: Mapping[str, Any]) -> None:
    """The roadmap levels stay sensible: the new kind fits under the (new) parent, and the
    children it already has still fit under the new kind."""
    if "kind" not in changes and "parent_id" not in changes:
        return
    kind = _kind(changes["kind"]) if "kind" in changes else task.kind
    parent_id = changes.get("parent_id", task.parent_id)
    if parent_id:
        check_nesting(kind, _require_task(uow, parent_id).kind)
    if kind != task.kind:
        for child in uow.tasks.find(TaskQuery(parent_id=task.id, limit=5000)):
            try:
                check_nesting(child.kind, kind)
            except ValidationError:
                raise ValidationError(
                    f"this cannot become {article(kind)}: it holds {article(child.kind)} "
                    f"({child.title!r}); move that first"
                ) from None


def _diff(before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    return {
        k: {"from": str(before[k]), "to": str(after[k])}
        for k in after
        if k != "updated_at" and before.get(k) != after[k]
    }
