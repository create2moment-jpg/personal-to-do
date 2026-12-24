from __future__ import annotations

from dataclasses import asdict
from datetime import date, datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel

from ppos.application.ports import TaskQuery
from ppos.domain.tasks import Priority, TaskKind, TaskStatus
from ppos.shared.errors import NotFoundError, ValidationError
from ppos_api.answers import declared
from ppos_api.answers.planning import (
    EstimatesGivenOut,
    EstimatesUndoneOut,
    TaskCountOut,
    TasksEmptiedOut,
    WithoutEstimateOut,
)
from ppos_api.deps import ContainerDep
from ppos_api.schemas import (
    CrumbOut,
    Out,
    RollupOut,
    TaskCreate,
    TaskMove,
    TaskOut,
    TaskUpdate,
)

router = APIRouter(prefix="/api/tasks", tags=["tasks"])


class TaskFilters:
    """Query-string filters shared by the task list and its count."""

    def __init__(
        self,
        status_: list[TaskStatus] = Query(default=[], alias="status"),  # noqa: B008
        scheduled_date: date | None = None,
        unscheduled: bool = False,
        project_id: str | None = None,
        parent_id: str | None = None,
        top_level: bool = False,
        plannable: bool = False,
        kind: list[TaskKind] = Query(default=[]),  # noqa: B008
        tag: str | None = None,
        q: str | None = None,
        completed_since: datetime | None = None,
        with_person: str | None = None,
        with_somebody: bool = False,
    ) -> None:
        self.statuses = tuple(status_)
        self.scheduled_date = scheduled_date
        self.unscheduled = unscheduled
        self.project_id = project_id
        self.parent_id = parent_id
        self.top_level = top_level
        self.plannable = plannable
        self.kinds = tuple(kind)
        self.tag = tag
        self.q = q
        self.completed_since = completed_since
        self.with_person = with_person
        self.with_somebody = with_somebody

    def query(self, *, limit: int = 1, offset: int = 0, order: str | None = None) -> TaskQuery:
        return TaskQuery(
            statuses=self.statuses,
            scheduled_date=self.scheduled_date,
            unscheduled_only=self.unscheduled,
            project_id=self.project_id,
            parent_id=self.parent_id,
            top_level_only=self.top_level,
            plannable_only=self.plannable,
            kinds=self.kinds,
            tag=self.tag,
            text=self.q,
            completed_from=self.completed_since,
            with_person_id=self.with_person,
            with_somebody=self.with_somebody,
            order=order,
            limit=limit,
            offset=offset,
        )


