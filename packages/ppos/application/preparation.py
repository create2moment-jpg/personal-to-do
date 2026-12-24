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
import threading
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, tzinfo

from ppos.application.bases import refuse_stale
from ppos.application.meeting_notes import MeetingNoteService
from ppos.application.notes import PREPARED, NoteService
from ppos.application.open_points import list_points, open_texts
from ppos.application.people import _FollowUps, handed_to
from ppos.application.ports import NoteQuery, TaskQuery, UnitOfWork, UnitOfWorkFactory
from ppos.domain.meetings import Attendance, Meeting, Person
from ppos.domain.note_content import closed_box, parts
from ppos.domain.note_refresh import add_news, write
from ppos.domain.notes import Note, NoteKind
from ppos.domain.tasks import Task, TaskStatus
from ppos.domain.wikilinks import heading_key, title_key
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, LockedError, NotFoundError, ValidationError

WITHOUT_A_LAST_TIME = timedelta(days=14)  # "since then" when nobody has met before
MOST = 30  # lines of one sort
OWN_MOST, OWN_LONG = 50, 500
TEAM = 2  # people besides the owner: three or more in the room
# the line a field puts above a second text (lib/fieldSaver.ts): the app's, not the owner's
_COPY = re.compile(r"^\s*(?:[-*+]\s+)?--- Conflict copy:.*---\s*$")
_BULLET = re.compile(r"^\s*(?:[-*+]\s+(?=\S))*(?:\[[ xX]\]\s+(?=\S))?")
_OPENS = re.compile(r"```|~~~|#{1,6}(?:\s|$)|\||\$\$|>|(?:[-*_]\s*){3,}$|[-*+]$")


def _typed(text: str) -> list[str]:
    """The lines of a box that the owner typed."""
    return [x for x in text.splitlines() if x.strip() and not _COPY.match(x)]


def _same(line: str) -> str:
    """A line of the owner's and a line of a note, as they are compared: the bullet and what the
    editor escapes aside, every character counts."""
    text = _BULLET.sub("", line)
    text = html.unescape(re.sub(r"\\([^\w\s])", r"\1", text))
    return " ".join(text.split())


def _as_text(line: str) -> str:
    """The owner's line as a list item that stays text: it opens no code, comment or heading."""
    said = re.sub(r"^(?:[-*+]\s+)+(?=\S)", "", line)
    said = re.sub(r"<(?=[A-Za-z!/?])", "&lt;", said)
    return f"- \\{said}" if _OPENS.match(said) else f"- {said}"


def _in_note(body: str) -> set[str]:
    return {_same(x) for x in body.splitlines()} - {""}


def _with_own(body: str, own: list[str]) -> str:
    have = _in_note(body)
    missing = [_as_text(x) for x in own if _same(x) not in have]
    if not missing:
        return body
    return add_news(body, [("To say", "\n".join(missing))], [], as_is=True)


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
    who: str = ""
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


def _without(text: str, gone: set[str]) -> str:
    """A box without these lines; with nothing typed left in it, empty."""
    out = "\n".join(x for x in text.splitlines() if _same(x) not in gone)
    return out if _typed(out) else ""


def _with_said(fresh: list[tuple[str, str]], own: list[str]) -> list[tuple[str, str]]:
    """``fresh`` with the owner's lines under "To say", those it has already left out."""
    have = _in_note("\n".join(t for _h, t in fresh))
    text = "\n".join(_as_text(x) for x in own if _same(x) not in have)
    if not text:
        return fresh
    at = next((i for i, (h, _t) in enumerate(fresh) if h == "To say"), None)
    if at is None:
        return [*fresh, ("To say", text)]
    return [*fresh[:at], ("To say", f"{fresh[at][1]}\n{text}"), *fresh[at + 1 :]]


def _draft_at(key: str) -> tuple[str, str]:
    sort, _, ident = key.partition(":")
    if sort not in ("meeting", "person") or not ident:
        raise ValidationError("a meeting or a person")
    return f"{sort}_id", ident


