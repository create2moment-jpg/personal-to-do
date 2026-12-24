"""People (B-027): everything you share with one person, and 1:1 prep."""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone, tzinfo
from typing import Any

from ppos.application.bases import refuse_stale
from ppos.application.meeting_notes import MeetingNoteService
from ppos.application.notes import PREPARED, NoteService
from ppos.application.ports import (
    NoteQuery,
    NoteText,
    TaskQuery,
    TaskText,
    UnitOfWork,
    UnitOfWorkFactory,
)
from ppos.domain.meetings import Attendance, Meeting, MeetingSeries, Person
from ppos.domain.note_refresh import Fresh, write
from ppos.domain.notes import Note, NoteKind
from ppos.domain.tasks import Task, TaskStatus
from ppos.domain.text_format import words_only
from ppos.domain.wikilinks import parse_links, snippet, title_key
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError

HISTORY_DAYS = 365
UPCOMING_DAYS = 30
HANDED_DONE_DAYS = 28  # "With Sam" also shows what was finished in these last weeks
HANDED_MAX = 200
OPEN_STATUSES = tuple(s for s in TaskStatus if s != TaskStatus.DONE)


@dataclass
class PersonSummary:
    person: Person
    role: str
    meetings_90d: int = 0
    minutes_90d: int = 0
    last_met: datetime | None = None
    next_meeting: datetime | None = None
    follow_ups: int = 0


@dataclass
class PersonDetail:
    summary: PersonSummary
    talking_points: str
    minutes_30d: int
    avg_rating: float | None
    meetings: list[dict[str, Any]] = field(default_factory=list)  # newest first, incl. upcoming
    follow_ups: list[dict[str, Any]] = field(default_factory=list)
    notes: list[dict[str, Any]] = field(default_factory=list)
    handed: list[Task] = field(default_factory=list)  # with them now: late ones first
    handed_done: list[Task] = field(default_factory=list)


def handed_to(uow: UnitOfWork, person_id: str, today: date) -> list[Task]:
    """The open tasks that are with this person: the late ones first, then those they have had
    longest."""
    found = uow.tasks.find(
        TaskQuery(with_person_id=person_id, statuses=OPEN_STATUSES, limit=HANDED_MAX)
    )
    far = datetime.max.replace(tzinfo=timezone.utc)
    return sorted(
        found,
        key=lambda t: (
            not (t.due_date and t.due_date < today),
            t.due_date or date.max,
            t.with_since or far,
        ),
    )


def _name_pattern(name: str) -> re.Pattern[str]:
    words = [re.escape(w) for w in name.split()]
    return re.compile(r"(?<!\w)" + r"\s+".join(words) + r"(?!\w)", re.I)


_DOTS = {0x130: "i", 0x131: "i"}  # the Turkish i's match a plain one when case is ignored


def _words(text: str) -> set[str]:
    return set(re.findall(r"\w+", text.translate(_DOTS).casefold()))


class _FollowUps:
    """The open tasks that name a person."""

    def __init__(self, tasks: list[TaskText]) -> None:
        self._tasks = tasks
        self._texts = [f"{t.title} {t.description}" for t in tasks]
        self._by_word: dict[str, set[int]] | None = None

    def index(self) -> None:
        """Split the texts into words once, so that asking for every person does not search every
        task again for each of them."""
        self._by_word = {}
        for i, text in enumerate(self._texts):
            for word in _words(text):
                self._by_word.setdefault(word, set()).add(i)

    def naming(self, name: str) -> list[TaskText]:
        if not name.split():
            return []
        maybe: Iterable[int] = range(len(self._tasks))
        if self._by_word is not None and (words := _words(name)):
            maybe = sorted(set.intersection(*(self._by_word.get(w, set()) for w in words)))
        pattern = _name_pattern(name)
        return [self._tasks[i] for i in maybe if pattern.search(self._texts[i])]


