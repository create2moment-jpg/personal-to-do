"""The preparation sheet (B-180, step 2): what matters before a one-to-one or a team meeting.

Read from the data, nothing made up and nothing judged: every line says where it is from, and of a
locked note or board only the title is read. "Put into the note" rebuilds the sheet and writes the
chosen lines of it, so that no text of the screen's is taken for the app's: into the meeting's own
page, made when there is none, added to, never written over, with Undo.
"""

from __future__ import annotations

import hashlib
import html
import re
import string
import threading
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta, tzinfo

from ppos.application.bases import refuse_stale
from ppos.application.meeting_notes import MeetingNoteService
from ppos.application.notes import PREPARED, UNDONE, NoteService
from ppos.application.open_points import list_points, open_texts
from ppos.application.people import _FollowUps, handed_to
from ppos.application.ports import NoteQuery, TaskQuery, UnitOfWork, UnitOfWorkFactory
from ppos.domain.meetings import Attendance, Meeting, MeetingSeries, Person, PrepareDraft
from ppos.domain.note_content import closed_box, parts
from ppos.domain.note_refresh import add_news, plain, write
from ppos.domain.notes import Note, NoteKind
from ppos.domain.tasks import Task, TaskStatus
from ppos.domain.wikilinks import heading_key, title_key
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, LockedError, NotFoundError, ValidationError

WITHOUT_A_LAST_TIME = timedelta(days=14)  # "since then" when nobody has met before
MOST = 30  # lines of one sort
OWN_MOST, OWN_LONG = 50, 500
OWN_TEXT = 20_000  # what a box keeps
TEAM = 2  # people besides the owner: three or more in the room
# the line a field puts above a second text (lib/fieldSaver.ts): the app's, not the owner's
_COPY = re.compile(r"^\s*(?:[-*+]\s+)?--- Conflict copy:.*---\s*$")
_BULLET = re.compile(r"^\s*(?:[-*+]\s+(?=\S))*(?:\[[ xX]\]\s+(?=\S))?")
_OPENS = re.compile(r"```|~~~|#{1,6}(?:\s|$)|\||\$\$|>|(?:[-*_]\s*){3,}$|[-*+]$")
_PUNCT = f"[{re.escape(string.punctuation)}]"  # what a backslash escapes in Markdown
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")


def _typed(text: str) -> list[str]:
    """The lines of a box that the owner typed. Only a newline ends one: a form feed or a Unicode
    line break is a space inside it."""
    return [x for x in text.split("\n") if x.split() and not _COPY.match(x)]


def _raw(line: str) -> str:
    """A line as the owner typed it, as it is compared: its own bullet aside, every character."""
    return " ".join(_BULLET.sub("", " ".join(line.split())).split())


def _read(line: str) -> str:
    """A line of a note, as the owner's lines are compared with it: what is escaped, undone."""
    text = _BULLET.sub("", " ".join(line.split()))
    text = html.unescape(re.sub(rf"\\({_PUNCT})", r"\1", text))
    return " ".join(text.split())


def _as_text(line: str) -> str:
    """The owner's line as a list item that stays the text typed: it opens no code, comment or
    heading, and nothing in it is read as markup that would make it another text."""
    said = re.sub(r"^(?:[-*+]\s+)+(?=\S)", "", line)
    said = re.sub(rf"\\(?={_PUNCT})", r"\\\\", said)
    said = re.sub(r"&(?=#?\w)", "&amp;", said)
    said = re.sub(r"<(?=[A-Za-z!/?])", "&lt;", said)
    return f"- \\{said}" if _OPENS.match(said) else f"- {said}"


def _shown(body: str) -> list[str]:
    """The lines of a note that a reader sees: not those of a code block or a hidden comment."""
    out: list[str] = []
    fence = ""
    for line in re.sub(r"<!--.*?(?:-->|\Z)", "", body, flags=re.DOTALL).split("\n"):
        m = _FENCE.match(line.rstrip("\r"))
        if fence:
            if m and m[1].startswith(fence) and not m[2].strip():
                fence = ""
        elif m and not (m[1][0] == "`" and "`" in m[2]):
            fence = m[1]
        else:
            out.append(line)
    return out


def _in_note(body: str) -> set[str]:
    return {_read(x) for x in _shown(body)} - {""}


def _with_own(body: str, own: list[str]) -> str:
    have = _in_note(body)
    missing = list(dict.fromkeys(_as_text(x) for x in own if _raw(x) not in have))
    if not missing:
        return body
    return add_news(body, [("To say", "\n".join(missing))], [], as_is=True)


def _passed(m: Meeting, series: dict[str, MeetingSeries], now: datetime) -> bool:
    of = series.get(m.series_key or "")
    return bool(
        m.cancelled
        or m.source_cancelled
        or m.end_at <= now
        or m.effective_status(of) == Attendance.SKIPPED
    )


