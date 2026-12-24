"""Open points (B-121): every unticked checklist line of the notes, in one list.

The list reads ``note_points``. A tick is an ordinary save of the note, on top of the revision the
list was read at: when the note has changed since, nothing is written.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from typing import Literal

from ppos.application.notes import NoteService
from ppos.application.ports import PointRow, UnitOfWork, UnitOfWorkFactory
from ppos.application.task_links import TaskRef, refs_in
from ppos.application.tasks import TaskService
from ppos.domain.dialogues import AGREED
from ppos.domain.meetings import Person
from ppos.domain.note_points import Point, points, ticked
from ppos.domain.notes import EntityType, Note
from ppos.domain.task_links import LINK, box_done, item_links, without_link
from ppos.domain.tasks import TaskStatus
from ppos.domain.wikilinks import heading_key, title_key
from ppos.shared.errors import ConflictError, LockedError, ValidationError

CHANGED = "this note has changed since the list was read: nothing was written"
_TITLE = 200  # a task's title, as "Make a task" in the editor cuts it


Was = Literal["new", "trash", "purged", "kept"]  # what the line was tied to before


@dataclass
class MadeTask:
    task_id: str
    title: str
    rev: int  # of the note with the link
    version: int  # the note's text before, for Undo
    was: Was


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


def open_texts(uow: UnitOfWork, notes: set[str]) -> dict[str, list[str]]:
    """The open lines of these notes, in their order, as the list of open points reads them."""
    rows = uow.notes.open_points(notes)
    refs = refs_in(uow, list(dict.fromkeys(r.task for r in rows if r.task)))
    out: dict[str, list[str]] = {}
    for row in rows:
        if _is_open(row, refs.get(row.task) if row.task else None):
            out.setdefault(row.note_id, []).append(row.text)
    return out


def _people_of_notes(uow: UnitOfWork, people: dict[str, Person]) -> dict[str, list[str]]:
    """The people a note links to outside its checklist lines: they are about every line of it. A
    name written in one line is that line's alone."""
    in_lines = Counter(uow.notes.names_in_points())
    out: dict[str, list[str]] = {}
    for note_id, key, count in uow.notes.links_to([*people]):
        if count > in_lines[(note_id, key)]:
            out.setdefault(note_id, []).append(people[key].id)
    return out


def list_points(uow: UnitOfWork, person_id: str | None, only: set[str] | None) -> OpenPoints:
    """``OpenPointsService.list`` inside a read that is open already."""
    rows = uow.notes.open_points(only)
    refs = refs_in(uow, list(dict.fromkeys(r.task for r in rows if r.task)))
    people = {title_key(p.name): p for p in uow.people.find()}
    of_note = _people_of_notes(uow, people)
    # the page of a review or dialogue: its lines are open points, but of no person or project
    pages = uow.dialogues.pages()
    out: dict[str, NotePoints] = {}
    named: set[str] = set()
    for row in rows:
        ref = refs.get(row.task) if row.task else None
        if not _is_open(row, ref):
            continue
        who = [people[n].id for n in row.names if n in people]  # this line's own
        who = list(dict.fromkeys([*who, *of_note.get(row.note_id, [])]))
        if row.note_id in pages:
            who = []
        if person_id is not None and person_id not in who:
            continue
        note = out.get(row.note_id)
        if note is None:
            note = out[row.note_id] = NotePoints(
                row.note_id,
                row.title,
                row.rev,
                row.updated_at.isoformat(),
                None if row.note_id in pages else row.project_id,
            )
        if ref is not None and ref.deleted_at is not None:
            ref = None  # a line whose task is gone is a plain line again
        note.points.append(OpenPoint(row.position, row.digest, row.heading, row.text, ref, who))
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


