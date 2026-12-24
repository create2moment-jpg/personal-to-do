"""One read for a project's page (B-179): where was I, what is next, what waits for somebody.
Everything is gathered from what is there; nothing is kept a second time."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

from ppos.application.ports import TaskQuery, UnitOfWork, UnitOfWorkFactory
from ppos.domain.projects import PageItem, Project, Touched
from ppos.domain.tasks import Task, TaskKind, TaskStatus
from ppos.shared.clock import Clock
from ppos.shared.errors import NotFoundError

NEXT_SHOWN = 5
LIST_MAX = 200  # in progress, blocked and "show all": the total says how many there are
TOUCHED = 5
LATEST = 5
DONE_SHOWN = 10


@dataclass
class ProjectPage:
    project: Project
    open: int
    done: int
    done_latest: list[Task]  # the last ones finished
    done_week: int  # finished in the last seven days
    in_progress: list[Task]
    in_progress_total: int
    blocked: list[tuple[Task, list[str]]]  # with the titles of what each waits for
    blocked_total: int
    next: list[Task]
    next_total: int
    recent: list[Touched]
    notes: list[PageItem]
    notes_total: int
    boards: list[PageItem]
    boards_total: int


class ProjectPageService:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock) -> None:
        self._uow = uow_factory
        self._clock = clock

    def page(self, project_id: str, all_next: bool = False) -> ProjectPage:
        with self._uow.read() as uow:
            project = uow.projects.get(project_id)
            if project is None:
                raise NotFoundError("project", project_id)
            running, running_total = _tasks(
                uow, project_id, (TaskStatus.IN_PROGRESS,), None, "priority", LIST_MAX
            )
            blocked, blocked_total = _tasks(
                uow,
                project_id,
                (TaskStatus.PLANNED, TaskStatus.BACKLOG, TaskStatus.BLOCKED),
                True,
                "priority",
                LIST_MAX,
            )
            coming, coming_total = _tasks(
                uow,
                project_id,
                (TaskStatus.PLANNED, TaskStatus.BACKLOG),
                False,
                "next",
                LIST_MAX if all_next else NEXT_SHOWN,
            )
            done = uow.tasks.count(_query(project_id, (TaskStatus.DONE,), None))
            waits = uow.tasks.waiting_on([t.id for t in blocked])
            pages = uow.project_pages
            return ProjectPage(
                project=project,
                open=running_total + blocked_total + coming_total,
                done=done,
                done_latest=uow.tasks.find(
                    _query(project_id, (TaskStatus.DONE,), None, "completed", DONE_SHOWN)
                ),
                done_week=pages.done_since(project_id, self._clock.now() - timedelta(days=7)),
                in_progress=running,
                in_progress_total=running_total,
                blocked=[(t, waits.get(t.id, [])) for t in blocked],
                blocked_total=blocked_total,
                next=coming,
                next_total=coming_total,
                recent=pages.touched(project_id, TOUCHED),
                notes=pages.notes(project_id, LATEST),
                notes_total=pages.note_count(project_id),
                boards=pages.boards(project_id, LATEST),
                boards_total=pages.board_count(project_id),
            )


def _query(
    project_id: str,
    statuses: tuple[TaskStatus, ...],
    stuck: bool | None,
    order: str | None = None,
    limit: int = LIST_MAX,
) -> TaskQuery:
    # the same tasks as the counts on the project cards: no steps of a task, no roadmap items
    return TaskQuery(
        project_id=project_id,
        statuses=statuses,
        stuck=stuck,
        top_level_only=True,
        kinds=(TaskKind.TASK,),
        order=order,
        limit=limit,
    )


def _tasks(
    uow: UnitOfWork,
    project_id: str,
    statuses: tuple[TaskStatus, ...],
    stuck: bool | None,
    order: str,
    limit: int,
) -> tuple[list[Task], int]:
    query = _query(project_id, statuses, stuck, order, limit)
    found = uow.tasks.find(query)
    total = len(found) if len(found) < limit else uow.tasks.count(query)
    return found, total