def _same_series(m: Meeting, onto: Meeting | None) -> bool:
    return bool(onto and onto.series_key and m.series_key == onto.series_key)


def _same_work(m: Meeting, onto: Meeting | None) -> bool:
    """The same series, or the same project under the same title."""
    return _same_series(m, onto) or bool(
        onto
        and onto.project_id
        and m.project_id == onto.project_id
        and title_key(m.title) == title_key(onto.title)
    )


def _carries(m: Meeting, theirs: frozenset[str], onto: Meeting | None, people: set[str]) -> bool:
    """Whether what was noted on ``m``, when it had ``theirs``, may stand on a sheet for
    ``people``: what was for one person only on a sheet with that person alone; what was for a
    group never on a one-to-one, and on a group's sheet only for exactly the same people, or the
    same series with nobody new."""
    if not theirs:
        return not people and _same_work(m, onto)
    if len(theirs) < TEAM:
        return people == theirs
    return len(people) >= TEAM and (
        people == theirs or (_same_series(m, onto) and people <= theirs)
    )


def _was_there(m: Meeting, people: set[str], onto: Meeting | None) -> bool:
    """Whether everybody on a sheet for ``people`` was at ``m``, so that its words and its note's
    may stand there."""
    theirs = set(m.people_ids)
    if not theirs:
        # nobody on record may be a one-to-one whose person was deleted: only the same work
        return len(people) < TEAM and _same_work(m, onto)
    if not people:
        return False
    return people <= theirs


@dataclass
class Prepared:
    note: Note
    added: bool = False  # something was added to a note that was there
    undo: int | None = None  # the version with the text before
    there: list[str] = field(default_factory=list)  # the owner's lines, as sent, now in the note
    cleared: list[str] = field(default_factory=list)  # lines noted earlier that are in it now


@dataclass
class Line:
    key: str  # the same for the same line when the sheet is read again
    text: str
    kind: str  # where it opens: task | note | board | meeting | project | person
    id: str
    tag: str = ""  # handed naming point agreed box locked done changed next talking own
    gone: bool = False  # an earlier version of the note had it: chosen only by hand
    who: str = ""
    box: str = ""  # of a line noted earlier: where it is kept
    since: datetime | None = None
    due: date | None = None
    done_at: datetime | None = None


@dataclass
class Section:
    key: str  # last | open | since | say | waiting | project:<id> | person:<id>
    title: str
    heading: str  # in the note
    lines: list[Line] = field(default_factory=list)


@dataclass
class NoteAt:
    id: str | None
    title: str
    state: str  # none | live | locked | trash
    apart: bool = False  # the meeting's note is locked: this is a separate, open one


@dataclass
class Elsewhere:
    """Lines of the series that are not for the people on this sheet: how many, never what."""

    meeting_id: str
    day: date
    lines: int


@dataclass
class Stood:
    """Lines of this meeting typed when it had other people: not in the box, their words not
    sent until asked for."""

    key: str
    names: tuple[str, ...]
    lines: int


@dataclass
class Sheet:
    title: str
    kind: str  # one | team
    meeting: Meeting | None
    day: date | None  # of the meeting
    person_id: str | None
    people: list[Person]
    note: NoteAt  # the note "Put into the note" writes into
    last_day: date | None  # of the last time
    sections: list[Section]
    draft_key: str = ""  # "meeting:<id>" or "person:<id>": where the owner's own lines are kept
    own: str = ""
    elsewhere: list[Elsewhere] = field(default_factory=list)
    stood: list[Stood] = field(default_factory=list)


def _without(text: str, gone: set[str]) -> str:
    """A box without these lines; with nothing typed left in it, empty."""
    out = "\n".join(x for x in text.split("\n") if _raw(x) not in gone)
    return out if _typed(out) else ""


def _with_said(fresh: list[tuple[str, str]], own: list[str]) -> list[tuple[str, str]]:
    """``fresh`` with the owner's lines under "To say", those it has already left out."""
    have = _in_note("\n".join(t for _h, t in fresh))
    text = "\n".join(dict.fromkeys(_as_text(x) for x in own if _raw(x) not in have))
    if not text:
        return fresh
    at = next((i for i, (h, _t) in enumerate(fresh) if h == "To say"), None)
    if at is None:
        return [*fresh, ("To say", text)]
    return [*fresh[:at], ("To say", f"{fresh[at][1]}\n{text}"), *fresh[at + 1 :]]


