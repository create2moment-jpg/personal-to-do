"""The meeting page (B-119): a meeting has one real note.

The note is an ordinary note. ``meeting_notes`` only remembers which meeting it belongs to; it is
made on the first "Open note" and never changed by the app afterwards.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from ppos.application.notes import NoteService
from ppos.application.open_points import OpenPoints, OpenPointsService
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.meetings import Attendance, Meeting
from ppos.domain.note_content import closed_box, front_matter_end
from ppos.domain.notes import NoteKind
from ppos.domain.wikilinks import render_template, title_key
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError

TEMPLATE = "## Notes\n\n## Decisions\n\n## Open points\n"
FOLDER = "meetings"  # the area a meeting's note goes to, when there is one
_FIRST = datetime(1, 1, 2, tzinfo=timezone.utc)
_LAST = datetime(9999, 1, 1, tzinfo=timezone.utc)


@dataclass
class Opened:
    note_id: str
    deleted: bool  # it is in the trash: ask "restore" or "make a new one"
    created: bool = False


@dataclass
class OldNote:
    """A meeting whose note this one could take over."""

    meeting_id: str
    title: str
    start_at: datetime


@dataclass
class MeetingPage:
    meeting: Meeting
    people: list[str]
    last_time: OpenPoints  # open points of the notes of earlier meetings
    box_unlocked: bool  # the note is locked, the meeting's small box has text and is not


def _stands_in(block: str, body: str) -> bool:
    """The whole block is there already, as whole lines (not as a part of one)."""
    want, there = block.splitlines(), body.splitlines()
    return any(there[i : i + len(want)] == want for i in range(len(there) - len(want) + 1))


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

    def offers(self) -> dict[str, OldNote]:
        """meeting id -> the old meeting of the same calendar entry whose note it may take, as
        the import found it (see ``meeting_match.offered_pairs``)."""
        with self._uow.read() as uow:
            return {new: OldNote(old, title, at) for new, old, title, at in uow.meetings.offers()}

    def use(self, meeting_id: str, from_meeting: str) -> Opened:
        """Take over the note of the old meeting that ``offers`` named."""
        offer = self.offers().get(meeting_id)
        if offer is None or offer.meeting_id != from_meeting:
            raise ConflictError("that note cannot be taken over (any more)")
        with self._uow() as uow:
            uow.meetings.unlink_note(meeting_id)  # what is left of a note deleted for good
            uow.meetings.move_note(from_meeting, meeting_id)
            found = uow.meetings.note_of(meeting_id)
            if found is None:
                raise ConflictError("that note cannot be taken over (any more)")
            uow.commit()
            return Opened(found[0], False)

    def take_box(self, note_id: str) -> None:
        """Move the text of the meeting's small box into its locked note (the box is not locked
        with the note). In one transaction: the text goes into the note, earlier texts of the box
        go into the note's encrypted history, and their words leave the meeting's history."""
        with self._uow() as uow:
            note = self._notes.readable(uow, note_id)
            if not note.locked:
                raise ValidationError("only a locked note takes in the meeting's box")
            meeting_id = uow.meetings.meeting_of_note(note_id)
            m = uow.meetings.get(meeting_id) if meeting_id else None
            if m is None:
                raise NotFoundError("meeting of the note", note_id)
            said = closed_box(m.note)
            if not said:
                return
            self._notes.keep_box_history(uow, note, m.id, said)
            if not _stands_in(said, note.body):
                at = front_matter_end(note.body)
                body = f"{note.body[:at]}{said}\n\n{note.body[at:]}"
                self._notes.rewrite_in(uow, note, body, "meeting box moved in")
            m.note, m.updated_at = "", self._clock.now()
            uow.meetings.update(m)
            uow.audit.record("meeting", m.id, "update", details={"moved_into_note": True})
            uow.wipe()
            uow.commit()

    def next_with(self, person_id: str) -> Meeting | None:
        """The next 1:1 with this person that has not ended and is neither skipped nor cancelled."""
        now = self._clock.now()
        with self._uow.read() as uow:
            series = uow.meetings.series()
            for m in uow.meetings.find(now - timedelta(days=1), _LAST):
                if (
                    m.people_ids == [person_id]
                    and m.end_at > now
                    and not m.source_cancelled
                    and m.effective_status(series.get(m.series_key or "")) != Attendance.SKIPPED
                ):
                    return m
        return None

    def note_state(self, meeting_id: str) -> tuple[str, str] | None:
        with self._uow.read() as uow:
            return uow.meetings.note_of(meeting_id)

    def open(self, meeting_id: str, deleted: str | None = None, extra: str = "") -> Opened:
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
                note_id = self._create(uow, m, extra)
                uow.meetings.link_note(meeting_id, note_id)
                uow.commit()
                return Opened(note_id, False, True)
        self._notes.restore_deleted(restore)
        return Opened(restore, False)

    def _create(self, uow: UnitOfWork, m: Meeting, extra: str) -> str:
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
        # first the small box of the meeting (copied: it stays there too), then what was prepared
        above = [x for x in (closed_box(m.note), extra.strip("\n")) if x]
        if above:
            at = front_matter_end(text)
            text = text[:at] + "".join(f"{x}\n\n" for x in above) + text[at:]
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
                one = m.people_ids[0] if len(m.people_ids) == 1 else None
                earlier = uow.meetings.noted_before(m.id, m.start_at, m.series_key, one)
        last = self._points.list(only=earlier) if earlier else OpenPoints([], {}, {})
        return MeetingPage(m, people, last, note.locked and bool(m.note.strip()))
