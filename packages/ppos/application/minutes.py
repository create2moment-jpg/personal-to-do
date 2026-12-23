"""Minutes of a meeting's note (B-126).

A draft made from the note alone, and, only when asked and a local model runs, a proposed summary.
Nothing is written here and nothing is sent. A locked note has neither: its words would leave the
lock with the copy.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from zoneinfo import ZoneInfo

from ppos.application.notes import NoteService
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.meetings import Meeting
from ppos.domain.minutes import Line, OpenLine, read_lines, read_summary, render, until
from ppos.domain.notes import Note
from ppos.domain.task_links import box_done
from ppos.domain.tasks import TaskStatus
from ppos.domain.wikilinks import title_key
from ppos.shared.errors import NotFoundError, ValidationError

READ = 6000  # characters of the note given to the model


@dataclass(frozen=True)
class Draft:
    title: str  # "Minutes: <meeting>, <date>"
    markdown: str
    model: bool  # a summary can be asked for


@dataclass(frozen=True)
class SummaryLine:
    text: str
    based_on: list[str]  # the note's lines it names


@dataclass(frozen=True)
class Summary:
    lines: list[SummaryLine]
    left_out: int  # sentences that said something not in their lines
    whole: bool  # the model got the whole note


class MinutesService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        tz: Callable[[], ZoneInfo],
        notes: NoteService,
        model_on: Callable[[], bool],
        ask: Callable[[dict[str, str]], str],
    ) -> None:
        self._uow = uow
        self._tz = tz
        self._notes = notes
        self._model_on = model_on
        self._ask = ask

    def draft(self, note_id: str) -> Draft:
        with self._uow.read() as uow:
            note, meeting, people = self._read(uow, note_id)
            known = {title_key(p.name): p.name for p in uow.people.find()}
            # a first name in the meeting's note means the one who was there
            first = _first_names(list(known.values())) | _first_names(people)
            decisions: list[str] = []
            open_lines: list[OpenLine] = []
            for line in read_lines(note.body):
                if line.decision:
                    decisions.append(line.text)
                if not line.open:
                    continue
                due = ""
                tied = uow.tasks.get(line.tasks[0]) if line.tasks else None
                if tied is not None:
                    done = box_done(
                        tied.status == TaskStatus.DONE, tied.deleted_at, note.updated_at
                    )
                    if done:
                        continue
                    due = tied.due_date.isoformat() if tied.due_date else ""
                who = [known[n] for n in line.names if n in known]
                lead, colon, _ = line.text.partition(":")
                if colon and (name := first.get(title_key(lead))):
                    who.append(name)
                open_lines.append(
                    OpenLine(line.text, tuple(dict.fromkeys(who)), due or until(line.text))
                )
        start = meeting.start_at.astimezone(self._tz())
        day = f"{start:%A}, {start.day} {start:%B %Y}"
        if not meeting.all_day:
            day += f", {start:%H:%M}"
        return Draft(
            f"Minutes: {meeting.title}, {start.date().isoformat()}",
            render(f"Minutes: {meeting.title}", day, people, decisions, open_lines),
            self._model_on(),
        )

    def summary(self, note_id: str) -> Summary:
        """What the local model proposes. Only on request, never for a locked note."""
        if not self._model_on():
            raise ValidationError("the local model is off")
        with self._uow.read() as uow:
            note, meeting, people = self._read(uow, note_id)
            known = [p.name for p in uow.people.find()]
        lines: list[Line] = []
        size = 0
        every = read_lines(note.body)
        for line in every:
            size += len(line.text)
            if size > READ:
                break
            lines.append(line)
        if not lines:
            raise ValidationError("the note has no text to sum up")
        answer = self._ask(
            {
                "title": meeting.title,
                "people": ", ".join(people) or "(none)",
                "lines": "\n".join(f"[{i}] {_said(x)}" for i, x in enumerate(lines, 1)),
            }
        )
        around = f"{meeting.title}\n{', '.join(people)}"
        names = {*known, *(n.split()[0] for n in known if n.split())}
        kept, left = read_summary(answer, lines, around, names)
        return Summary(
            [SummaryLine(p.text, [lines[n - 1].text for n in p.based_on]) for p in kept],
            left,
            len(lines) == len(every),
        )

    def _read(self, uow: UnitOfWork, note_id: str) -> tuple[Note, Meeting, list[str]]:
        note = self._notes.readable(uow, note_id)
        if note.locked:
            raise ValidationError("minutes are not made from a locked note")
        meeting_id = uow.meetings.meeting_of_note(note_id)
        meeting = uow.meetings.get(meeting_id) if meeting_id else None
        if meeting is None:
            raise NotFoundError("meeting of the note", note_id)
        names = {p.id: p.name for p in uow.people.find()}
        return note, meeting, [names[p] for p in meeting.people_ids if p in names]


def _first_names(names: list[str]) -> dict[str, str]:
    """title key of a full name, or of a first name only one of them has -> the full name."""
    firsts: dict[str, set[str]] = {}
    for name in names:
        if name.split():
            firsts.setdefault(title_key(name.split()[0]), set()).add(name)
    out = {k: next(iter(v)) for k, v in firsts.items() if len(v) == 1}
    return out | {title_key(n): n for n in names}


def _said(line: Line) -> str:
    """A line as the model gets it: with what the note says about it."""
    kind = "decision: " if line.decision else "open: " if line.open else ""
    return kind + line.text