def _draft_at(key: str) -> tuple[str, str, frozenset[str] | None]:
    """ "person:<id>", or "meeting:<id>:<ids>" naming whom the meeting had on the page that types
    (without that part: whom it has now)."""
    sort, _, rest = key.partition(":")
    ident, more, people = rest.partition(":")
    if sort not in ("meeting", "person") or not ident or (more and sort != "meeting"):
        raise ValidationError("a meeting or a person")
    if sort == "person":
        return "person_id", ident, frozenset()
    return "meeting_id", ident, frozenset(x for x in people.split("+") if x) if more else None


def _fits(then: frozenset[str], now: frozenset[str]) -> bool:
    """Whether lines typed when a meeting had ``then`` may be in its box now that it has ``now``:
    nobody is new, and what was typed for a group is not left to one."""
    return now == then or (len(now) >= TEAM and now < then)


def _line(section: str, kind: str, ident: str, text: str, **more: object) -> Line:
    text = " ".join(text.split())
    mark = hashlib.sha256(f"{more.get('box', '')}{text}".encode()).hexdigest()[:10]
    return Line(f"{section.split(':')[0]}:{kind}:{ident}:{mark}", text, kind, ident, **more)  # type: ignore[arg-type]


def _decisions(body: str) -> list[str]:
    """The lines under a heading "Decisions" of a meeting's note."""
    heads = parts(body)
    out: list[str] = []
    for i, p in enumerate(heads):
        if heading_key(p.text) not in (heading_key("Decisions"), heading_key("Entscheidungen")):
            continue
        end = next((q.start for q in heads[i + 1 :] if q.level <= p.level), len(body))
        for raw in body[p.start : end].split("\n")[1:]:
            said = raw.strip()
            if said.startswith(("- [ ]", "* [ ]", "#", "```", "~~~", "<!--")):
                continue  # an open box is an open point, listed as that
            said = said.removeprefix("- [x]").removeprefix("- [X]").lstrip("-*+ ").strip()
            if said:
                out.append(said)
    return out


