"""All marked lines of the notes in one list (B-155).

The list reads ``note_points``. "Done" is an ordinary save of the note, on top of the revision the
list was read at: when the note has changed since, nothing is written.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field

from ppos.application.notes import NoteService
from ppos.application.ports import UnitOfWorkFactory
from ppos.domain.note_marks import CAN_BE_DONE, marked, split, with_done
from ppos.domain.wikilinks import title_key
from ppos.shared.errors import ConflictError, LockedError, ValidationError

CHANGED = "this note has changed since the list was read: nothing was written"
_LEAD = re.compile(r"(?:\{[a-z ]+\})+")


@dataclass
class Mark:
    kind: str
    done: bool


@dataclass
class MarkedLine:
    position: int
    digest: str
    heading: str
    text: str
    marks: list[Mark]
    people: list[str]  # ids: named in the line or note, or in the note's meeting


@dataclass
class MarkedNote:
    note_id: str
    title: str
    rev: int
    date: str  # of its meeting, else the note's own day, else the day of the last change
    meeting_id: str | None
    meeting: str | None  # the meeting's title
    lines: list[MarkedLine] = field(default_factory=list)


@dataclass
class Marks:
    notes: list[MarkedNote]  # newest first
    people: dict[str, str]  # id -> name, of those in the list


class NoteMarksService:
    def __init__(self, uow: UnitOfWorkFactory, notes: NoteService) -> None:
        self._uow = uow
        self._notes = notes

    def list(self) -> Marks:
        with self._uow.read() as uow:
            rows = uow.notes.marked_lines()
            if not rows:
                return Marks([], {})
            people = {title_key(p.name): p for p in uow.people.find()}
            names = {p.id: p.name for p in people.values()}
            in_lines = Counter(uow.notes.names_in_points(marks=True))
            of_note: dict[str, list[str]] = {}
            for note_id, key, count in uow.notes.links_to([*people]):
                if count > in_lines[(note_id, key)]:  # a link outside the lines: the whole note
                    of_note.setdefault(note_id, []).append(people[key].id)
            meetings = {note: meeting for meeting, note in uow.meetings.live_notes().items()}
            pages = uow.dialogues.pages()  # marked like any line, but of no person
            out: dict[str, MarkedNote] = {}
            attended: dict[str, list[str]] = {}
            named: set[str] = set()
            for row in rows:
                note = out.get(row.note_id)
                if note is None:
                    meeting_id = meetings.get(row.note_id)
                    m = uow.meetings.get(meeting_id) if meeting_id else None
                    day = m.start_at.date().isoformat() if m else row.note_date
                    attended[row.note_id] = m.people_ids if m else []
                    note = out[row.note_id] = MarkedNote(
                        row.note_id,
                        row.title,
                        row.rev,
                        day or row.updated_at.date().isoformat(),
                        m.id if m else None,
                        m.title if m else None,
                    )
                lead = _LEAD.match(row.text)
                words = lead.group() if lead else ""
                marks = [Mark(k, d) for k, d in split(tuple(re.findall(r"\{([a-z ]+)\}", words)))]
                who = [people[n].id for n in row.names if n in people]
                who += of_note.get(row.note_id, []) + attended[row.note_id]
                who = [p for p in dict.fromkeys(who) if p in names and row.note_id not in pages]
                named.update(who)
                note.lines.append(
                    MarkedLine(
                        row.position, row.digest, row.heading, row.text[len(words) :], marks, who
                    )
                )
            return Marks(list(out.values()), {p: names[p] for p in named})

    def done(
        self, note_id: str, position: int, digest: str, rev: int, kind: str, done: bool
    ) -> int:
        """Say one question or follow up done, or open again. Returns the note's new revision."""
        if kind not in CAN_BE_DONE:
            raise ValidationError("only a question or a follow up can be done")
        with self._uow.read() as uow:
            note = self._notes.readable(uow, note_id)
        if note.locked:
            raise LockedError("marks of a locked note are not changed from the list")
        line = next((x for x in marked(note.body) if x.position == position), None)
        if note.rev != rev or line is None or line.digest != digest:
            raise ConflictError(CHANGED)
        if (kind, done) in split(line.marks):
            return note.rev
        body = with_done(note.body, line, kind, done)
        if body == note.body:
            raise ConflictError(CHANGED)
        # the save checks ``rev`` again inside its own transaction
        return self._notes.update(note_id, {"body": body}, base_rev=rev).rev
