"""Open points (B-121): every unticked checklist line of the notes, in one list.

The list reads ``note_points``. A tick is an ordinary save of the note, on top of the revision the
list was read at: when the note has changed since, nothing is written.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field

from ppos.application.notes import NoteService
from ppos.application.ports import PointRow, UnitOfWork, UnitOfWorkFactory
from ppos.application.task_links import TaskRef, refs_in
from ppos.application.tasks import TaskService
from ppos.domain.meetings import Person
from ppos.domain.note_points import Point, points, ticked
from ppos.domain.notes import Note
from ppos.domain.task_links import box_done
from ppos.domain.tasks import Task, TaskStatus
from ppos.domain.wikilinks import title_key
from ppos.shared.errors import ConflictError, LockedError

CHANGED = "this note has changed since the list was read: nothing was written"
_TITLE = 200  # a task's title, as "Make a task" in the editor cuts it


@dataclass
class OpenPoint:
    position: int
    digest: str
    heading: str
    text: str
    task: TaskRef | None
    people: list[str]  # ids of the people this line is about


@dataclass
class NotePoints:
    note_id: str
    title: str
    rev: int
    updated_at: str
    project_id: str | None
    points: list[OpenPoint] = field(default_factory=list)


@dataclass
class OpenPoints:
    notes: list[NotePoints]  # newest first
    people: dict[str, str]  # id -> name, of those in the list
    projects: dict[str, str]  # id -> name, of those in the list


def _is_open(row: PointRow, ref: TaskRef | None) -> bool:
    """A tied line is as open as its task is; any other line as its box says."""
    if ref is not None:
        done = box_done(ref.status == TaskStatus.DONE, ref.deleted_at, row.updated_at)
        if done is not None:
            return not done
    return not row.done


def _people_of_notes(uow: UnitOfWork, people: dict[str, Person]) -> dict[str, list[str]]:
    """The people a note links to outside its checklist lines: they are about every line of it. A
    name written in one line is that line's alone."""
    in_lines = Counter(uow.notes.names_in_points())
    out: dict[str, list[str]] = {}
    for note_id, key, count in uow.notes.links_to([*people]):
        if count > in_lines[(note_id, key)]:
            out.setdefault(note_id, []).append(people[key].id)
    return out


class OpenPointsService:
    def __init__(self, uow: UnitOfWorkFactory, notes: NoteService, tasks: TaskService) -> None:
        self._uow = uow
        self._notes = notes
        self._tasks = tasks

    def list(self, person_id: str | None = None, only: set[str] | None = None) -> OpenPoints:
        """Every open point; with ``person_id`` only that person's: the line names them, or the
        note links to them. ``only``: these notes alone."""
        with self._uow.read() as uow:
            rows = uow.notes.open_points()
            if only is not None:
                rows = [r for r in rows if r.note_id in only]
            refs = refs_in(uow, list(dict.fromkeys(r.task for r in rows if r.task)))
            people = {title_key(p.name): p for p in uow.people.find()}
            of_note = _people_of_notes(uow, people)
            out: dict[str, NotePoints] = {}
            named: set[str] = set()
            for row in rows:
                ref = refs.get(row.task) if row.task else None
                if not _is_open(row, ref):
                    continue
                who = [people[n].id for n in row.names if n in people]  # this line's own
                who = list(dict.fromkeys([*who, *of_note.get(row.note_id, [])]))
                if person_id is not None and person_id not in who:
                    continue
                note = out.get(row.note_id)
                if note is None:
                    note = out[row.note_id] = NotePoints(
                        row.note_id,
                        row.title,
                        row.rev,
                        row.updated_at.isoformat(),
                        row.project_id,
                    )
                if ref is not None and ref.deleted_at is not None:
                    ref = None  # a line whose task is gone is a plain line again
                note.points.append(
                    OpenPoint(row.position, row.digest, row.heading, row.text, ref, who)
                )
                named.update(who)
            wanted = {n.project_id for n in out.values() if n.project_id}
            projects = (
                {p.id: p.name for p in uow.projects.find(include_archived=True) if p.id in wanted}
                if wanted
                else {}
            )
            return OpenPoints(
                list(out.values()),
                {p.id: p.name for p in people.values() if p.id in named},
                projects,
            )

    def _find(
        self, uow: UnitOfWork, note_id: str, position: int, digest: str, rev: int
    ) -> tuple[Note, Point]:
        """The line a list showed, only while the note is still as the list read it."""
        note = self._notes.readable(uow, note_id)
        if note.locked:
            raise LockedError("open points are not made from a locked note")
        found = next((p for p in points(note.body) if p.position == position), None)
        if note.rev != rev or found is None or found.digest != digest:
            raise ConflictError(CHANGED)
        return note, found

    def tick(self, note_id: str, position: int, digest: str, rev: int) -> int:
        """Tick one box: the only letter that changes. Returns the note's new revision."""
        with self._uow.read() as uow:
            note, point = self._find(uow, note_id, position, digest, rev)
        if point.done:
            return note.rev
        # the save checks ``rev`` again inside its own transaction
        saved = self._notes.update(note_id, {"body": ticked(note.body, point)}, base_rev=rev)
        return saved.rev

    def make_task(self, note_id: str, position: int, digest: str, rev: int) -> Task:
        """A task for a line, tied to it (B-120): the task and the link in one transaction."""
        with self._uow() as uow:
            note, point = self._find(uow, note_id, position, digest, rev)
            if point.task and refs_in(uow, [point.task]):
                raise ConflictError("this line has its task already")
            words = point.text
            long = len(words) > _TITLE
            task = self._tasks.create_in(
                uow,
                words[: _TITLE - 1].rstrip() + "…" if long else words,
                description=(f"{words}\n\n" if long else "") + f"From the note [[{note.title}]]",
            )
            end = note.body.find("\n", point.box_at)
            end = len(note.body) if end < 0 else end
            end -= note.body[:end].endswith("\r")
            head = note.body[:end]
            if (len(head) - len(head.rstrip("\\"))) % 2:  # a "\" line break stays at the end
                head = head[:-1]
            head = head.rstrip()  # so do the two spaces of the other kind
            body = f"{head} [task](#/task/{task.id}){note.body[len(head) :]}"
            self._notes.rewrite_in(uow, note, body, "task made")
            uow.commit()
            return task