class PreparationService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        tz: Callable[[], tzinfo],
        notes: NoteService,
        pages: MeetingNoteService,
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._tz = tz
        self._notes = notes
        self._pages = pages
        self._writing = threading.Lock()  # two windows: one note, each line once
        self._removed: set[tuple[str, str]] = set()  # of locked meetings: Remove has an Undo

    def _day(self, at: datetime) -> date:
        return at.astimezone(self._tz()).date()

    # --- reading ------------------------------------------------------------
    def sheet(self, meeting_id: str | None = None, person_id: str | None = None) -> Sheet:
        if bool(meeting_id) == bool(person_id):
            raise ValidationError("a meeting or a person, one of the two")
        coming = self._pages.next_with(person_id) if person_id else None
        with self._uow.read() as uow:
            everyone = {p.id: p for p in uow.people.find()}
            if person_id and person_id not in everyone:
                raise NotFoundError("person", person_id)
            meeting = coming
            if meeting_id:
                meeting = uow.meetings.get(meeting_id)
                if meeting is None:
                    raise NotFoundError("meeting", meeting_id)
            ids = meeting.people_ids if meeting else [person_id or ""]
            people = sorted(
                (everyone[i] for i in ids if i in everyone), key=lambda p: p.name.lower()
            )
            project_id = meeting.project_id if meeting else None
            # one listed person is a one-to-one, whatever it belongs to
            team = len(people) >= TEAM or (not people and project_id is not None)
            note = self._target(
                uow, meeting, people[0] if person_id or len(people) == 1 else None, person_id
            )
            last = self._last_time(uow, meeting, people, person_id)
            sections = self._gather(uow, meeting, people, project_id, team, last, note)
            # lines for a locked meeting's sheet go into an open note: kept with the person
            here = frozenset(p.id for p in people)
            key = (
                PrepareDraft("meeting_id", meeting.id, people=here).key
                if meeting and not note.apart
                else f"person:{person_id}"
            )
            noted, elsewhere = self._noted_earlier(uow, key, meeting, people, person_id)
            if noted:
                sections.append(Section("waiting", "Noted earlier", "To say", noted))
            mine = self._box(uow, key)
            own = mine.text if mine else ""
            stood = []
            if meeting and not note.apart:
                stood = [
                    Stood(d.key, d.names, len(_typed(d.text)))
                    for d in uow.meetings.prepare_drafts("meeting_id", meeting.id)
                    if (not mine or d.key != mine.key) and _typed(d.text)
                ]
        self._mark_gone(note, sections)
        title = meeting.title if meeting else f"1:1 with {people[0].name}"
        return Sheet(
            title=title,
            kind="team" if team else "one",
            meeting=meeting,
            day=self._day(meeting.start_at) if meeting else None,
            person_id=person_id,
            people=people,
            note=note,
            last_day=self._day(last.start_at) if last else None,
            sections=sections,
            draft_key=key,
            own=own,
            elsewhere=elsewhere,
            stood=stood,
        )

    def _mark_gone(self, target: NoteAt, sections: list[Section]) -> None:
        """A line that the note had once and has no more was taken out, reworded or tidied away:
        it does not come back unless it is chosen. (Lines of the owner's own are not such.)"""
        if not target.id or target.state not in ("live", "trash"):
            return
        try:
            now = self._notes.get(target.id).body
            versions = sorted(self._notes.versions(target.id), key=lambda v: v.version)
        except (NotFoundError, LockedError):
            return
        have = {plain(x) for x in _shown(now)}
        # a text that Undo took back is left out of what the note "had"
        kept = [
            v.body
            for v, after in zip(versions, [*versions[1:], None], strict=True)
            if after is None or after.reason != UNDONE
        ]
        had = {plain(x) for body in kept for x in body.split("\n")} - have
        for s in sections:
            if s.key != "waiting":
                for line in s.lines:
                    line.gone = plain(self._written(s, line)) in had

    # --- the owner's own lines ----------------------------------------------
    def _meeting_people(self, uow: UnitOfWork, ident: str) -> frozenset[str]:
        meeting = uow.meetings.get(ident)
        return frozenset(meeting.people_ids) if meeting else frozenset()

    def _at(self, uow: UnitOfWork, key: str) -> tuple[str, str, frozenset[str]]:
        column, ident, people = _draft_at(key)
        return column, ident, self._meeting_people(uow, ident) if people is None else people

    def _box(self, uow: UnitOfWork, key: str) -> PrepareDraft | None:
        """What is in a box: its own lines, or, for the company the meeting has now and with
        nothing typed for it yet, those typed when nobody of it was missing (they move here with
        the next writing)."""
        column, ident, people = self._at(uow, key)
        rows = uow.meetings.prepare_drafts(column, ident)
        exact = next((d for d in rows if d.people == people), None)
        if exact:
            return exact
        if column == "meeting_id" and people == self._meeting_people(uow, ident):
            return next((d for d in reversed(rows) if _fits(d.people, people)), None)
        return None

    def _store(self, uow: UnitOfWork, key: str, text: str) -> None:
        column, ident, people = self._at(uow, key)
        was = self._box(uow, key)
        if was and was.people == people:
            names = was.names
        else:
            found = [uow.people.get(i) for i in sorted(people) if column == "meeting_id"]
            names = tuple(sorted((p.name if p else "someone since deleted") for p in found))
        now = self._clock.now()
        if was and was.people != people:  # moved to the company it is now with
            uow.meetings.set_prepare_draft(replace(was, text=""), now)
        uow.meetings.set_prepare_draft(PrepareDraft(column, ident, text, people, names), now)

    def _stored(self, uow: UnitOfWork, key: str) -> str:
        found = self._box(uow, key)
        return found.text if found else ""

    def own_lines(self, key: str) -> str:
        with self._uow.read() as uow:
            return self._stored(uow, key)

    def change_lines(self, key: str, remove: str = "", add: str = "") -> None:
        """One line deleted by the owner (or brought back), from what is stored at this moment."""
        with self._uow() as uow:
            text = before = self._stored(uow, key)
            if remove:
                text = _without(text, {_raw(remove)})
            if add and _raw(add) not in {_raw(x) for x in _typed(text)}:
                text = f"{text}\n{add}".strip("\n")
            self._refuse_locked(uow, key, before, text)
            self._store(uow, key, text)
            uow.commit()

    def use_lines(self, source: str, key: str) -> None:
        """ "Use here": lines that stood apart go into the box of this sheet."""
        with self._writing, self._uow() as uow:
            old, box = self._box(uow, source), self._stored(uow, key)
            mine = self._box(uow, key)
            if old is None or (mine is not None and old.key == mine.key):
                return
            have = {_raw(x) for x in _typed(box)}
            more = [x for x in _typed(old.text) if _raw(x) not in have]
            text = "\n".join([x for x in [box, *more] if x])
            self._refuse_locked(uow, key, box, text)
            uow.meetings.set_prepare_draft(replace(old, text=""), self._clock.now())
            self._store(uow, key, text)
            uow.commit()

    def keep_lines(self, key: str, text: str, base: str | None = None) -> None:
        """``base``: the text these lines were typed over (another window changed it: refused)."""
        column, ident, _people = _draft_at(key)
        if len(text) > OWN_TEXT:
            raise ValidationError("that is more than fits on the sheet")
        with self._uow() as uow:
            found = uow.meetings.get(ident) if column == "meeting_id" else uow.people.get(ident)
            if found is None:
                raise NotFoundError(column.removesuffix("_id"), ident)
            stored = self._stored(uow, key)
            self._refuse_locked(uow, key, stored, text)
            refuse_stale(
                uow,
                f"prepare:{key}",
                None if base is None else {"text": base},
                {"text": text},
                {"text": stored},
            )
            self._store(uow, key, text)
            uow.commit()

    def _refuse_locked(self, uow: UnitOfWork, key: str, before: str, after: str) -> None:
        """A meeting whose note is locked takes no new line: it would be stored in the open. Lines
        can be removed, and one removed can be brought back."""
        column, ident, _people = _draft_at(key)
        found = uow.meetings.note_of(ident) if column == "meeting_id" else None
        if not found:
            return
        if found[1] == "trash":  # a locked note stays locked there
            locked = any(x[3] for x in uow.notes.trashed(ids=[found[0]]))
        else:
            page = uow.notes.get(found[0])
            locked = bool(page and page.locked)
        if not locked:
            return
        had = {_raw(x) for x in _typed(before)}
        has = {_raw(x) for x in _typed(after)}
        if any((key, x) not in self._removed for x in has - had):
            raise LockedError("This note is locked now")
        self._removed |= {(key, x) for x in had - has}

    def _target(
        self, uow: UnitOfWork, meeting: Meeting | None, person: Person | None, person_id: str | None
    ) -> NoteAt:
        apart = False
        if meeting:
            found = uow.meetings.note_of(meeting.id)
            if found and found[1] == "trash" and not person_id:
                return NoteAt(found[0], "", "trash")
            if found is None or found[1] == "gone":
                return NoteAt(None, "", "none")
            if found[1] == "live":
                page = uow.notes.get(found[0])
                if page and not page.locked:
                    return NoteAt(page.id, page.title, "live")
                if page and not person_id:
                    return NoteAt(page.id, page.title, "locked")
                apart = bool(page)
        if person is None:
            return NoteAt(None, "", "none")
        # from the person, without a page of the meeting to write into: a note of their own
        title = self._own_title(person)
        own = next(
            (
                n
                for n in uow.notes.find(NoteQuery(kind=NoteKind.MEETING, limit=300))
                if n.title == title and not n.locked
            ),
            None,
        )
        if own:
            return NoteAt(own.id, title, "live", apart)
        return NoteAt(None, title, "none", apart)

    def _noted_earlier(
        self,
        uow: UnitOfWork,
        key: str,
        meeting: Meeting | None,
        people: list[Person],
        person_id: str | None,
    ) -> tuple[list[Line], list[Elsewhere]]:
        """Own lines kept elsewhere that belong on this sheet: a person's, on their one-to-one; a
        meeting's that has passed, on a later one that ``_carries`` them. Those of the same series
        that may not stand here are only counted, so that they are not lost from sight."""
        now = self._clock.now()
        series = uow.meetings.series()
        ids = {p.id for p in people}
        ours = {person_id} if person_id else ids if len(ids) == 1 else set()
        out: list[Line] = []
        elsewhere: list[Elsewhere] = []
        if meeting and not person_id and _passed(meeting, series, now):
            return out, elsewhere  # a sheet that is over is not where one looks next
        counted: dict[str, Elsewhere] = {}
        for d in uow.meetings.prepare_drafts():
            since = None
            if d.column == "person_id":
                kind = "person"
                if d.ident not in ours:
                    continue
            else:
                kind = "meeting"
                m = uow.meetings.get(d.ident)
                if m is None or not _passed(m, series, now):
                    continue
                if meeting and (m.id == meeting.id or m.start_at >= meeting.start_at):
                    continue
                # whom it had when they were typed, not whom it has today
                if not _carries(m, d.people, meeting, ids):
                    if _same_series(m, meeting) and _typed(d.text):
                        e = counted.setdefault(m.id, Elsewhere(m.id, self._day(m.start_at), 0))
                        e.lines += len(_typed(d.text))
                    continue
                since = m.start_at
            if d.key == key:
                continue
            for said in _typed(d.text):
                out.append(_line("waiting", kind, d.ident, said, tag="own", since=since, box=d.key))
        elsewhere = list(counted.values())
        return (
            sorted(out, key=lambda x: x.since or now),
            sorted(elsewhere, key=lambda x: x.day),
        )

    def _own_title(self, person: Person) -> str:
        return f"1:1 {person.name} {self._clock.today().isoformat()}"

    def _last_time(
        self, uow: UnitOfWork, meeting: Meeting | None, people: list[Person], person_id: str | None
    ) -> Meeting | None:
        """The last meeting of this series, or with these people; one that was not skipped."""
        now = self._clock.now()
        before = min(meeting.start_at, now) if meeting else now
        series = uow.meetings.series()

        ids = {p.id for p in people}

        def held(found: Iterable[Meeting]) -> list[Meeting]:
            return [
                m
                for m in found
                if (meeting is None or m.id != meeting.id)
                and _was_there(m, ids, meeting)
                and m.effective_status(series.get(m.series_key or "")) != Attendance.SKIPPED
            ]

        if meeting and meeting.series_key:
            found = held(uow.meetings.earlier(before, series_key=meeting.series_key))
            if found:
                return found[0]
        if ids:
            with_them = held(uow.meetings.earlier(before, person_id=people[0].id, limit=300))
            if len(ids) == 1:
                alone = [m for m in with_them if set(m.people_ids) == ids]
                return next(iter(alone or with_them), None)
            if same := [m for m in with_them if ids <= set(m.people_ids)]:
                return same[0]
        if meeting and meeting.project_id:
            found = held(uow.meetings.earlier(before, project_id=meeting.project_id))
            return next(iter(found), None)
        return None

    def _last_lines(
        self, uow: UnitOfWork, last: Meeting, team: bool
    ) -> tuple[list[Line], str | None]:
        out = [_line("last", "meeting", last.id, last.title, tag="meeting")]  # its day heads them
        found = uow.meetings.note_of(last.id)
        note = uow.notes.get(found[0]) if found and found[1] == "live" else None
        if note and note.locked:
            out.append(_line("last", "note", note.id, note.title, tag="locked"))
            return out, note.id  # the small box is not locked with it, but it belongs to it
        # the small box is the owner's own jotting: not for a shared screen
        for said in [] if team else closed_box(last.note).split("\n"):
            if said.strip("-*+ \t`~") and not _COPY.match(said):
                out.append(
                    _line("last", "meeting", last.id, said.strip().lstrip("-*+ "), tag="box")
                )
        if note:
            out += [_line("last", "note", note.id, t, tag="agreed") for t in _decisions(note.body)]
            out += [
                _line("last", "note", note.id, t, tag="point")
                for t in open_texts(uow, {note.id}).get(note.id, [])
            ]
        return out[: MOST * 2], note.id if note else None

    def _gather(
        self,
        uow: UnitOfWork,
        meeting: Meeting | None,
        people: list[Person],
        project_id: str | None,
        team: bool,
        last: Meeting | None,
        target: NoteAt,
    ) -> list[Section]:
        now = self._clock.now()
        today = self._clock.today()
        names = {p.id: p.name for p in people}
        since = last.start_at if last else now - WITHOUT_A_LAST_TIME
        day = self._day(since).isoformat()
        last_lines, last_note = self._last_lines(uow, last, team) if last else ([], None)
        head = f"Last time ({self._day(last.start_at).isoformat()})" if last else "Last time"
        first = Section("last", "Last time", head, last_lines)

        # (project id, person id, line): placed into the sheet's parts afterwards
        opened: list[tuple[str | None, str, Line]] = []
        done: list[tuple[str | None, str, Line]] = []
        seen: set[str] = set()

        def task_line(section: str, t: Task, tag: str, who: str) -> Line:
            since = t.with_since if tag == "handed" else None
            return _line(
                section, "task", t.id, t.title,
                tag=tag, who=who, since=since, done_at=t.completed_at,
                due=None if team else t.due_date,  # "late" is for the one-to-one only
            )  # fmt: skip

        def not_for_them(note_id: str) -> bool:
            """A note of a meeting not everybody here was at, or prepared for somebody else."""
            found = uow.meetings.meeting_of_note(note_id)
            if found and (m := uow.meetings.get(found)):
                return not _was_there(m, set(names), meeting)
            page = uow.notes.get(note_id)
            if page is None or "one-on-one" not in page.tags:
                return False
            return team or not any(page.title.startswith(f"1:1 {n} ") for n in names.values())

        def of_the_group(note_id: str) -> bool:
            """The note of a meeting everybody here was at."""
            found = uow.meetings.meeting_of_note(note_id)
            m = uow.meetings.get(found) if found else None
            return bool(m and m.people_ids and _was_there(m, set(names), meeting))

        names_of = [p.name for p in people]
        open_tasks = _FollowUps(uow.tasks.open_texts(names_of) if people else [])
        for p in people:
            for t in handed_to(uow, p.id, today)[:MOST]:
                seen.add(t.id)
                opened.append((t.project_id, p.id, task_line("open", t, "handed", p.name)))
        # a task that only names somebody may be about them: not on a shared screen
        for p in [] if team else people:
            for found in open_tasks.naming(p.name)[:MOST]:
                task = uow.tasks.get(found.id) if found.id not in seen else None
                if task:
                    seen.add(task.id)
                    opened.append(
                        (task.project_id, p.id, task_line("open", task, "naming", p.name))
                    )
        keys = {title_key(p.name) for p in people}
        notes = {n for n, _k, _c in uow.notes.links_to([*keys])}
        notes |= {n for n, key in uow.notes.names_in_points() if key in keys}
        # the page of a review or dialogue is for that conversation: nothing of it on a sheet
        notes -= {last_note, target.id, *uow.dialogues.pages()}
        notes = {n for n in notes if n and (of_the_group(n) if team else not not_for_them(n))}
        if notes:
            points = list_points(uow, None, {n for n in notes if n})
            for note in points.notes:
                for point in note.points:
                    who = next((i for i in point.people if i in names), None)
                    if who is None or (point.task and point.task.task_id in seen):
                        continue
                    line = _line(
                        "open", "note", note.note_id, point.text, tag="point", who=names[who]
                    )
                    opened.append((note.project_id, who, line))

        def finished(who: str | None = None, project: str | None = None) -> list[Task]:
            return uow.tasks.find(
                TaskQuery(
                    statuses=(TaskStatus.DONE,),
                    completed_from=since,
                    order="completed",
                    limit=MOST,
                    with_person_id=who,
                    project_id=project,
                )
            )

        for p in people:
            for t in finished(who=p.id):
                seen.add(t.id)
                done.append((t.project_id, p.id, task_line("since", t, "done", p.name)))
        if project_id:
            done += [
                (project_id, "", task_line("since", t, "done", ""))
                for t in finished(project=project_id)
                if t.id not in seen
            ]

        projects = {p.id: p for p in uow.projects.find(include_archived=True)}
        meant = [project_id] if project_id else []
        if team:
            found_in = {i for i, _w, _l in [*opened, *done] if i and i in projects}
            meant += sorted(found_in - set(meant), key=lambda i: projects[i].name.lower())

        changed: dict[str, list[Line]] = {}
        own = {last_note, target.id}
        for ident in [project_id] if project_id else []:
            for kind, items in (
                ("note", uow.project_pages.notes(ident, MOST)),
                ("board", uow.project_pages.boards(ident, MOST)),
            ):
                changed.setdefault(ident, []).extend(
                    _line("since", kind, i.id, i.title, tag="locked" if i.locked else "changed")
                    for i in items
                    if i.updated_at > since
                    and i.id not in own
                    and not (kind == "note" and not_for_them(i.id))
                )

        def blocked(ident: str) -> list[Line]:
            tasks, _total = uow.project_pages.stuck(MOST).get(ident, ([], 0))
            return [
                _line("project", "task", t.id, t.title, tag="blocked")
                for t in tasks
                if t.id not in seen
            ]

        def next_step(ident: str) -> list[Line]:
            project = projects.get(ident)
            if not project or not project.next_step.strip():
                return []
            return [_line("say", "project", ident, project.next_step, tag="next")]

        def talking(p: Person) -> list[Line]:
            _, points = uow.people.profile(p.id)
            return [
                _line("say", "person", p.id, text, tag="talking")
                for text in (raw.strip().lstrip("-*+ ").strip() for raw in _typed(points))
                if text and text not in ("[ ]", "[x]")
            ][:MOST]

        since_head = "Since then" if last else "In the last two weeks"
        if not team:
            opened_lines = [x for _p, _w, x in opened]
            # with a project, its part holds what is the project's and not between the two
            of_project: list[Section] = []
            done_lines = [x for _p, w, x in done if w]
            if project_id and project_id in projects:
                name = projects[project_id].name
                lines = next_step(project_id) + blocked(project_id)
                shown = {x.id for x in lines}
                lines += [x for _p, w, x in done if not w and x.id not in shown]
                lines += changed.get(project_id, [])
                of_project = [Section(f"project:{project_id}", name, name, lines)]
            return [
                first,
                Section("open", "Open between us", "Open between us", opened_lines),
                *of_project,
                Section("since", since_head, f"{since_head} ({day})", done_lines),
                Section("say", "To say", "To say", [x for p in people for x in talking(p)]),
            ]  # fmt: skip
        out = [first]
        for ident in meant:
            if ident not in projects:
                continue
            name = projects[ident].name
            # another project is here only for the tasks that are with these people
            lines = next_step(ident) if ident == project_id else []
            lines += [x for i, _w, x in opened if i == ident]
            lines += [x for i, _w, x in done if i == ident] + changed.get(ident, [])
            out.append(Section(f"project:{ident}", name, name, lines))
        for p in people:  # no talking points: they are between the owner and one person
            lines = [
                x for i, w, x in [*opened, *done] if w == p.id and (not i or i not in projects)
            ]
            out.append(Section(f"person:{p.id}", p.name, p.name, lines))
        return out

    # --- writing --------------------------------------------------------------
    def put(
        self,
        meeting_id: str | None,
        person_id: str | None,
        keys: list[str],
        own: list[str],
        deleted: str | None = None,
        again: list[str] | None = None,
    ) -> Prepared:
        """Write the chosen lines (``keys``, of the sheet as it is now) and the owner's ``own``
        lines into the note. What the note holds already is not written again; what was taken out
        of it comes back only when its key is in ``again`` as well. The answer names the own lines
        that are in the note now: only those may leave the box."""
        if len(own) > OWN_MOST or any(len(x) > OWN_LONG for x in own):
            raise ValidationError("that is more than fits on the sheet")
        with self._writing:
            sheet = self.sheet(meeting_id, person_id)
            chosen = set(keys)
            back = set(again or ())
            fresh: list[tuple[str, str]] = []
            noted: list[Line] = []
            for s in sheet.sections:
                picked = [x for x in s.lines if x.key in chosen and (not x.gone or x.key in back)]
                if s.key == "waiting":
                    noted = picked
                elif picked:
                    lines = [self._written(s, x) for x in picked]
                    fresh.append((s.heading, "\n".join(dict.fromkeys(lines))))
            typed = [y for x in own for y in _typed(x)]
            said = list(
                dict.fromkeys([x.text for x in noted] + [" ".join(x.split()) for x in typed])
            )
            if not fresh and not said:
                raise ValidationError("nothing is chosen")
            out = self._write(sheet, fresh, said, deleted)
            have = _in_note(out.note.body)
            out.there = [x for x in own if _typed(x) and _raw(x) in have]
            if out.there:  # the app's own line above a second text goes with what was under it
                out.there += [x for x in own if _COPY.match(x)]
            out.cleared = self._clear([x for x in noted if _raw(x.text) in have])
            return out

    def _clear(self, noted: list[Line]) -> list[str]:
        """Lines noted earlier that are in the note: gone from where they were kept."""
        if noted:
            with self._uow() as uow:
                for key in {x.box for x in noted}:
                    gone = {_raw(x.text) for x in noted if x.box == key}
                    self._store(uow, key, _without(self._stored(uow, key), gone))
                uow.commit()
        return [x.text for x in noted]

    @staticmethod
    def _written(section: Section, line: Line) -> str:
        who = line.who if section.key.startswith("project:") and line.who else ""
        return f"- {line.text} ({who})" if who else f"- {line.text}"

    def _write(
        self, sheet: Sheet, fresh: list[tuple[str, str]], own: list[str], deleted: str | None
    ) -> Prepared:
        meeting = sheet.meeting
        new = _with_said(fresh, own)  # for a note that is not there yet
        if meeting:
            state = self._pages.note_state(meeting.id)
            if state and state[1] == "trash" and not sheet.person_id:
                if deleted is None:
                    raise ConflictError(
                        "the meeting's note is in the trash: restore it, or make a new one"
                    )
                made = self._pages.open(meeting.id, deleted, extra=write(new))
                if made.created:
                    return Prepared(self._notes.get(made.note_id))
                state = (made.note_id, "live")
            if state is None or state[1] == "gone":
                made = self._pages.open(meeting.id, extra=write(new))
                if made.created:
                    return Prepared(self._notes.get(made.note_id))
                state = (made.note_id, "live")
            if state[1] == "live":
                page = self._notes.get(state[0])
                if not page.locked:
                    return self._add(page, fresh, own)
                if not sheet.person_id:
                    raise LockedError(
                        f"the meeting's note “{page.title}” is locked: nothing was written"
                    )
        if not sheet.person_id:
            raise ConflictError("the meeting's note could not be written")
        person = next(p for p in sheet.people if p.id == sheet.person_id)
        intro = f"Prep for a 1:1 with [[{person.name}]] on {self._clock.today().isoformat()}."
        target = sheet.note
        if target.id and target.state == "live" and target.title == self._own_title(person):
            return self._add(self._notes.get(target.id), fresh, own)
        return Prepared(
            self._notes.create(
                title=self._own_title(person),
                body=write([("", intro), *new]),
                kind=NoteKind.MEETING,
                tags=["one-on-one"],
                reason=PREPARED,
            )
        )

    def _add(self, note: Note, fresh: list[tuple[str, str]], own: list[str]) -> Prepared:
        before = self._notes.get(note.id)
        after = self._notes.bring_up_to_date(
            before, fresh, whole=False, then=lambda body: _with_own(body, own)
        )
        if after.rev == before.rev:
            return Prepared(after)
        held = next(
            (v.version for v in reversed(self._notes.versions(note.id)) if v.body == before.body),
            None,
        )
        return Prepared(after, added=True, undo=held)

    def undo(self, note_id: str, rev: int, version: int) -> int:
        """Take back what "Put into the note" added, while nothing was written in the note since."""
        with self._uow() as uow:
            note = self._notes.readable(uow, note_id)
            if note.rev != rev:
                raise ConflictError(
                    "the note was changed since: nothing was taken back (see its History)"
                )
            self._notes.rewrite_in(uow, note, self._notes.version_in(uow, note, version), UNDONE)
            uow.commit()
            return note.rev