def _minutes(m: Meeting) -> int:
    if m.attended_minutes is not None:
        return m.attended_minutes
    return max(0, int((m.end_at - m.start_at).total_seconds() // 60))


@dataclass
class Prepared:
    note: Note
    added: bool = False  # something was added to a note that was there
    undo: int | None = None  # the version with the text before


def _has_text(part: str) -> bool:
    return part.strip() not in ("", "-", "- none on file", "- no notes")


class PeopleService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        notes: NoteService,
        tz: Callable[[], tzinfo],
        pages: MeetingNoteService | None = None,
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._notes = notes
        self._tz = tz
        self._pages = pages

    def _window(self, uow: UnitOfWork) -> tuple[list[Meeting], dict[str, MeetingSeries]]:
        now = self._clock.now().astimezone(timezone.utc)
        found = uow.meetings.find(
            now - timedelta(days=HISTORY_DAYS), now + timedelta(days=UPCOMING_DAYS)
        )
        return [m for m in found if not m.cancelled], uow.meetings.series()

    def _attended(self, m: Meeting, series: dict[str, MeetingSeries]) -> bool:
        return m.effective_status(series.get(m.series_key or "")) != Attendance.SKIPPED

    def _summary(
        self,
        uow: UnitOfWork,
        p: Person,
        meetings: list[Meeting],
        series: dict[str, MeetingSeries],
        open_tasks: _FollowUps,
    ) -> PersonSummary:
        now = self._clock.now()
        mine = [m for m in meetings if p.id in m.people_ids and self._attended(m, series)]
        past = [m for m in mine if m.start_at <= now]
        recent = [m for m in past if m.start_at >= now - timedelta(days=90)]
        upcoming = sorted((m for m in mine if m.start_at > now), key=lambda m: m.start_at)
        role, _ = uow.people.profile(p.id)
        return PersonSummary(
            p,
            role,
            meetings_90d=len(recent),
            minutes_90d=sum(_minutes(m) for m in recent),
            last_met=max((m.start_at for m in past), default=None),
            next_meeting=upcoming[0].start_at if upcoming else None,
            follow_ups=len(open_tasks.naming(p.name)),
        )

    def all(self) -> list[PersonSummary]:
        with self._uow.read() as uow:
            meetings, series = self._window(uow)
            open_tasks = _FollowUps(uow.tasks.open_texts())
            open_tasks.index()
            out = [self._summary(uow, p, meetings, series, open_tasks) for p in uow.people.find()]
        far = datetime.min.replace(tzinfo=timezone.utc)
        out.sort(key=lambda s: s.last_met or s.next_meeting or far, reverse=True)
        return out

    def add(self, name: str, role: str = "") -> PersonSummary:
        name = " ".join(name.split())
        if not name or len(name) > 120:
            raise ValidationError("a name of 1–120 characters, please")
        with self._uow() as uow:
            p = uow.people.get_or_create(name)
            if role:
                _, points = uow.people.profile(p.id)
                uow.people.set_profile(
                    p.id, role.strip()[:120], points, self._clock.now().isoformat()
                )
            uow.commit()
        return next(s for s in self.all() if s.person.id == p.id)

    def update(
        self,
        person_id: str,
        role: str | None,
        talking_points: str | None,
        name: str | None = None,
        base: Mapping[str, Any] | None = None,
    ) -> None:
        """``base``: the role or talking points the caller's text was typed over. When they changed
        meanwhile (another tab) the save is refused."""
        with self._uow() as uow:
            if uow.people.get(person_id) is None:
                raise NotFoundError("person", person_id)
            cur_role, cur_points = uow.people.profile(person_id)
            changes = {"role": role, "talking_points": talking_points}
            refuse_stale(
                uow,
                f"person:{person_id}",
                base,
                {k: v for k, v in changes.items() if v is not None},
                {"role": cur_role, "talking_points": cur_points},
                {"role": lambda r: r.strip()[:120]},
            )
            if name is not None:
                clean = " ".join(name.split())
                if not clean or len(clean) > 120:
                    raise ValidationError("a name of 1–120 characters, please")
                if not uow.people.rename(person_id, clean):
                    raise ValidationError(f"someone called “{clean}” already exists")
            new_points = cur_points if talking_points is None else talking_points
            if len(new_points) > 20_000:
                raise ValidationError("talking points are too long")
            uow.people.set_profile(
                person_id,
                cur_role if role is None else role.strip()[:120],
                new_points,
                self._clock.now().isoformat(),
            )
            uow.commit()

    def detail(self, person_id: str) -> PersonDetail:
        tz = self._tz()
        with self._uow.read() as uow:
            p = uow.people.get(person_id)
            if p is None:
                raise NotFoundError("person", person_id)
            meetings, series = self._window(uow)
            open_tasks = _FollowUps(uow.tasks.open_texts())
            summary = self._summary(uow, p, meetings, series, open_tasks)
            _, points = uow.people.profile(p.id)
            notes = self._maybe_about(uow, p.name)
            today = self._clock.today()
            handed = handed_to(uow, p.id, today)
            since = self._clock.now() - timedelta(days=HANDED_DONE_DAYS)
            handed_done = uow.tasks.find(
                TaskQuery(
                    with_person_id=p.id,
                    statuses=(TaskStatus.DONE,),
                    completed_from=since,
                    order="completed",
                    limit=HANDED_MAX,
                )
            )
        now = self._clock.now()
        mine = sorted(
            (m for m in meetings if p.id in m.people_ids), key=lambda m: m.start_at, reverse=True
        )
        attended = [m for m in mine if self._attended(m, series) and m.start_at <= now]
        rated = [m.rating for m in attended if m.rating]
        rows = [
            {
                "id": m.id,
                "title": m.title,
                "kind": m.kind.value,
                "start_at": m.start_at.isoformat(),
                "day": m.start_at.astimezone(tz).date().isoformat(),
                "minutes": _minutes(m),
                "rating": m.rating,
                "note": m.note,
                "upcoming": m.start_at > now,
                "skipped": not self._attended(m, series),
                "cancelled": m.source_cancelled,
            }
            for m in mine[:60]
        ]
        follow = [
            {"id": t.id, "title": t.title, "status": t.status.value, "due_date": t.due_date}
            for t in open_tasks.naming(p.name)[:30]
        ]
        return PersonDetail(
            summary,
            points,
            minutes_30d=sum(
                _minutes(m) for m in attended if m.start_at >= now - timedelta(days=30)
            ),
            avg_rating=round(sum(rated) / len(rated), 1) if rated else None,
            meetings=rows,
            follow_ups=follow,
            notes=self._note_mentions(notes, p.name),
            handed=handed,
            handed_done=handed_done,
        )

    @staticmethod
    def _maybe_about(uow: UnitOfWork, name: str) -> list[NoteText]:
        """Every note that may be about this person: names them, links to them, or is theirs."""
        key = title_key(name)
        found = {t.id: t for t in uow.notes.linking_texts(key)}
        found |= {t.id: t for t in uow.notes.mention_candidates(name)}
        own = [i for i, title, _k, _u in uow.notes.titles() if title_key(title) == key]
        found |= {t.id: t for t in uow.notes.texts([i for i in own if i not in found])}
        return list(found.values())

    @staticmethod
    def _note_mentions(notes: list[NoteText], name: str) -> list[dict[str, Any]]:
        key = title_key(name)
        pattern = _name_pattern(name)
        out = []
        for n in sorted(notes, key=lambda x: x.updated_at, reverse=True):
            linked = any(lk.key == key for lk in parse_links(n.body))
            body = words_only(n.body)
            m = pattern.search(body)
            if linked or m or title_key(n.title) == key:
                out.append(
                    {
                        "id": n.id,
                        "title": n.title,
                        "linked": linked,
                        "snippet": snippet(body, m.start(), m.end()) if m else "",
                        "updated_at": n.updated_at,
                    }
                )
            if len(out) >= 30:
                break
        return out

    def prep_note(self, person_id: str) -> Note:
        return self.prepare(person_id).note

    def prepare(self, person_id: str) -> Prepared:
        """A 1:1 prep note: talking points, open follow-ups and the last meeting's note."""
        d = self.detail(person_id)
        name = d.summary.person.name
        today = self._clock.now().astimezone(self._tz()).date()
        last = next((m for m in d.meetings if not m["upcoming"] and not m["skipped"]), None)
        fresh = [
            ("", f"Prep for a 1:1 with [[{name}]] on {today.isoformat()}."),
            ("Talking points", d.talking_points.strip() or "- "),
            (
                "Open follow-ups",
                "\n".join(f"- [ ] {t['title']}" for t in d.follow_ups) or "- none on file",
            ),
        ]
        if last:
            fresh.append((f"Last time ({last['day']})", last["note"].strip() or "- no notes"))
        fresh.append(("Notes", ""))
        # the next 1:1 with them: its page is the place to prepare, made now if it has none, so
        # that "Open note" on the meeting finds the preparation (B-119)
        pages = self._pages
        coming = pages.next_with(person_id) if pages else None
        if pages and coming:
            state = pages.note_state(coming.id)
            if state is None or state[1] == "gone":
                real = [(h, t) for h, t in fresh if h != "Notes" and _has_text(t)]
                made = pages.open(coming.id, extra=write(real) if real else "")
                if made.created:
                    return Prepared(self._notes.get(made.note_id))
                state = (made.note_id, "live")
            if state[1] == "live":
                page = self._notes.get(state[0])
                if not page.locked:  # its own page: only the parts, no first line
                    parts = [(h, t) for h, t in fresh if h not in ("", "Notes")]
                    return self._add(page, parts)
        title = f"1:1 {name} {today.isoformat()}"
        with self._uow.read() as uow:
            existing = next(
                (
                    n
                    for n in uow.notes.find(NoteQuery(kind=NoteKind.MEETING, limit=300))
                    if n.title == title and not n.locked
                ),
                None,
            )
        if existing is not None:
            # same meeting, same day: add what is new, every line of the note stays
            return self._add(existing, fresh)
        return Prepared(
            self._notes.create(
                title=title,
                body=write(fresh),
                kind=NoteKind.MEETING,
                tags=["one-on-one"],
                reason=PREPARED,
            )
        )

    def _add(self, note: Note, fresh: Fresh) -> Prepared:
        before = self._notes.get(note.id)
        after = self._notes.bring_up_to_date(before, fresh, ["- none on file", "- no notes"])
        if after.rev == before.rev:
            return Prepared(after)
        held = next(
            (v.version for v in reversed(self._notes.versions(note.id)) if v.body == before.body),
            None,
        )
        return Prepared(after, added=True, undo=held)

    def prep_target(self, person_id: str) -> str | None:
        """The note "Prepare 1:1" would write into, when there is one already: the screen looks
        for text of it that is not saved yet."""
        coming = self._pages.next_with(person_id) if self._pages else None
        if coming and self._pages:
            state = self._pages.note_state(coming.id)
            if state is None or state[1] == "gone":
                return None
            if state[1] == "live" and not self._notes.get(state[0]).locked:
                return state[0]
        with self._uow.read() as uow:
            person = uow.people.get(person_id)
            if person is None:
                raise NotFoundError("person", person_id)
            today = self._clock.now().astimezone(self._tz()).date()
            title = f"1:1 {person.name} {today.isoformat()}"
            return next(
                (
                    n.id
                    for n in uow.notes.find(NoteQuery(kind=NoteKind.MEETING, limit=300))
                    if n.title == title and not n.locked
                ),
                None,
            )

    def undo_prep(self, note_id: str, rev: int, version: int) -> int:
        """Take back what "Prepare 1:1" added, while nothing was written in the note since."""
        with self._uow() as uow:
            note = self._notes.readable(uow, note_id)
            if note.rev != rev:
                raise ConflictError(
                    "the note was changed since: nothing was taken back (see its History)"
                )
            self._notes.rewrite_in(
                uow, note, self._notes.version_in(uow, note, version), "preparation undone"
            )
            uow.commit()
            return note.rev
