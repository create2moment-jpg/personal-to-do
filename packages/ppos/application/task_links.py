"""Lines of notes tied to tasks (B-120): how the tied tasks are, and which notes name a task.

A tie is only the link in the note's text, so there is nothing to keep in step: it moves, is copied
and comes back with the text. Locked notes are not read.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime

from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.task_links import box_done, line_of, set_boxes, task_ids
from ppos.domain.tasks import Task, TaskStatus

MAX_REFS = 500
_MARK = "](#/task/"


@dataclass(frozen=True)
class TaskRef:
    id: str  # the id the link names
    task_id: str  # the present one (a repeating task hands over when it is done)
    title: str
    status: TaskStatus
    scheduled_date: date | None
    deleted_at: datetime | None


@dataclass(frozen=True)
class NoteLine:
    note_id: str
    title: str
    line: str
    link_id: str  # the id in that link (an earlier occurrence of a repeating task, maybe)


def refs_in(uow: UnitOfWork, ids: list[str]) -> dict[str, TaskRef]:
    """How the tasks of these links are now; a task that was removed for good has no entry."""
    out: dict[str, TaskRef] = {}
    follows: dict[str, str] | None = None
    for asked in ids:
        task: Task | None = uow.tasks.get(asked)
        if task is None:
            continue
        seen = {task.id}
        while task.status == TaskStatus.DONE:  # to the next occurrence, while there is one
            follows = uow.tasks.repeat_followups() if follows is None else follows
            nxt = follows.get(task.id)
            later = uow.tasks.get(nxt) if nxt and nxt not in seen else None
            if later is None or later.deleted_at is not None:
                break
            seen.add(later.id)
            task = later
        out[asked] = TaskRef(
            asked, task.id, task.title, task.status, task.scheduled_date, task.deleted_at
        )
    return out


def boxes_as_tasks(uow: UnitOfWork, body: str, saved: datetime) -> str:
    """The text with the boxes of tied lines as their tasks are now (for exports)."""
    refs = refs_in(uow, task_ids(body))
    if not refs:
        return body

    def done(task_id: str) -> bool | None:
        ref = refs.get(task_id)
        if ref is None:
            return None
        return box_done(ref.status == TaskStatus.DONE, ref.deleted_at, saved)

    return set_boxes(body, done)


class TaskLinkService:
    def __init__(self, uow_factory: UnitOfWorkFactory) -> None:
        self._uow = uow_factory

    def refs(self, ids: list[str]) -> list[TaskRef]:
        with self._uow.read() as uow:
            return list(refs_in(uow, list(dict.fromkeys(ids))[:MAX_REFS]).values())

    def notes_of(self, task_id: str) -> list[NoteLine]:
        """The notes with a line tied to this task, or to an earlier occurrence of it."""
        with self._uow.read() as uow:
            before: dict[str, str] = {new: old for old, new in uow.tasks.repeat_followups().items()}
            ids, at = {task_id}, task_id
            while (at := before.get(at, "")) and at not in ids:
                ids.add(at)
            out: list[NoteLine] = []
            for note in uow.notes.holding(_MARK):
                found = line_of(note.body, ids)
                if found is not None:
                    out.append(NoteLine(note.id, note.title, found[1], found[0]))
            return out
