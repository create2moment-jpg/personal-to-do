"""Doing the steps the person ticked (B-140), and taking them back.

Each step goes through the ordinary service for it, so history, versions and locks hold. Undo
takes back what is still as the step left it; what was changed since stays, and is named."""

from __future__ import annotations

import threading
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import asdict, dataclass
from datetime import date, timedelta
from typing import Any

from ppos.application.notes import NoteService
from ppos.application.open_points import OpenPointsService
from ppos.application.ports import UnitOfWorkFactory
from ppos.application.tasks import TaskService
from ppos.application.undo import UndoBin
from ppos.domain import hidden
from ppos.domain.pictures import shown_name
from ppos.domain.tasks import Priority, Task, TaskStatus, blank_title
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, NotFoundError, PposError, ValidationError

MAX_APPLY = 20
Applied = tuple[list[str], list[tuple[str, str]], str]
Undone = tuple[int, list[tuple[str, str]], list[tuple[str, str]]]
# why a note was not put back as a whole, when its task and link could be taken back
_CHANGED = "the note was changed since"
_SIBLING = "another task made from this note stays"


@dataclass(frozen=True)
class Step:
    kind: str  # day | task | note
    title: str
    day: date | None = None
    priority: int | None = None
    task_id: str | None = None
    body: str = ""
    note_id: str | None = None  # the note a task comes from
    position: int | None = None  # ... and its checklist line, as it was read
    digest: str | None = None
    rev: int | None = None
    was: date | None = None  # a task to plan: the day it was planned for when the step was shown


@dataclass
class _Done:
    kind: str  # day | task | line | note
    title: str
    id: str
    after: dict[str, Any] | None = None  # the task as the step left it
    before: tuple[Any, ...] = ()
    note_id: str = ""
    version: int = 0
    rev: int = 0  # the note's revision right after the step


