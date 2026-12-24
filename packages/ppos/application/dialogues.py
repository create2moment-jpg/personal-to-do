"""Reviews and development dialogues (B-180, step 3).

An occasion has a date and a period. What the owner types for it leaves a field only when they
delete it. While the occasion's note is locked, all of it is stored encrypted and read only with
the lock open. Nothing here is indexed for search or offered to a model.
"""

from __future__ import annotations

import secrets
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from datetime import date, timedelta, tzinfo
from typing import Any

from ppos.application.bases import refuse_stale
from ppos.application.locking import LockService
from ppos.application.notes import ADDED, PREPARED, NoteService
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.application.task_links import refs_in
from ppos.application.undo import UndoBin
from ppos.domain.dialogues import (
    FIELD_LONG,
    ITEM_FIELDS,
    LINE_FIELDS,
    LINES_LONG,
    MOST_ITEMS,
    Agreement,
    Change,
    Content,
    Dialogue,
    Item,
    add_to_page,
    left_out,
    new_page,
    now_written,
    older_wordings,
    taken_out,
)
from ppos.domain.note_points import points
from ppos.domain.notes import Note
from ppos.domain.tasks import TaskStatus
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, LockedError, NotFoundError, ValidationError

HEAD_FIELDS = frozenset(
    {"title", "kind", "day", "period_from", "period_to", "person_id", "review_id"}
)
# resolves a line of "what the period holds" to its text: (uow, occasion, kind, ref)
Resolve = Callable[[UnitOfWork, Dialogue, str, str], str]


@dataclass
class NoteAt:
    id: str | None
    title: str
    state: str  # none | live | locked | trash


@dataclass
class Before:
    """What was agreed at the occasion of the same kind before this one."""

    id: str
    title: str
    day: date
    note: NoteAt
    agreements: list[Agreement]


@dataclass
class Gone:
    """A line that was in the page and was taken out there."""

    id: str
    item: str | None  # the chosen line it belongs to
    head: bool  # it is that line itself
    text: str
    again: bool  # chosen to be put in once more


@dataclass
class Opened:
    dialogue: Dialogue
    person: str
    note: NoteAt
    content: Content | None  # None: sealed, and the lock is closed
    before: Before | None
    gone: list[Gone]
    sources: dict[str, str]  # chosen line -> where it is from, as it is now
    older: int = 0  # reworded lines whose old wording is still on the page


@dataclass
class Written:
    note: Note
    added: bool = False  # something was added to a note that was there
    undo: int | None = None  # the version with the text before
    left_out: tuple[str, ...] = ()  # fields with two versions, to be tidied first


