"""A line under a heading of a note, sent from quick capture without opening the note (B-127).

It is written through the normal note save with the revision it was read at, so newer text is
never overwritten. A closed locked note is neither suggested nor written to.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import tzinfo

from ppos.application.idempotency import Request
from ppos.application.notes import NoteService
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.note_content import parts
from ppos.domain.note_line import (
    LOG_HEADING,
    Spot,
    as_line,
    log_text,
    place_at,
    split_target,
    take_out,
    to_rest,
)
from ppos.domain.notes import MAX_NOTE_BYTES, Note, NoteKind
from ppos.shared.clock import Clock
from ppos.shared.errors import (
    ConflictError,
    GoneError,
    KeptAsCopyError,
    LockedError,
    NotFoundError,
    ValidationError,
)

SUGGESTIONS = 6
_AUDIT = ("note_line", "add")  # what the history keeps of a line sent with a key: no words of it


@dataclass
class Shown:
    """Where the preview said the line would go. Anything else is not written."""

    note_id: str | None = None
    new_note: bool = False
    heading: str | None = None
    new_heading: bool = False
    first: bool = False

    def matches(self, plan: LinePlan) -> bool:
        return (
            self.note_id == plan.note_id
            and self.new_note == plan.new_note
            and (self.heading or "").casefold() == (plan.heading or "").casefold()
            and (self.heading is None) == (plan.heading is None)
            and self.new_heading == plan.new_heading
            and self.first == plan.first
        )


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
    key: str | None = None  # sent again with the same one, the line is not written twice
    shown: Shown | None = None


@dataclass
class NoteRef:
    id: str
    title: str
    locked: bool = False


@dataclass
class LinePlan:
    """Where the line would go. ``status``: ready, typing, no_note, no_heading, locked,
    blocked (the note would refuse it)."""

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
    line_clock: str | None = None
    locked: bool = False
    headings: list[str] = field(default_factory=list)
    suggestions: list[NoteRef] = field(default_factory=list)
    recent: list[NoteRef] = field(default_factory=list)


@dataclass
class LineAdded:
    note: Note
    line: str
    title: str
    heading: str | None
    spot: Spot
    before: str | None = None  # None: told again about a line added earlier
    made_note: bool = False
    made_heading: str | None = None
    repeated: bool = False


class NoteLineService:
    def __init__(
        self,
        uow_factory: UnitOfWorkFactory,
        notes: NoteService,
        clock: Clock,
        tz: Callable[[], tzinfo],
    ) -> None:
        self._uow = uow_factory
        self._notes = notes
        self._clock = clock
        self._tz = tz
        # one line at a time: two first "log:" lines make one journal, and a repeat waits
        self._one_at_a_time = threading.Lock()

    # ------------------------------------------------------------ preview
    def plan(self, ask: LineRequest) -> LinePlan:
        logged = log_text(ask.text)
        rest = to_rest(ask.text)
        if logged is not None:
            plan = self._plan_log(logged, ask.first)
        elif rest is not None:
            plan = self._plan_to(rest, ask)
        else:
            raise ValidationError('a line for a note begins with "log:" or ">"')
        if plan.status == "ready" and (why := self._refusal(plan)):
            plan.status, plan.message = "blocked", why
        return plan

    def _refusal(self, plan: LinePlan) -> str:
        """Why the note would not take the line, found before Enter."""
        body = self._notes.get(plan.note_id).body if plan.note_id else ""
        try:
            new, _ = self._placed(plan, body)
        except ValidationError as e:
            return str(e)
        if len(new.encode()) > MAX_NOTE_BYTES:
            return "The note would be over its 2 MB limit: shorten the line or choose another."
        return ""

    @staticmethod
    def _placed(plan: LinePlan, body: str) -> tuple[str, int]:
        under = plan.under if plan.under >= 0 else None
        make = (plan.heading or "") if plan.new_heading else ""
        return place_at(body, plan.line, under, plan.first, make)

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
            line_clock=now.strftime("%H:%M"),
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
            # half a title that holds a colon is not a new note with the rest as its line
            typed = rest.strip().casefold()
            titled = ":" in typed and any(n["title"].casefold().startswith(typed) for n in known)
            if titled and (found := self._suggest(known, rest.strip())):
                plan.title, plan.line, plan.suggestions = rest.strip(), "", found
                plan.message = "Go on with the title, or pick a note."
                return plan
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
        with self._one_at_a_time:
            # the same kind of key as a quick add has (B-142): known for good, noted in the history
            request = Request.of("note-line", ask.key, ask.text)
            if request and (earlier := self._added_before(request, ask)):
                return earlier
            for attempt in range(3):
                plan = self.plan(ask)
                if plan.status == "locked":
                    raise LockedError(plan.message)
                if plan.status != "ready":
                    raise ValidationError(plan.message or "choose where the line goes")
                if ask.shown is not None and not ask.shown.matches(plan):
                    raise ConflictError(
                        "where the line goes has changed: look at it, then press Enter again"
                    )
                try:
                    return self._write(plan, request)
                except ConflictError:  # saved in between: read the newer text
                    if attempt == 2:
                        raise
            raise AssertionError("unreachable")

    def put_away(self, key: str, text: str, note_id: str | None) -> tuple[str, str | None]:
        """A line that must not wait in a browser any longer. "arrived": it is written already.
        "kept": it is a locked copy now, and its key is used up, so it is never written too.
        "waiting": neither, and no note was named to keep it for. With the first two comes the id of
        the note that holds it: the one written to, or the copy. A key that another text used is
        refused. All under the lock that ``add`` holds; a lock that is not open records nothing."""
        with self._one_at_a_time:
            request = Request.of("note-line", key, text)
            assert request is not None
            with self._uow.read() as uow:
                kept = uow.audit.request_details(_AUDIT[0], request.id, _AUDIT[1], request.id)
            if kept is not None:
                if kept["print"] != request.print:
                    raise ConflictError("this key was used for another text")
                if copy_id := kept.get("kept_copy"):
                    return "kept", copy_id
                return "arrived", kept["note_id"]
            if note_id is None:
                return "waiting", None

            def record(uow: UnitOfWork, copy: Note) -> None:
                details = {**request.details, "kept_copy": copy.id}
                uow.audit.record(_AUDIT[0], request.id, _AUDIT[1], details=details)

            title = self._notes.title_of(note_id)
            copy = self._notes.create_copy(title, "unsaved copy", text, locked=True, also=record)
            return "kept", copy.id

    def _added_before(self, request: Request, ask: LineRequest) -> LineAdded | None:
        """What the first request with this key did; None: this is the first. A line deleted since
        is not written again. What it says is read from the note as it is now: the history keeps
        no words of it, and with the lock closed nothing is told."""
        with self._uow.read() as uow:
            kept = uow.audit.request_details(_AUDIT[0], request.id, _AUDIT[1], request.id)
        if kept is None:
            return None
        if kept["print"] != request.print:
            raise ConflictError("this key was used for another text")
        if kept.get("kept_copy"):
            raise KeptAsCopyError("this line was kept as a locked copy")
        try:
            note = self._notes.get(kept["note_id"])
        except NotFoundError:
            raise GoneError("this line was added before, and its note is deleted since") from None
        nothing = LineAdded(note, "", note.title, None, Spot(0, "", 0), repeated=True)
        if note.sealed:
            return nothing
        at = kept["at"]
        above = [p.text for p in parts(note.body) if p.start < at]
        heading = above[-1] if kept["under_heading"] and above else None
        if note.rev != kept["rev"]:  # written since: which line is it is no longer known
            nothing.heading = heading
            return nothing
        logged = log_text(ask.text)  # the words come from the request
        line = as_line(logged, kept["clock"]) if logged is not None else self.plan(ask).line
        return LineAdded(
            note,
            line,
            note.title,
            heading,
            Spot.of(note.body, line, at),
            made_note=kept["made_note"],
            made_heading=heading if kept["made_heading"] else None,
            repeated=True,
        )

    def _write(self, plan: LinePlan, request: Request | None) -> LineAdded:
        heading = plan.heading if plan.under >= 0 or plan.new_heading else None
        made = plan.note_id is None
        if plan.note_id is None:
            today = self._clock.now().astimezone(self._tz()).date()
            note = (
                self._notes.journal_for(today, create=True)
                if plan.journal
                else self._notes.create(title=plan.title, kind=NoteKind.GENERAL)
            )
            assert note is not None
        else:
            note = self._notes.get(plan.note_id)
        if note.sealed:
            raise LockedError(f"the note “{note.title}” is locked: unlock it first")
        body, at = self._placed(plan, note.body)
        spot = Spot.of(body, plan.line, at)
        made_heading = plan.heading if plan.new_heading else None

        def keep(uow: UnitOfWork) -> None:
            """Numbers only: nothing of the words, also not a print of them that could be tried
            out (``request.print`` is salted with the key, which is not kept)."""
            if request is None:
                return
            uow.audit.record(
                _AUDIT[0],
                request.id,
                _AUDIT[1],
                details={
                    **request.details,
                    "note_id": note.id,
                    "rev": note.rev + 1,
                    "at": at,
                    "clock": plan.line_clock,
                    "under_heading": heading is not None,
                    "made_note": made,
                    "made_heading": made_heading is not None,
                },
            )

        saved = self._notes.update(note.id, {"body": body}, base_rev=note.rev, also=keep)
        return LineAdded(
            saved,
            plan.line,
            saved.title,
            heading,
            spot,
            before=note.body,
            made_note=made,
            made_heading=made_heading,
        )

    def undo(
        self,
        note_id: str,
        rev: int,
        before: str | None,
        line: str,
        spot: Spot,
        made_note: bool = False,
        made_heading: str | None = None,
    ) -> Note | None:
        """Take exactly that line out again. Nothing else typed since is touched. A note made for
        the line that then holds nothing else goes to the trash: None."""
        with self._one_at_a_time:
            note = self._notes.get(note_id)
            if note.sealed:
                raise LockedError(f"the note “{note.title}” is locked: unlock it first")
            if note.rev == rev and before is not None:
                body: str | None = before
            else:
                body = take_out(note.body, line, spot)
            if body is None:
                raise ConflictError(
                    "it is not certain which line is yours any more: nothing was taken out"
                )
            empty = body.strip() in ("", f"## {made_heading}" if made_heading else "")
            if made_note and empty:
                self._notes.delete(note.id)
                return None
            return self._notes.update(note.id, {"body": body}, base_rev=note.rev)