class OpenPointsService:
    def __init__(self, uow: UnitOfWorkFactory, notes: NoteService, tasks: TaskService) -> None:
        self._uow = uow
        self._notes = notes
        self._tasks = tasks

    def list(self, person_id: str | None = None, only: set[str] | None = None) -> OpenPoints:
        """Every open point; with ``person_id`` only that person's: the line names them, or the
        note links to them. ``only``: these notes alone."""
        with self._uow.read() as uow:
            return list_points(uow, person_id, only)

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

    def make_task(self, note_id: str, position: int, digest: str, rev: int) -> MadeTask:
        """A task for a line, tied to it (B-120): the task and the link in one transaction. A link
        to a task that is gone (in the trash, or deleted for good) is replaced, never joined by a
        second one."""
        with self._uow() as uow:
            note, point = self._find(uow, note_id, position, digest, rev)
            # of the page of a review or dialogue only what was agreed becomes a task, by this
            # click, with its own words and nothing else of the page
            agreed = heading_key(point.heading) == heading_key(AGREED) and not point.done
            if note.dialogue_page and not agreed:
                raise ValidationError(
                    "of the page of a dialogue only an open point under “Agreed” becomes a task"
                )
            body = note.body
            links = item_links(body, point.box_at)
            refs = refs_in(uow, [m[1] for m in links])
            living = [m for m in links if (r := refs.get(m[1])) and r.deleted_at is None]
            if living and living[0] is links[0]:
                raise ConflictError("this line has its task already")
            was: Was = "new"
            if links:
                was = "kept" if living else "trash" if links[0][1] in refs else "purged"
            if living:  # a line with a dead link before a good one: only the dead ones go
                for m in reversed([m for m in links if m not in living]):
                    body = without_link(body, m)
                task = uow.tasks.get(refs[living[0][1]].task_id)
                assert task is not None
            else:
                words = point.text
                long = len(words) > _TITLE
                task = self._tasks.create_in(
                    uow,
                    words[: _TITLE - 1].rstrip() + "…" if long else words,
                    description=words
                    if long and note.dialogue_page
                    else ""
                    if note.dialogue_page
                    else (f"{words}\n\n" if long else "") + f"From the note [[{note.title}]]",
                )
                link = f"[task](#/task/{task.id})"
                if links:  # in the place of the first dead one
                    for m in reversed(links[1:]):
                        body = without_link(body, m)
                    body = body[: links[0].start()] + link + body[links[0].end() :]
                else:
                    body = _with_link(body, point.box_at, link)
            before = self._notes.rewrite_in(uow, note, body, "task made")
            uow.commit()
            return MadeTask(task.id, task.title, note.rev, before, was)

    def undo_task(self, note_id: str, task_id: str, rev: int, version: int) -> int:
        """Take "Make a task" back: the line as it was before, and no task. A note changed since
        only loses the link; a task changed since goes to the trash and is not erased."""
        with self._uow() as uow:
            note = self._notes.readable(uow, note_id)
            if note.locked:
                raise LockedError("this note has been locked since: unlock it to take that back")
            link = next((m for m in LINK.finditer(note.body) if m[1] == task_id), None)
            if link is None:
                raise ConflictError("the line is no longer tied to that task: nothing was changed")
            body = (
                self._notes.version_in(uow, note, version)
                if note.rev == rev
                else without_link(note.body, link)
            )
            self._notes.rewrite_in(uow, note, body, "task undone")
            task = uow.tasks.get(task_id)
            if task is not None and task.deleted_at is None:
                untouched = task.updated_at == task.created_at
                task.deleted_at = task.updated_at = self._tasks.now()
                uow.tasks.update(task)
                if untouched:
                    uow.tasks.purge_ids([task_id])
                    uow.links.delete_for_entity(EntityType.TASK, task_id)
                    uow.wipe()
                uow.audit.record("task", task_id, "undo made", details={"erased": untouched})
            uow.commit()
            return note.rev


def _with_link(body: str, box_at: int, link: str) -> str:
    """``body`` with the link at the end of the line that has this box."""
    end = body.find("\n", box_at)
    end = len(body) if end < 0 else end
    end -= body[:end].endswith("\r")
    head = body[:end]
    if (len(head) - len(head.rstrip("\\"))) % 2:  # a "\" line break stays at the end
        head = head[:-1]
    head = head.rstrip()  # so do the two spaces of the other kind
    return f"{head} {link}{body[len(head) :]}"
