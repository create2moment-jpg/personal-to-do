"""One read for a project's page (B-179): where was I, what is next, what waits for somebody.
Everything is gathered from what is there; nothing is kept a second time."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta, tzinfo

from ppos.application.open_points import open_texts
from ppos.application.ports import TaskQuery, UnitOfWork, UnitOfWorkFactory
from ppos.domain.project_activity import Activity, Met, PageMeeting, Week, week_bounds
from ppos.domain.projects import PageItem, Project, ProjectColumn, Touched
from ppos.domain.tasks import Task, TaskKind, TaskStatus
from ppos.shared.clock import Clock
from ppos.shared.errors import NotFoundError

NEXT_SHOWN = 5
LIST_MAX = 200  # in progress, blocked and "show all": the total says how many there are
TOUCHED = 5
LATEST = 5
DONE_SHOWN = 10
COLUMN_SHOWN = 5  # in a column of the side-by-side view
MEETINGS_SHOWN = 3  # coming, and past
POINTS_SHOWN = 5  # open points under a meeting: the total says how many there are
PEOPLE_SHOWN = 12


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
    meetings_next: list[PageMeeting]
    meetings_last: list[PageMeeting]
    people: list[Met]
    people_total: int
    activity: Activity


class ProjectPageService:
    def __init__(
        self, uow_factory: UnitOfWorkFactory, clock: Clock, tz: Callable[[], tzinfo]
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._tz = tz

    def activity(self, project_id: str, week: date | None = None) -> Activity:
        """What happened in the last twelve weeks, or in the one of them that has ``week``."""
        tz = self._tz()  # read before opening a transaction
        with self._uow.read() as uow:
            if uow.projects.get(project_id) is None:
                raise NotFoundError("project", project_id)
            found = self._weeks(uow, project_id, tz)
        if week is not None:
            monday = week - timedelta(days=week.weekday())
            found.weeks = [w for w in found.weeks if w.week == monday]
        return found

    def _weeks(self, uow: UnitOfWork, project_id: str, tz: tzinfo) -> Activity:
        now = self._clock.now()
        mondays, edges = week_bounds(now.astimezone(tz).date(), tz)
        weeks = [Week(monday) for monday in mondays]
        boards = uow.project_activity.fill(project_id, weeks, edges, now)
        since = uow.project_activity.recorded_since("board_edits") if boards else None
        older = since is not None and since.isoformat() > edges[0]
        return Activity(weeks, since.astimezone(tz).date() if since and older else None)

    def side_by_side(self) -> list[ProjectColumn]:
        """Every active project in one read, with the same number of queries for any number."""
        with self._uow.read() as uow:
            pages = uow.project_pages
            running = pages.running(COLUMN_SHOWN)
            stuck = pages.stuck(COLUMN_SHOWN)
            last = pages.last_activity()
            waits = uow.tasks.waiting_on([t.id for tasks, _ in stuck.values() for t in tasks])
            out = []
            for project in uow.projects.find():
                column = ProjectColumn(project, last_activity=last.get(project.id))
                column.in_progress, column.in_progress_total = running.get(project.id, ([], 0))
                column.blocked, column.blocked_total = stuck.get(project.id, ([], 0))
                for task in column.blocked:
                    task.waits_for = waits.get(task.id, [])
                out.append(column)
            return out

    def page(self, project_id: str, all_next: bool = False) -> ProjectPage:
        tz = self._tz()  # read before opening a transaction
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
            now = self._clock.now()
            coming_meetings, last_meetings = uow.project_activity.meetings(
                project_id, now, MEETINGS_SHOWN
            )
            _points(uow, [*coming_meetings, *last_meetings])
            people, people_total = uow.project_activity.met(project_id, now, PEOPLE_SHOWN)
            return ProjectPage(
                meetings_next=coming_meetings,
                meetings_last=last_meetings,
                people=people,
                people_total=people_total,
                activity=self._weeks(uow, project_id, tz),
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


def _points(uow: UnitOfWork, meetings: list[PageMeeting]) -> None:
    """The open points of each meeting's own note. A locked note has none to show."""
    notes = {m.note_id for m in meetings if m.note_id and not m.note_locked}
    found = open_texts(uow, notes) if notes else {}
    for m in meetings:
        texts = found.get(m.note_id or "", [])
        m.open_points, m.open_total = texts[:POINTS_SHOWN], len(texts)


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