@router.get("", response_model=list[TaskOut])
def list_tasks(
    c: ContainerDep,
    filters: TaskFilters = Depends(),  # noqa: B008
    order: Literal["priority", "due", "newest"] | None = None,
    limit: int = Query(default=200, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
) -> list[TaskOut]:
    tasks = c.tasks.find(filters.query(limit=limit, offset=offset, order=order))
    return [TaskOut.model_validate(t) for t in tasks]


@router.get("/count", responses=declared(TaskCountOut))
def count_tasks(c: ContainerDep, filters: TaskFilters = Depends()) -> dict[str, int]:  # noqa: B008
    """How many tasks match the same filters as the list (the list itself is paged)."""
    return {"total": c.tasks.count(filters.query())}


@router.get("/rollups", response_model=dict[str, RollupOut])
def rollups(c: ContainerDep) -> dict[str, RollupOut]:
    """For every item with something below it: counts by status, estimate, dates, progress."""
    return {k: RollupOut.model_validate(asdict(v)) for k, v in c.tasks.rollups().items()}


@router.get("/roadmap", response_model=list[TaskOut])
def roadmap(c: ContainerDep, loose: bool = False) -> list[TaskOut]:
    """The roadmap outline's items: initiatives, epics, stories and everything below them
    (``loose``: plus the open tasks that are filed under nothing)."""
    return [TaskOut.model_validate(t) for t in c.tasks.roadmap(loose)]


@router.get("/trails", response_model=dict[str, list[CrumbOut]])
def trails(c: ContainerDep) -> dict[str, list[CrumbOut]]:
    """For every item under an initiative, epic or story: that trail, outermost first."""
    return {k: [CrumbOut.model_validate(asdict(x)) for x in v] for k, v in c.tasks.trails().items()}


@router.get("/blocked-ids", response_model=list[str])
def blocked_ids(c: ContainerDep) -> list[str]:
    """Open tasks that still wait for an unfinished dependency."""
    return sorted(c.tasks.blocked_ids())


@router.post("", response_model=TaskOut, status_code=status.HTTP_201_CREATED)
def create_task(body: TaskCreate, c: ContainerDep) -> TaskOut:
    data = body.model_dump()
    title = data.pop("title")
    task_status = data.pop("status")
    scheduled = data.pop("scheduled_date")
    data["priority"] = Priority(data["priority"])
    if data.get("position") is None:
        data.pop("position", None)  # the server puts it last
    if data.get("outline_position") is None:
        data.pop("outline_position", None)
    parent = c.tasks.get(body.parent_id) if body.parent_id else None
    is_step = parent is not None and parent.kind == TaskKind.TASK  # a step of another task
    if (
        "estimate_minutes" not in body.model_fields_set
        and not is_step
        and body.kind == TaskKind.TASK
    ):
        # made in the app without an estimate: the workspace default (explicit null = none)
        data["estimate_minutes"] = c.settings_service.get().default_estimate_minutes or None
    return TaskOut.model_validate(
        c.tasks.create(title, status=task_status, scheduled_date=scheduled, **data)
    )


class AppliedItem(BaseModel):
    id: str
    stamp: str


class DefaultEstimateBody(BaseModel):
    minutes: int
    items: list[AppliedItem] = []


@router.get("/without-estimate", responses=declared(WithoutEstimateOut))
def without_estimate(c: ContainerDep) -> dict[str, int]:
    """How many open tasks have no estimate (what "Give N min to them" would change)."""
    return {"count": len(c.tasks.without_estimate())}


@router.post("/default-estimate", responses=declared(EstimatesGivenOut))
def apply_default_estimate(c: ContainerDep) -> dict[str, Any]:
    """One-off: give the default estimate to open tasks without one; returns what Undo needs."""
    minutes = c.settings_service.get().default_estimate_minutes
    if not minutes:
        raise ValidationError("set a default estimate first")
    items = []
    for task_id in c.tasks.without_estimate():
        done = c.tasks.update(task_id, {"estimate_minutes": minutes})
        items.append({"id": task_id, "stamp": done.updated_at.isoformat()})
    return {"minutes": minutes, "ids": [i["id"] for i in items], "items": items}


@router.post("/default-estimate/undo", responses=declared(EstimatesUndoneOut))
def undo_default_estimate(body: DefaultEstimateBody, c: ContainerDep) -> dict[str, int]:
    """Take the estimate back off the tasks the one-off changed, if untouched since."""
    restored = 0
    for item in body.items:
        try:
            t = c.tasks.get(item.id)
        except NotFoundError:
            continue
        if (
            body.minutes > 0
            and t.estimate_minutes == body.minutes
            and t.updated_at.isoformat() == item.stamp
        ):
            c.tasks.update(item.id, {"estimate_minutes": None})
            restored += 1
    return {"restored": restored}


class TrashPage(BaseModel):
    items: list[TaskOut]
    roots: int  # deleted items (a subtask that went with its parent is not counted apart)
    total: int  # every trashed row, subtasks included: what "empty" removes
    snapshot: str  # the server's time for this list: send it back as ``until`` when emptying


@router.get("/trash", response_model=TrashPage)
def trash(
    c: ContainerDep,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> TrashPage:
    """Deleted tasks, newest first, one page at a time; kept until you empty the trash."""
    roots, total = c.tasks.trash_counts()
    items = [TaskOut.model_validate(t) for t in c.tasks.trash(limit, offset)]
    return TrashPage(items=items, roots=roots, total=total, snapshot=c.clock.now().isoformat())


@router.delete("/trash", status_code=status.HTTP_200_OK, responses=declared(TasksEmptiedOut))
def empty_trash(
    c: ContainerDep,
    until: str = Query(description="the list's ``snapshot``: nothing deleted later is removed"),
    expect: int = Query(description="the list's ``total``"),
) -> dict[str, int]:
    """Delete what the list showed for good. 409, and nothing is removed, when the trash no
    longer holds exactly ``expect`` rows deleted at or before ``until``; ``skipped`` counts rows
    deleted after the list was made, which stay."""
    return c.tasks.empty_trash(until, expect)


@router.delete("/trash/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def purge_task(
    task_id: str, c: ContainerDep, deleted_at: str | None = Query(default=None)
) -> Response:
    """Delete one trashed task (and its trashed subtasks) for good. ``deleted_at``: the stamp the
    list showed; 409 when it was restored and deleted again since."""
    c.tasks.purge(task_id, deleted_at)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{task_id}/restore", response_model=TaskOut)
def restore_task(task_id: str, c: ContainerDep) -> TaskOut:
    return TaskOut.model_validate(c.tasks.restore(task_id))


class TaskRefOut(Out):
    """A task as a tied line of a note shows it."""

    id: str
    task_id: str  # the present occurrence of a repeating task
    title: str
    status: TaskStatus
    scheduled_date: date | None
    deleted_at: datetime | None


class NoteLineOut(Out):
    note_id: str
    title: str
    line: str
    link_id: str


@router.get("/refs", response_model=list[TaskRefOut])
def task_refs(c: ContainerDep, ids: str = Query(max_length=8_000)) -> list[TaskRefOut]:
    """How the tasks tied to lines of a note are (``ids``: comma separated; a task removed for
    good is left out)."""
    return [
        TaskRefOut.model_validate(r) for r in c.task_links.refs([i for i in ids.split(",") if i])
    ]


@router.get("/{task_id}/notes", response_model=list[NoteLineOut])
def task_notes(task_id: str, c: ContainerDep) -> list[NoteLineOut]:
    """The notes with a line tied to this task (locked notes are not looked at)."""
    return [NoteLineOut.model_validate(x) for x in c.task_links.notes_of(task_id)]


@router.get("/{task_id}", response_model=TaskOut)
def get_task(task_id: str, c: ContainerDep) -> TaskOut:
    return TaskOut.model_validate(c.tasks.get(task_id))


_PLAN_KEYS = ("status", "scheduled_date", "unschedule", "timebox_start")


@router.patch("/{task_id}", response_model=TaskOut)
def update_task(task_id: str, body: TaskUpdate, c: ContainerDep) -> TaskOut:
    changes, base = body.parts()
    plan = {k: changes.pop(k) for k in _PLAN_KEYS if k in changes}
    if not plan:
        return TaskOut.model_validate(c.tasks.update(task_id, changes, base))
    if set(changes) - {"due_date", "position"}:
        raise ValidationError(
            "status, day and start time change together with the deadline only; "
            "use POST /api/tasks/{id}/move to move a task and PATCH for its other fields"
        )
    if "scheduled_date" in plan and plan["scheduled_date"] is None:
        raise ValidationError(
            "scheduled_date cannot be null: send unschedule: true to clear the day"
        )
    if plan.get("timebox_start") is not None and (
        plan.get("unschedule") or plan.get("status") == TaskStatus.BACKLOG
    ):
        raise ValidationError(
            "a start time needs a day: it cannot be sent together with unschedule or backlog"
        )
    if plan.get("unschedule") and plan.get("scheduled_date") is not None:
        raise ValidationError("send either scheduled_date or unschedule, not both")
    if plan.get("timebox_start") is not None and not plan.get("unschedule"):
        task = c.tasks.get(task_id)
        plans_a_day = plan.get("scheduled_date") is not None or task.scheduled_date is not None
        if not plans_a_day and plan.get("status") in (None, TaskStatus.BACKLOG):
            raise ValidationError(
                "a start time needs a day: plan the task first or send scheduled_date"
            )
    extra: dict[str, Any] = {}
    if "due_date" in changes:
        extra["due_date"] = changes["due_date"]
    if "timebox_start" in plan:
        extra["timebox_start"] = plan["timebox_start"]
    if "position" in changes:
        extra["position"] = changes["position"]
    return TaskOut.model_validate(
        c.tasks.move(
            task_id,
            status=plan.get("status"),
            scheduled_date=plan.get("scheduled_date"),
            unschedule=bool(plan.get("unschedule")),
            **extra,
        )
    )


@router.post("/{task_id}/move", response_model=TaskOut)
def move_task(task_id: str, body: TaskMove, c: ContainerDep) -> TaskOut:
    return TaskOut.model_validate(
        c.tasks.move(
            task_id,
            status=body.status,
            scheduled_date=body.scheduled_date,
            unschedule=body.unschedule,
            position=body.position,
        )
    )


@router.delete("/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_task(task_id: str, c: ContainerDep) -> Response:
    c.tasks.delete(task_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{task_id}/dependencies", response_model=list[str])
def list_dependencies(task_id: str, c: ContainerDep) -> list[str]:
    return c.tasks.dependencies_of(task_id)


@router.get("/{task_id}/dependents", response_model=list[str])
def list_dependents(task_id: str, c: ContainerDep) -> list[str]:
    """Tasks that wait on this one, directly or not (they cannot become its blockers)."""
    return c.tasks.dependents_of(task_id)


@router.put("/{task_id}/dependencies/{depends_on}", status_code=status.HTTP_204_NO_CONTENT)
def add_dependency(task_id: str, depends_on: str, c: ContainerDep) -> Response:
    c.tasks.add_dependency(task_id, depends_on)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{task_id}/dependencies/{depends_on}", status_code=status.HTTP_204_NO_CONTENT)
def remove_dependency(task_id: str, depends_on: str, c: ContainerDep) -> Response:
    c.tasks.remove_dependency(task_id, depends_on)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