def _line(section: str, kind: str, ident: str, text: str, **more: object) -> Line:
    text = " ".join(text.split())
    mark = hashlib.sha256(text.encode()).hexdigest()[:10]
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
            key = f"meeting:{meeting.id}" if meeting else f"person:{person_id}"
            if noted := self._noted_earlier(uow, key, meeting, people, person_id):
                sections.append(Section("waiting", "Noted earlier", "To say", noted))
            own = uow.meetings.prepare_draft(*_draft_at(key))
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
        )

    # --- the owner's own lines ----------------------------------------------
    def own_lines(self, key: str) -> str:
        with self._uow.read() as uow:
            return uow.meetings.prepare_draft(*_draft_at(key))

    def change_lines(self, key: str, remove: str = "", add: str = "") -> None:
        """One line deleted by the owner (or brought back), from what is stored at this moment."""
        column, ident = _draft_at(key)
        with self._uow() as uow:
            text = uow.meetings.prepare_draft(column, ident)
            if remove:
                text = _without(text, {_same(remove)})
            if add and _same(add) not in _in_note(text):
                text = f"{text}\n{add}".strip("\n")
            uow.meetings.set_prepare_draft(column, ident, text, self._clock.now())
            uow.commit()

    def keep_lines(self, key: str, text: str, base: str | None = None) -> None:
        """``base``: the text these lines were typed over (another window changed it: refused)."""
        column, ident = _draft_at(key)
        if len(text) > OWN_MOST * OWN_LONG:
            raise ValidationError("that is more than fits on the sheet")
        with self._uow() as uow:
            found = uow.meetings.get(ident) if column == "meeting_id" else uow.people.get(ident)
            if found is None:
                raise NotFoundError(column.removesuffix("_id"), ident)
            refuse_stale(
                uow,
                f"prepare:{key}",
                None if base is None else {"text": base},
                {"text": text},
                {"text": uow.meetings.prepare_draft(column, ident)},
            )
            uow.meetings.set_prepare_draft(column, ident, text, self._clock.now())
            uow.commit()

    def _target(
        self, uow: UnitOfWork, meeting: Meeting | None, person: Person | None, person_id: str | None
    ) -> NoteAt:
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
        return NoteAt(own.id, title, "live") if own else NoteAt(None, title, "none")

    def _noted_earlier(
        self,
        uow: UnitOfWork,
        key: str,
        meeting: Meeting | None,
        people: list[Person],
        person_id: str | None,
    ) -> list[Line]:
        """Own lines kept elsewhere that belong on this sheet: a person's, on their next
        one-to-one; a meeting's that has passed, on the next of its series or with its people. So
        nothing typed waits where nobody looks."""
        now = self._clock.now()
        series = uow.meetings.series()
        ids = {p.id for p in people}
        ours = {person_id} if person_id else ids if len(ids) == 1 else set()

        def passed(m: Meeting) -> bool:
            of = series.get(m.series_key or "")
            return bool(
                m.cancelled
                or m.source_cancelled
                or m.end_at <= now
                or m.effective_status(of) == Attendance.SKIPPED
            )

        def belongs(m: Meeting) -> bool:
            if meeting and meeting.series_key and m.series_key == meeting.series_key:
                return True
            if ids & set(m.people_ids):
                return True
            if m.people_ids or meeting is None:
                return False
            if m.project_id and m.project_id == meeting.project_id:
                return True
            return title_key(m.title) == title_key(meeting.title)

        out: list[Line] = []
        for column, ident, text in uow.meetings.prepare_drafts():
            since = None
            if meeting and passed(meeting) and not person_id:
                continue  # a sheet that is over is not where one looks next
            if column == "person_id":
                kind = "person"
                if ident not in ours:
                    continue
            else:
                kind = "meeting"
                m = uow.meetings.get(ident)
                if m is None or not passed(m) or not belongs(m):
                    continue
                since = m.start_at
            if f"{kind}:{ident}" == key:
                continue
            for said in _typed(text):
                out.append(_line("waiting", kind, ident, said, tag="own", since=since))
        return sorted(out, key=lambda x: x.since or now)

    def _own_title(self, person: Person) -> str:
        return f"1:1 {person.name} {self._clock.today().isoformat()}"

    def _last_time(
        self, uow: UnitOfWork, meeting: Meeting | None, people: list[Person], person_id: str | None
    ) -> Meeting | None:
        """The last meeting of this series, or with these people; one that was not skipped."""
        now = self._clock.now()
        before = min(meeting.start_at, now) if meeting else now
        series = uow.meetings.series()

        def held(found: Iterable[Meeting]) -> list[Meeting]:
            return [
                m
                for m in found
                if (meeting is None or m.id != meeting.id)
                and m.effective_status(series.get(m.series_key or "")) != Attendance.SKIPPED
            ]

        if meeting and meeting.series_key:
            found = held(uow.meetings.earlier(before, series_key=meeting.series_key))
            if found:
                return found[0]
        ids = {p.id for p in people}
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

    def _last_lines(self, uow: UnitOfWork, last: Meeting) -> tuple[list[Line], str | None]:
        out = [_line("last", "meeting", last.id, last.title, tag="meeting")]  # its day heads them
        found = uow.meetings.note_of(last.id)
        note = uow.notes.get(found[0]) if found and found[1] == "live" else None
        if note and note.locked:
            out.append(_line("last", "note", note.id, note.title, tag="locked"))
            return out, note.id  # the small box is not locked with it, but it belongs to it
        for said in closed_box(last.note).split("\n"):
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
        last_lines, last_note = self._last_lines(uow, last) if last else ([], None)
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
                tag=tag, who=who, due=t.due_date, since=since, done_at=t.completed_at,
            )  # fmt: skip

        names_of = [p.name for p in people]
        open_tasks = _FollowUps(uow.tasks.open_texts(names_of) if people else [])
        for p in people:
            for t in handed_to(uow, p.id, today)[:MOST]:
                seen.add(t.id)
                opened.append((t.project_id, p.id, task_line("open", t, "handed", p.name)))
        for p in people:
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
        for ident in meant:
            for kind, items in (
                ("note", uow.project_pages.notes(ident, MOST)),
                ("board", uow.project_pages.boards(ident, MOST)),
            ):
                changed.setdefault(ident, []).extend(
                    _line("since", kind, i.id, i.title, tag="locked" if i.locked else "changed")
                    for i in items
                    if i.updated_at > since and i.id not in own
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
                _line("say", "person", p.id, text, tag="talking", who=p.name if team else "")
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
            lines = next_step(ident)
            lines += [x for i, _w, x in opened if i == ident]
            lines += [x for i, _w, x in done if i == ident] + changed.get(ident, [])
            out.append(Section(f"project:{ident}", name, name, lines))
        for p in people:
            lines = talking(p)
            lines += [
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
    ) -> Prepared:
        """Write the chosen lines (``keys``, of the sheet as it is now) and the owner's ``own``
        lines into the note. What the note holds already is not written again; what was taken out
        of it is, for the owner sees it on the sheet and chooses it. The answer names the own lines
        that are in the note now: only those may leave the box."""
        if len(own) > OWN_MOST or any(len(x) > OWN_LONG for x in own):
            raise ValidationError("that is more than fits on the sheet")
        with self._writing:
            sheet = self.sheet(meeting_id, person_id)
            chosen = set(keys)
            fresh: list[tuple[str, str]] = []
            noted: list[Line] = []
            for s in sheet.sections:
                picked = [x for x in s.lines if x.key in chosen]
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
            out.there = [x for x in own if _typed(x) and _same(x) in have]
            if out.there:  # the app's own line above a second text goes with what was under it
                out.there += [x for x in own if _COPY.match(x)]
            out.cleared = self._clear([x for x in noted if _same(x.text) in have])
            return out

    def _clear(self, noted: list[Line]) -> list[str]:
        """Lines noted earlier that are in the note: gone from where they were kept."""
        if noted:
            with self._uow() as uow:
                for key in {(f"{x.kind}_id", x.id) for x in noted}:
                    gone = {_same(x.text) for x in noted if (f"{x.kind}_id", x.id) == key}
                    text = _without(uow.meetings.prepare_draft(*key), gone)
                    uow.meetings.set_prepare_draft(*key, text, self._clock.now())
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
            self._notes.rewrite_in(
                uow, note, self._notes.version_in(uow, note, version), "preparation undone"
            )
            uow.commit()
            return note.rev
