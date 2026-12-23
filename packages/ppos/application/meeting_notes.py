"""The meeting page (B-119): a meeting has one real note.

The note is an ordinary note. ``meeting_notes`` only remembers which meeting it belongs to; it is
made on the first "Open note" and never changed by the app afterwards.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from ppos.application.notes import NoteService
from ppos.application.open_points import OpenPoints, OpenPointsService
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.meetings import Meeting
from ppos.domain.note_content import front_matter_end
from ppos.domain.notes import NoteKind
from ppos.domain.wikilinks import render_template, title_key
from ppos.shared.clock import Clock
from ppos.shared.errors import NotFoundError, ValidationError

TEMPLATE = "## Notes\n\n## Decisions\n\n## Open points\n"
FOLDER = "meetings"  # the area a meeting's note goes to, when there is one
_FIRST = datetime(1, 1, 2, tzinfo=timezone.utc)
_LAST = datetime(9999, 1, 1, tzinfo=timezone.utc)


@dataclass
class Opened:
    note_id: str
    deleted: bool  # it is in the trash: ask "restore" or "make a new one"


@dataclass
class MeetingPage:
    meeting: Meeting
    people: list[str]
    last_time: OpenPoints  # open points of the notes of earlier meetings


def _earlier(m: Meeting, all_: list[Meeting]) -> list[Meeting]:
    """Earlier meetings of the same series; for a 1:1 also the earlier 1:1s with that person."""
    one = m.people_ids if len(m.people_ids) == 1 else None
    return [
        o
        for o in all_
        if o.id != m.id
        and o.start_at < m.start_at
        and (
            (m.series_key is not None and o.series_key == m.series_key)
            or (one is not None and o.people_ids == one)
        )
    ]


class MeetingNoteService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        tz: Callable[[], ZoneInfo],
        notes: NoteService,
        points: OpenPointsService,
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._tz = tz
        self._notes = notes
        self._points = points

    def noted(self) -> dict[str, str]:
        """meeting id -> its note's id, for notes that are there (the small sign)."""
        with self._uow.read() as uow:
            return uow.meetings.live_notes()

    def open(self, meeting_id: str, deleted: str | None = None) -> Opened:
        """The meeting's note, made now when there is none. One transaction: two clicks or two
        windows get the same note. ``deleted``: what to do when the note is in the trash."""
        if deleted not in (None, "restore", "new"):
            raise ValidationError("restore the note or make a new one")
        restore: str | None = None
        with self._uow() as uow:
            m = uow.meetings.get(meeting_id)
            if m is None:
                raise NotFoundError("meeting", meeting_id)
            found = uow.meetings.note_of(meeting_id)
            if found is not None:
                note_id, state = found
                if state == "live":
                    return Opened(note_id, False)
                if state == "trash" and deleted is None:
                    return Opened(note_id, True)
                if state == "trash" and deleted == "restore":
                    restore = note_id
            if restore is None:
                note_id = self._create(uow, m)
                uow.meetings.link_note(meeting_id, note_id)
                uow.commit()
                return Opened(note_id, False)
        self._notes.restore_deleted(restore)
        return Opened(restore, False)

    def _create(self, uow: UnitOfWork, m: Meeting) -> str:
        start = m.start_at.astimezone(self._tz())
        day = start.date().isoformat()
        taken = {title_key(t) for _i, t, _k, _u in uow.notes.titles()}
        base = f"{m.title[:180].rstrip()}, {day}"
        title, n = base, 2
        while title_key(title) in taken:
            title, n = f"{base} ({n})", n + 1
        template = self._template(uow, m.series_key)
        text = render_template(
            template,
            {
                "date": day,
                "time": start.strftime("%H:%M"),
                "weekday": start.strftime("%A"),
                "title": title,
            },
        )
        said = m.note.strip("\n")
        if said.strip():  # the small box on the meeting: copied, and it stays there too
            at = front_matter_end(text)
            text = f"{text[:at]}{said}\n\n{text[at:]}"
        area = next(
            (
                a.id
                for a in uow.note_homes.areas()
                if a.parent_id is None and a.name.casefold() == FOLDER
            ),
            None,
        )
        where: dict[str, Any] = {"home": "area", "area_id": area} if area else {}
        note = self._notes.create_in(
            uow,
            title=title,
            body=text,
            kind=NoteKind.MEETING,
            tags=["one-on-one"] if len(m.people_ids) == 1 else [],
            note_date=start.date(),
            **where,
        )
        return note.id

    def _template(self, uow: UnitOfWork, series_key: str | None) -> str:
        chosen = uow.meetings.series_templates().get(series_key) if series_key else None
        if chosen:
            note = uow.notes.get(chosen)
            # a deleted or locked template is not used: nothing sealed may be copied out
            if note is not None and not note.locked and note.kind == NoteKind.TEMPLATE:
                return note.body
        return TEMPLATE

    def templates(self) -> dict[str, str]:
        """series key -> the template chosen for its meeting notes."""
        with self._uow.read() as uow:
            return uow.meetings.series_templates()

    def set_template(self, series_key: str, template_id: str | None) -> None:
        with self._uow() as uow:
            if uow.meetings.get_series(series_key) is None:
                raise NotFoundError("meeting series", series_key)
            if template_id:
                note = uow.notes.get(template_id)
                if note is None or note.kind != NoteKind.TEMPLATE or note.locked:
                    raise ValidationError("pick a template that is not locked")
            uow.meetings.set_series_template(series_key, template_id or None)
            uow.commit()

    def page(self, note_id: str) -> MeetingPage | None:
        """What is shown with a meeting's note: the meeting, and what was left open before."""
        with self._uow.read() as uow:
            meeting_id = uow.meetings.meeting_of_note(note_id)
            m = uow.meetings.get(meeting_id) if meeting_id else None
            if m is None:
                return None
            note = uow.notes.get(note_id)
            if note is None:
                return None
            names = {p.id: p.name for p in uow.people.find()}
            people = [names[p] for p in m.people_ids if p in names]
            earlier: set[str] = set()
            if not note.locked:
                linked = uow.meetings.live_notes()
                candidates = uow.meetings.find(_FIRST, m.start_at)
                earlier = {linked[o.id] for o in _earlier(m, candidates) if o.id in linked}
        last = self._points.list(only=earlier) if earlier else OpenPoints([], {}, {})
        return MeetingPage(m, people, last)

    def note_to_prepare(self, person_id: str, today: datetime) -> str | None:
        """The note of the next 1:1 with this person (today or later), if it has one."""
        tz = self._tz()
        start = datetime.combine(today.astimezone(tz).date(), datetime.min.time(), tzinfo=tz)
        with self._uow.read() as uow:
            linked = uow.meetings.live_notes()
            for m in uow.meetings.find(start, _LAST):
                if m.people_ids == [person_id] and m.id in linked:
                    note = uow.notes.get(linked[m.id])
                    if note is not None and not note.locked:
                        return note.id
        return None