class AskStepService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        tasks: TaskService,
        notes: NoteService,
        open_points: OpenPointsService,
        require: Callable[[], None],
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._tasks = tasks
        self._notes = notes
        self._points = open_points
        self._require = require
        self._undo = UndoBin()
        # by the list's key: what it was, and what came of it
        self._applied: OrderedDict[str, tuple[list[Step], Applied]] = OrderedDict()
        self._one = threading.Lock()

    def forget(self) -> None:
        self._undo.forget()
        self._applied.clear()

    def apply(self, steps: list[Step], key: str) -> Applied:
        """(done, [(not done, why)], token for one Undo). A list that was done already is not
        done again: the same result comes back. Another list under that key is refused."""
        self._require()
        with self._one:
            if key not in self._applied:
                self._applied[key] = (list(steps), self._apply(steps))
                while len(self._applied) > 50:
                    self._applied.popitem(last=False)
            was, result = self._applied[key]
            if was != steps:
                raise ConflictError(
                    "this list was done already, with other steps: prepare it again"
                )
            return result

    def _apply(self, steps: list[Step]) -> Applied:
        if not 1 <= len(steps) <= MAX_APPLY:
            raise ValidationError(f"choose between 1 and {MAX_APPLY} steps")
        today = self._clock.today()
        for s in steps:
            if blank_title(shown_name(s.title)):  # as it will be written
                raise ValidationError("every step needs a title")
            hidden.refuse(s.title, s.body)
            if s.day and not today <= s.day <= today + timedelta(days=90):
                raise ValidationError("choose a day from today on, within three months")
        done: list[_Done] = []
        failed: list[tuple[str, str]] = []
        revs: dict[tuple[str, int], int] = {}  # a note's revision after our own lines
        for s in steps:
            try:
                done.append(self._do(s, revs))
            except PposError as exc:
                failed.append((s.title, str(exc)))
        token = self._undo.put(done) if done else ""
        with self._uow() as uow:
            uow.audit.record(
                "assistant", "ask_everywhere", "apply",
                details={"done": len(done), "failed": len(failed)},
            )  # fmt: skip
            uow.commit()
        return [d.title for d in done], failed, token

    def _do(self, s: Step, revs: dict[tuple[str, int], int]) -> _Done:
        title = " ".join(shown_name(s.title).split())[:200]
        if s.kind == "day":
            if not s.task_id or not s.day:
                raise ValidationError("a step for the plan needs a task and a day")
            t = self._tasks.get(s.task_id)
            if t.status == TaskStatus.DONE or t.deleted_at is not None:
                raise ValidationError("this task is finished or deleted by now")
            if t.scheduled_date != s.was or " ".join(shown_name(t.title).split())[:200] != title:
                raise ValidationError(
                    "this task was renamed or planned for another day since: left as it is"
                )
            before = (t.status, t.scheduled_date, t.position, t.timebox_start)
            moved = self._tasks.move(t.id, scheduled_date=s.day)
            return _Done("day", t.title, t.id, _as_left(moved), before)
        if s.kind == "note":
            note = self._notes.create(title, s.body[:8000])
            return _Done("note", note.title, note.id, rev=note.rev)
        if s.kind != "task":
            raise ValidationError("unknown kind of step")
        if s.position is not None:
            if not (s.note_id and s.digest and s.rev is not None):
                raise ValidationError("this step does not say which line it is for")
            rev = revs.get((s.note_id, s.rev), s.rev)
            made = self._points.make_task(s.note_id, s.position, s.digest, rev)
            revs[(s.note_id, s.rev)] = made.rev
            changes: dict[str, Any] = {}
            if title != made.title:
                changes["title"] = title
            if s.priority:
                changes["priority"] = s.priority
            task = self._tasks.update(made.task_id, changes) if changes else None
            if s.day:
                task = self._tasks.move(made.task_id, scheduled_date=s.day)
            task = task or self._tasks.get(made.task_id)
            return _Done(
                "line", title, made.task_id, _as_left(task),
                note_id=s.note_id, version=made.version, rev=made.rev,
            )  # fmt: skip
        description = ""
        if s.note_id:
            with self._uow.read() as uow:
                source = self._notes.readable(uow, s.note_id)
            if source.locked:
                raise ValidationError("that note is locked by now")
            description = f"From the note [[{source.title}]]"
        fields: dict[str, Any] = {"description": description} if description else {}
        if s.priority:
            fields["priority"] = Priority(s.priority)
        task = self._tasks.create(title, scheduled_date=s.day, **fields)
        return _Done("task", task.title, task.id, _as_left(task))

    def undo(self, token: str) -> Undone:
        """(taken back, left as it is, taken back but for the note's text), the last step first."""
        done: list[_Done] = self._undo.take(token)
        back = 0
        left: list[tuple[str, str]] = []
        partly: list[tuple[str, str]] = []
        # a note is put back as it was only while it is as our own steps left it: the revision
        # it has then, or why it cannot be
        after = {d.note_id: d.rev for d in done if d.kind == "line"}
        revs: dict[str, int | str] = {}
        for note_id, rev in after.items():
            try:
                revs[note_id] = rev if self._notes.get(note_id).rev == rev else _CHANGED
            except PposError:
                revs[note_id] = _CHANGED
        for d in reversed(done):
            kept = revs.get(d.note_id) if d.kind == "line" else None
            try:
                why = self._back(d, revs)
            except NotFoundError:
                why = "it is not there any more"
            except PposError as exc:
                why = str(exc)
            if why:
                left.append((d.title, why))
                if d.kind == "line" and isinstance(revs.get(d.note_id), int):
                    revs[d.note_id] = _SIBLING  # its link stays: the text before would lose it
            else:
                back += 1
                if isinstance(kept, str):
                    partly.append((d.title, kept))
        return back, left, partly

    def _unchanged(self, task_id: str, after: dict[str, Any] | None) -> bool:
        with self._uow.read() as uow:
            t = uow.tasks.get(task_id)
        return t is not None and t.deleted_at is None and _as_left(t) == after

    def _back(self, d: _Done, revs: dict[str, int | str]) -> str:
        """ "" when taken back as it was; else what stays, and why."""
        if d.kind == "note":
            note = self._notes.get(d.id)
            if note.locked or note.rev != d.rev:
                return "the note was changed since"
            self._notes.delete(d.id)
            return ""
        if not self._unchanged(d.id, d.after):
            return "the task was changed since"
        if d.kind == "day":
            status, day, position, start = d.before
            self._tasks.move(
                d.id, status=status, position=position, timebox_start=start,
                **({"scheduled_date": day} if day else {"unschedule": True}),
            )  # fmt: skip
        elif d.kind == "task":
            self._tasks.delete(d.id)
        else:
            rev = revs[d.note_id]
            if isinstance(rev, int):
                revs[d.note_id] = self._points.undo_task(d.note_id, d.id, rev, d.version)
            else:  # only the link and the task go, never the text
                self._points.undo_task(d.note_id, d.id, -1, d.version)
        return ""


def _as_left(task: Task) -> dict[str, Any]:
    """What a person can change on a task: its place in a list is not a change of the task."""
    got = asdict(task)
    for field in ("position", "outline_position", "updated_at", "parent_kind"):
        got.pop(field)
    return got