class DialogueService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        tz: Callable[[], tzinfo],
        notes: NoteService,
        locks: LockService,
        resolve: Resolve,
    ) -> None:
        self._uow = uow
        self._clock = clock
        self._tz = tz
        self._notes = notes
        self._locks = locks
        self._resolve = resolve
        self._writing = threading.Lock()  # two windows: one note, each line once
        self.undo_bin = UndoBin()

    # --- reading ------------------------------------------------------------
    def occasions(self) -> list[tuple[Dialogue, str]]:
        with self._uow.read() as uow:
            names = {p.id: p.name for p in uow.people.find()}
            return [(d, names.get(d.person_id or "", "")) for d in uow.dialogues.all()]

    def get(self, ident: str) -> Opened:
        with self._uow.read() as uow:
            d = self._require(uow, ident)
            names = {p.id: p.name for p in uow.people.find()}
            content = self._content(d) if not d.sealed or self._locks.is_unlocked() else None
            if content:
                self._present_titles(uow, content)
            note = self._note_at(uow, d.note_id)
            before = self._before(uow, d)
            gone: list[Gone] = []
            older = 0
            page = uow.notes.get(note.id) if content and note.state == "live" and note.id else None
            if content and page:
                gone = [
                    Gone(
                        w.id,
                        w.item,
                        w.scope.endswith(":head"),
                        w.text.removeprefix("- ").removeprefix("\\"),
                        w.id in content.again,
                    )
                    for w in taken_out(page.body, content, before.agreements if before else [])
                ]
                older = older_wordings(page.body, content, before.agreements if before else [])
            return Opened(
                d,
                names.get(d.person_id or "", ""),
                note,
                content,
                before,
                gone,
                self._sources(uow, content, names) if content else {},
                older,
            )

    @staticmethod
    def _sources(uow: UnitOfWork, content: Content, names: dict[str, str]) -> dict[str, str]:
        """A chosen task: finished, or with whom it is."""
        out = {}
        for item in content.items:
            task = uow.tasks.get(item.ref) if item.kind == "task" else None
            if task and task.status != TaskStatus.DONE and task.with_person_id in names:
                out[item.id] = f"with {names[task.with_person_id]}"
            elif task:
                out[item.id] = "finished task" if task.status == TaskStatus.DONE else "task"
        return out

    def field(self, ident: str, name: str, item: str | None = None) -> str:
        with self._uow.read() as uow:
            d = self._require(uow, ident)
            if name == "title":
                return d.title
            return str(getattr(self._holder(self._content(d), name, item), name))

    def _content(self, d: Dialogue) -> Content:
        """Sealed content needs the lock open (423 otherwise)."""
        text = self._locks.open(f"dialogue:{d.id}", d.content) if d.sealed else d.content
        return Content.load(text)

    def _note_at(self, uow: UnitOfWork, note_id: str | None) -> NoteAt:
        if not note_id:
            return NoteAt(None, "", "none")
        note = uow.notes.get(note_id)
        if note is not None:
            return NoteAt(note.id, note.title, "locked" if note.locked else "live")
        if uow.notes.trashed(ids=[note_id]):
            return NoteAt(note_id, "", "trash")
        return NoteAt(None, "", "none")

    def _present_titles(self, uow: UnitOfWork, content: Content) -> None:
        """A chosen note is called what it is called now: of a locked one no earlier title."""
        for item in content.items:
            if item.kind == "note":
                note = uow.notes.get(item.ref)
                item.text = note.title if note else "A note that is no longer here"

    def _before(self, uow: UnitOfWork, d: Dialogue) -> Before | None:
        last = uow.dialogues.earlier(d)
        if last is None:
            return None
        note = self._note_at(uow, last.note_id)
        out: list[Agreement] = []
        page = uow.notes.get(note.id) if note.state == "live" and note.id else None
        if page:
            # every checklist line, ticked ones too: what became of each
            rows = points(page.body)
            refs = refs_in(uow, list(dict.fromkeys(r.task for r in rows if r.task)))
            for row in rows:
                ref = refs.get(row.task) if row.task else None
                if ref is not None and ref.deleted_at is None:
                    state = "task done" if ref.status == TaskStatus.DONE else "task open"
                else:
                    state = "done" if row.done else "open"
                out.append(Agreement(row.text, state))
        return Before(last.id, last.title, last.day, note, out)

    # --- the occasion itself -------------------------------------------------
    def create(
        self,
        ident: str,
        title: str,
        kind: str,
        day: date,
        period_from: date | None = None,
        period_to: date | None = None,
        person_id: str | None = None,
        review_id: str | None = None,
        meeting_id: str | None = None,
    ) -> str:
        """``ident`` is the caller's: sent twice (a double click) it is one occasion."""
        now = self._clock.now()
        with self._uow() as uow:
            if uow.dialogues.get(ident):
                return ident
            if meeting_id and (made := uow.dialogues.of_meeting(meeting_id)):
                return made.id
            d = Dialogue(
                ident, title, kind, day, day, day, now, now,
                person_id=person_id, review_id=review_id, meeting_id=meeting_id,
                content=Content(salt=secrets.token_hex(16)).dump(),
            )  # fmt: skip
            self._check_links(uow, d, {"person_id", "review_id", "meeting_id"})
            if review_id and (period_from is None or period_to is None):
                review = uow.reviews.get(review_id)
                assert review is not None
                period_from = period_from or date.fromisoformat(str(review.snapshot["start"]))
                period_to = period_to or date.fromisoformat(str(review.snapshot["end"]))
            d.period_to = period_to or min(day, self._clock.today())
            if period_from is None:
                last = uow.dialogues.earlier(d)
                # an earlier one that has not been yet says nothing about where to start
                gone_by = last and last.day < min(d.period_to, self._clock.today())
                period_from = (
                    last.day + timedelta(days=1)
                    if last and gone_by
                    else d.period_to - timedelta(days=364)
                )
                period_from = max(min(period_from, d.period_to), d.period_to - timedelta(days=730))
            d.period_from = period_from
            d.check()
            uow.dialogues.put(d)
            uow.audit.record("dialogue", d.id, "create")
            uow.commit()
        return ident

    def change(
        self, ident: str, changes: Mapping[str, Any], base: Mapping[str, Any] | None = None
    ) -> None:
        unknown = set(changes) - HEAD_FIELDS
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        with self._uow() as uow:
            d = self._require(uow, ident)
            refuse_stale(uow, f"dialogue:{ident}", base, changes, d)
            d = replace(d, **changes)
            self._check_links(uow, d, set(changes))
            d.check()
            d.updated_at = self._clock.now()
            uow.dialogues.put(d)
            uow.commit()

    def delete(self, ident: str) -> str:
        """The occasion with what was typed for it; its note stays. Returns an Undo token."""
        with self._uow() as uow:
            d = self._require(uow, ident)
            uow.dialogues.delete(ident)
            uow.audit.record("dialogue", ident, "delete")
            uow.commit()
        return self.undo_bin.put(d)

    def undo_delete(self, token: str) -> str:
        d: Dialogue = self.undo_bin.take(token)
        try:
            with self._uow() as uow:
                if d.meeting_id and uow.meetings.get(d.meeting_id) is None:
                    d.meeting_id = None
                if d.review_id and uow.reviews.get(d.review_id) is None:
                    d.review_id = None
                if self._note_at(uow, d.note_id).state == "locked" and not d.sealed:
                    d.content = self._locks.seal(f"dialogue:{d.id}", d.content, uow)
                    d.sealed = True
                uow.dialogues.put(d)
                uow.audit.record("dialogue", d.id, "restore")
                uow.commit()
        except Exception:
            self.undo_bin.put_back(token, d)
            raise
        return d.id

    def _check_links(self, uow: UnitOfWork, d: Dialogue, given: set[str]) -> None:
        """Those of the links that are being set; a person who has gone since stays."""
        if "person_id" in given and d.person_id and uow.people.get(d.person_id) is None:
            raise NotFoundError("person", d.person_id)
        if "review_id" in given and d.review_id and uow.reviews.get(d.review_id) is None:
            raise NotFoundError("review", d.review_id)
        if "meeting_id" in given and d.meeting_id and uow.meetings.get(d.meeting_id) is None:
            raise NotFoundError("meeting", d.meeting_id)

    # --- what the owner types -------------------------------------------------
    def _edit(self, ident: str, act: Callable[[UnitOfWork, Dialogue, Content], None]) -> None:
        """One change to what is stored at this moment, and it is stored as it was: encrypted
        while the note is locked."""
        with self._uow() as uow:
            d = self._require(uow, ident)
            content = self._content(d)
            before = content.dump()
            act(uow, d, content)
            after = content.dump()
            if after == before:
                return
            d.sealed = d.sealed or self._note_at(uow, d.note_id).state == "locked"
            d.content = self._locks.seal(f"dialogue:{d.id}", after, uow) if d.sealed else after
            d.updated_at = self._clock.now()
            uow.dialogues.put(d)
            uow.commit()

    @staticmethod
    def _holder(content: Content, name: str, item: str | None) -> Content | Item:
        if name in LINE_FIELDS and item is None:
            return content
        if item is None or name not in (*(k for k, _l in ITEM_FIELDS), "text"):
            raise ValidationError(f"no such field: {name}")
        found = content.item(item)
        if found is None:
            raise NotFoundError("line", item)
        if name == "text" and found.kind != "own":
            raise ValidationError("only a line of your own can be rewritten")
        return found

    def keep_field(
        self,
        ident: str,
        name: str,
        value: str,
        item: str | None = None,
        base: Mapping[str, Any] | None = None,
    ) -> None:
        if len(value) > (LINES_LONG if name in LINE_FIELDS else FIELD_LONG):
            raise ValidationError("that is more than fits here")

        def act(uow: UnitOfWork, d: Dialogue, content: Content) -> None:
            holder = self._holder(content, name, item)
            refuse_stale(
                uow,
                f"dialogue:{ident}:{item or ''}",
                base,
                {name: value},
                {name: getattr(holder, name)},
            )
            setattr(holder, name, value)

        self._edit(ident, act)

    def add_item(
        self,
        ident: str,
        item_id: str,
        kind: str,
        ref: str = "",
        text: str = "",
        changed: str = "",
        learned: str = "",
        next: str = "",
        at: int | None = None,
    ) -> None:
        """Choose a line. A line that is chosen already, or an id sent twice, adds nothing. The
        words of a line with a source are the source's; ``text`` is for the owner's own, and for
        bringing back one that was removed (Undo) whose source is gone."""

        def act(uow: UnitOfWork, d: Dialogue, content: Content) -> None:
            if content.item(item_id) or (
                ref and any(x.key == f"{kind}:{ref}" for x in content.items)
            ):
                return
            if len(content.items) >= MOST_ITEMS:
                raise ValidationError(f"at most {MOST_ITEMS} lines: nobody remembers more")
            if kind == "own":
                said, source = " ".join(text.split()), item_id
            else:
                source = ref
                try:
                    said = self._resolve(uow, d, kind, ref)
                except NotFoundError:
                    if not text:
                        raise
                    said = text
            if not said:
                raise ValidationError("a line needs some words")
            if any(len(x) > FIELD_LONG for x in (said, changed, learned, next)):
                raise ValidationError("that is more than fits here")
            item = Item(
                item_id, kind, source, "" if kind == "note" else said, changed, learned, next
            )
            content.items.insert(len(content.items) if at is None else max(0, at), item)

        self._edit(ident, act)

    def remove_item(self, ident: str, item_id: str) -> None:
        def act(uow: UnitOfWork, d: Dialogue, content: Content) -> None:
            content.items = [x for x in content.items if x.id != item_id]

        self._edit(ident, act)

    def order_items(self, ident: str, ids: list[str]) -> None:
        """The owner's order. A line another window added meanwhile stays, behind them."""

        def act(uow: UnitOfWork, d: Dialogue, content: Content) -> None:
            at = {x: i for i, x in enumerate(ids)}
            content.items.sort(key=lambda x: at.get(x.id, len(ids)))

        self._edit(ident, act)

    def allow_model(self, ident: str, model: str) -> None:
        """The owner allows ``model`` to read lines of this occasion; "" takes it back. Kept
        with what they typed, so no setting of the app can grant it."""

        def act(uow: UnitOfWork, d: Dialogue, content: Content) -> None:
            content.allowed = model

        self._edit(ident, act)

    def unseal(self, ident: str) -> None:
        """For typed text whose locked note was removed for good: keep it unencrypted again."""
        with self._uow() as uow:
            d = self._require(uow, ident)
            if not d.sealed:
                return
            if self._note_at(uow, d.note_id).state in ("locked", "trash"):
                raise ConflictError("remove the lock from the note instead")
            d.content = self._locks.open(f"dialogue:{d.id}", d.content)
            d.sealed, d.note_id = False, None
            uow.dialogues.put(d)
            uow.commit()

    # --- the page ---------------------------------------------------------------
    def make_page(self, ident: str, new: bool = False) -> Written:
        """Write it into the occasion's note: made when there is none, added to, never written
        over. ``new``: its note is in the trash, make another."""
        with self._writing:
            opened = self.get(ident)
            d, content, note = opened.dialogue, opened.content, opened.note
            if note.state == "locked":
                raise LockedError(f"the note “{note.title}” is locked: nothing was written")
            if content is None or d.sealed:
                raise LockedError("what you typed here is locked: nothing was written")
            if note.state == "trash" and not new:
                raise ConflictError("the page is in the trash: restore it, or make a new one")
            before = opened.before.agreements if opened.before else []
            if not (content.items or content.ask.strip() or content.agree.strip()):
                raise ValidationError("nothing is chosen or typed yet")
            with self._uow.read() as uow:  # a note that is gone is not written by a stand-in
                content.items = [
                    x for x in content.items if x.kind != "note" or uow.notes.get(x.ref)
                ]
            if note.state == "live" and note.id:
                return self._add(ident, note.id, content, before)
            # the person's name in plain words: a link would put the page's lines on their sheets
            intro = f"{d.title}" + (f" with {opened.person}" if opened.person else "")
            intro += (
                f" on {d.day.isoformat()}. Looking back:"
                f" {d.period_from.isoformat()} to {d.period_to.isoformat()}."
            )
            content.written, content.again = [], []  # a page of its own: nothing was taken out
            change = new_page(intro, content, before)
            skipped = tuple(left_out(content))

            def mark(uow: UnitOfWork, note: Note) -> None:
                d = self._require(uow, ident)
                d.note_id = note.id
                uow.dialogues.put(d)

            made = self._notes.create(
                title=f"{d.title} {d.day.isoformat()}",
                body=change.body,
                tags=["dialogue"],
                reason=PREPARED,
                also=mark,  # one transaction: there is never a page nobody knows as one
            )
            self._record(ident, change, before, fresh=True)
            return Written(made, left_out=skipped)

    def _record(
        self, ident: str, change: Change, before: list[Agreement], fresh: bool = False
    ) -> None:
        """Keep what the page was given: with the typed text, so encrypted when that is."""

        def act(uow: UnitOfWork, d: Dialogue, content: Content) -> None:
            if fresh:
                content.written, content.again, content.seen, content.older = [], [], {}, []
            content.prior = {
                "written": content.written,
                "seen": content.seen,
                "older": content.older,
            }
            named = Content.load(content.dump())
            self._present_titles(uow, named)
            record = now_written(named, before, change)
            content.written, content.seen, content.older = record.written, record.seen, record.older
            content.again = []

        self._edit(ident, act)

    def _add(self, ident: str, note_id: str, content: Content, before: list[Agreement]) -> Written:
        skipped = tuple(left_out(content))
        for attempt in range(3):
            note = self._notes.get(note_id)
            if note.locked:  # locked in another window a moment ago
                raise LockedError(f"the note “{note.title}” is locked: nothing was written")
            change = add_to_page(note.body, content, before)
            if change.body == note.body:
                self._record(ident, change, before)
                return Written(note, left_out=skipped)
            try:
                after = self._notes.update(
                    note_id,
                    {"body": change.body},
                    force_snapshot=True,
                    base_rev=note.rev,
                    reason=ADDED,
                )
            except ConflictError:  # typed in between: look at the newer text
                if attempt == 2:
                    raise
                continue
            self._record(ident, change, before)
            held = next(
                (v.version for v in reversed(self._notes.versions(note_id)) if v.body == note.body),
                None,
            )
            return Written(after, added=True, undo=held, left_out=skipped)
        raise AssertionError("unreachable")

    def undo_page(self, ident: str, rev: int, version: int) -> None:
        """Take back the last addition, while nothing was written in the note since."""
        with self._uow() as uow:
            d = self._require(uow, ident)
            note = self._notes.readable(uow, d.note_id or "")
            if note.rev != rev:
                raise ConflictError(
                    "the note was changed since: nothing was taken back (see its History)"
                )
            self._notes.rewrite_in(
                uow, note, self._notes.version_in(uow, note, version), "preparation undone"
            )
            uow.commit()

        def act(uow: UnitOfWork, d: Dialogue, content: Content) -> None:
            for key, value in content.prior.items():
                setattr(content, key, value)

        self._edit(ident, act)

    def choose_again(self, ident: str, line: str, on: bool) -> None:
        """A line taken out of the page: put it in with the next addition, or leave it out."""

        def act(uow: UnitOfWork, d: Dialogue, content: Content) -> None:
            content.again = [x for x in content.again if x != line] + ([line] if on else [])

        self._edit(ident, act)

    @staticmethod
    def _require(uow: UnitOfWork, ident: str) -> Dialogue:
        d = uow.dialogues.get(ident)
        if d is None:
            raise NotFoundError("occasion", ident)
        return d


def new_item_id() -> str:
    return new_id()
