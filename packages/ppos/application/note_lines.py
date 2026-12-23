"""A line under a heading of a note, sent from quick capture without opening the note (B-127).

It is written through the normal note save with the revision it was read at, so newer text is
never overwritten. A closed locked note is neither suggested nor written to.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import tzinfo

from ppos.application.notes import NoteService
from ppos.domain.note_content import parts
from ppos.domain.note_line import (
    LOG_HEADING,
    as_line,
    log_text,
    place,
    split_target,
    take_out,
    to_rest,
)
from ppos.domain.notes import Note, NoteKind
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, LockedError, NotFoundError, ValidationError

SUGGESTIONS = 6


@dataclass
class LineRequest:
    text: str
    note_id: str | None = None  # the note picked from the list, when one was
    under: int | None = None  # the heading picked: its number; -1 is the whole note
    under_text: str = ""  # its words, in case the headings above it changed since
    first: bool = False
    create_note: bool = False
    create_heading: bool = False
    recent: list[str] = field(default_factory=list)


@dataclass
class NoteRef:
    id: str
    title: str
    locked: bool = False


@dataclass
class LinePlan:
    """Where the line would go. ``status``: ready, typing, no_note, no_heading, locked."""

    status: str
    message: str = ""
    note_id: str | None = None
    title: str = ""
    journal: bool = False
    new_note: bool = False
    heading: str | None = None  # None: the whole note
    under: int = -1
    new_heading: bool = False
    first: bool = False
    line: str = ""
    locked: bool = False
    headings: list[str] = field(default_factory=list)
    suggestions: list[NoteRef] = field(default_factory=list)
    recent: list[NoteRef] = field(default_factory=list)


@dataclass
class LineAdded:
    note: Note
    before: str
    line: str
    title: str
    heading: str | None


class NoteLineService:
    def __init__(self, notes: NoteService, clock: Clock, tz: Callable[[], tzinfo]) -> None:
        self._notes = notes
        self._clock = clock
        self._tz = tz

    # ------------------------------------------------------------ preview
    def plan(self, ask: LineRequest) -> LinePlan:
        logged = log_text(ask.text)
        if logged is not None:
            return self._plan_log(logged, ask.first)
        rest = to_rest(ask.text)
        if rest is None:
            raise ValidationError('a line for a note begins with "log:" or ">"')
        return self._plan_to(rest, ask)

    def _plan_log(self, text: str, first: bool) -> LinePlan:
        now = self._clock.now().astimezone(self._tz())
        journal = self._notes.journal_for(now.date())
        plan = LinePlan(
            "ready",
            journal=True,
            title=journal.title if journal else "Journal of today",
            note_id=journal.id if journal else None,
            new_note=journal is None,
            heading=LOG_HEADING,
            first=first,
            line=as_line(text, now.strftime("%H:%M")),
        )
        if journal is not None:
            journal = self._notes.get(journal.id)
            plan.locked = journal.locked
            if journal.sealed:
                return self._locked(plan)
            names = [p.text for p in parts(journal.body)]
            plan.under = next(
                (i for i, n in enumerate(names) if n.casefold() == LOG_HEADING.casefold()), -1
            )
        plan.new_heading = plan.under < 0
        if not text:
            plan.status, plan.message = "typing", "Write the line after log:"
        return plan

    def _plan_to(self, rest: str, ask: LineRequest) -> LinePlan:
        known = self._notes.titles()
        picked = next((n for n in known if n["id"] == ask.note_id), None)
        titles = [picked["title"]] if picked else [n["title"] for n in known]
        heads: dict[str, list[str]] = {}
        read = split_target(rest, titles, heads)
        same = [picked] if picked else []
        if read.known:
            if not picked:
                same = [n for n in known if n["title"].casefold() == read.title.casefold()]
                same.sort(key=lambda n: n["updated_at"], reverse=True)
            note = self._notes.get(same[0]["id"])
            names = [p.text for p in parts(note.body)] if not note.sealed else []
            read = split_target(rest, titles, {read.title.casefold(): names})
        plan = LinePlan("typing", title=read.title, first=ask.first, heading=read.heading)
        if read.text:
            plan.line = as_line(read.text)
        if not rest.strip():
            plan.recent = self._recent(ask.recent)
        if not read.known:
            plan.suggestions = self._suggest(known, read.title) if read.title else []
            if not read.title or read.text is None:
                plan.message = "Name a note, then a colon and the line."
                return plan
            plan.new_note = True
            plan.new_heading = bool(read.heading)
            if not ask.create_note:
                plan.status = "no_note"
                plan.message = f"There is no note called “{read.title}”."
                return plan
        else:
            plan.note_id, plan.title, plan.locked = note.id, note.title, note.locked
            if len(same) > 1:
                plan.message = f"{len(same)} notes have this title: the one changed last."
                plan.suggestions = [ref for n in same if (ref := self._ref(n["id"]))]
            if note.sealed:
                return self._locked(plan)
            plan.headings = names
            if ask.under is not None:
                under = ask.under
                if under >= 0 and (under >= len(names) or names[under] != ask.under_text):
                    under = names.index(ask.under_text) if ask.under_text in names else -1
                    if under < 0:
                        plan.status = "no_heading"
                        plan.message = "That heading is not in the note any more."
                        return plan
                plan.under, plan.heading = under, names[under] if under >= 0 else None
            elif read.heading:
                wanted = read.heading.casefold()
                under = next((i for i, n in enumerate(names) if n.casefold() == wanted), -1)
                plan.under = under
                if under >= 0:
                    plan.heading = names[under]
                elif not ask.create_heading:
                    plan.status = "no_heading"
                    plan.new_heading = True
                    plan.message = f"“{note.title}” has no heading “{read.heading}”."
                    return plan
                else:
                    plan.new_heading = True
        if plan.line:
            plan.status = "ready"
        else:
            plan.message = "Write the line after a colon."
        return plan

    def _locked(self, plan: LinePlan) -> LinePlan:
        plan.status, plan.locked = "locked", True
        plan.message = f"“{plan.title}” is locked: unlock it to add a line."
        plan.headings = []
        return plan

    def _ref(self, note_id: str) -> NoteRef | None:
        """A note that may be offered: not one that is locked and closed."""
        try:
            note = self._notes.get(note_id)
        except NotFoundError:  # gone since it was listed
            return None
        return None if note.sealed else NoteRef(note.id, note.title, note.locked)

    def _suggest(self, known: list[dict[str, str]], typed: str) -> list[NoteRef]:
        want = typed.casefold()
        hits = [n for n in known if want in n["title"].casefold()]
        hits.sort(key=lambda n: n["updated_at"], reverse=True)
        hits.sort(key=lambda n: not n["title"].casefold().startswith(want))
        out: list[NoteRef] = []
        for n in hits:
            if ref := self._ref(n["id"]):
                out.append(ref)
                if len(out) == SUGGESTIONS:
                    break
        return out

    def _recent(self, ids: list[str]) -> list[NoteRef]:
        """Of the targets this computer remembers, those still there and not locked."""
        refs = [self._ref(i) for i in ids[:3]]
        return [r for r in refs if r and not r.locked]

    # ------------------------------------------------------------ write
    def add(self, ask: LineRequest) -> LineAdded:
        for attempt in range(3):
            plan = self.plan(ask)
            if plan.status == "locked":
                raise LockedError(plan.message)
            if plan.status != "ready":
                raise ValidationError(plan.message or "choose where the line goes")
            try:
                return self._write(plan)
            except ConflictError:  # saved in between: read the newer text
                if attempt == 2:
                    raise
        raise AssertionError("unreachable")

    def _write(self, plan: LinePlan) -> LineAdded:
        heading = plan.heading if plan.under >= 0 or plan.new_heading else None
        if plan.note_id is None:
            note = (
                self._notes.journal_for(
                    self._clock.now().astimezone(self._tz()).date(), create=True
                )
                if plan.journal
                else self._notes.create(title=plan.title, kind=NoteKind.GENERAL)
            )
            assert note is not None
        else:
            note = self._notes.get(plan.note_id)
        if note.sealed:
            raise LockedError(f"the note “{note.title}” is locked: unlock it first")
        under = plan.under if plan.under >= 0 else None
        make = (heading or "") if plan.new_heading else ""
        body = place(note.body, plan.line, under, plan.first, make)
        saved = self._notes.update(note.id, {"body": body}, base_rev=note.rev)
        return LineAdded(saved, note.body, plan.line, saved.title, heading)

    def undo(self, note_id: str, rev: int, before: str, line: str) -> Note:
        """Take exactly that line out again. Nothing else typed since is touched."""
        note = self._notes.get(note_id)
        if note.sealed:
            raise LockedError(f"the note “{note.title}” is locked: unlock it first")
        if note.rev == rev:
            body: str | None = before
        else:
            body = take_out(note.body, line, len(before))
        if body is None:
            raise ConflictError("the line was changed since: nothing was taken out")
        return self._notes.update(note.id, {"body": body}, base_rev=note.rev)
