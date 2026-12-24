"""The owner's own lines on a preparation sheet (B-180) through random sequences of typing, putting,
Undo, reloading, a second window, failed writes and the lock: no typed line is ever in neither
place, the box (on screen or stored) or a note.

The box follows the rules of the page (apps/web/src/lib/ownLines.ts): a line leaves it only when the
answer to "Put into the note" names it, and what Undo takes back comes back to it."""

from __future__ import annotations

import contextlib
import random

import pytest

from ppos.application.ports import NoteQuery
from ppos.application.preparation import Prepared, _raw, _read
from ppos.bootstrap import Container
from ppos.shared.errors import ConflictError, LockedError
from tests.integration.test_prepare import PASSWORD, keys, meet, pid

COPY = (
    "--- Conflict copy: what you typed here at 10:00, kept because this was changed elsewhere ---"
)
ODD = ["```", "<!-- open", "# one", "- dashed", "a_b *c*", "1. first", "> quoted", "| cell"]


class Window:
    """One page: the box of one sheet as it is on screen."""

    def __init__(self, c: Container, sheet: dict[str, str]) -> None:
        self.c, self.of = c, sheet
        self.load()

    def load(self) -> None:
        sheet = self.c.preparation.sheet(**self.of)
        unsaved: list[str] = []
        if sheet.note.apart and getattr(self, "key", sheet.draft_key) != sheet.draft_key:
            unsaved = [x for x in self.lines() if x not in self.base.split("\n")]
        self.key, self.box = sheet.draft_key, sheet.own
        self.base = sheet.own
        self.box = "\n".join([x for x in [self.box, *unsaved] if x])

    def save(self) -> bool:
        """False: the meeting's note is locked, the text stays on the page and is not stored."""
        try:
            self.c.preparation.keep_lines(self.key, self.box, self.base)
        except ConflictError:  # changed elsewhere: both texts, as the field does
            server = self.c.preparation.own_lines(self.key)
            if server:  # (and the owner tidies what is there twice)
                both = f"{server}\n{COPY}\n{self.box}".split("\n")
                self.box = "\n".join(dict.fromkeys(x for x in both if x))
            self.c.preparation.keep_lines(self.key, self.box, server)
        except LockedError:
            return False
        self.base = self.box
        return True

    def lines(self) -> list[str]:
        return [x.strip() for x in self.box.split("\n") if x.strip()]


def everywhere(c: Container, windows: list[Window]) -> set[str]:
    with c.people._uow.read() as uow:
        boxes = [d.text for d in uow.meetings.prepare_drafts()]
    boxes += [w.box for w in windows]
    notes = [c.notes.get(n.id).body for n in c.notes.find(NoteQuery(limit=500)) if not n.sealed]
    return {_raw(x) for t in boxes for x in t.split("\n")} | {
        _read(x) for t in notes for x in t.split("\n")
    }


@pytest.mark.parametrize("seed", range(12))
def test_no_typed_line_is_ever_in_neither_place(container: Container, seed: int) -> None:
    c = container
    r = random.Random(seed)
    gone = meet(c, -5, "Catch up")
    coming = meet(c, 3, "Catch up")
    ana = pid(c)
    c.locks.setup(PASSWORD)
    windows = [Window(c, {"meeting_id": coming}), Window(c, {"person_id": ana})]
    typed: set[str] = set()
    locked: str | None = None
    last: tuple[Window, Prepared] | None = None
    count = 0
    cleared = 0

    def type_into(w: Window) -> None:
        nonlocal count
        count += 1
        if typed and r.random() < 0.15:
            line = r.choice(sorted(typed))  # the same words again, on purpose
        else:
            line = f"{r.choice(ODD)} {count}" if r.random() < 0.25 else f"line {count}"
        typed.add(line)
        w.box = f"{w.box}\n{line}".strip("\n")

    def elsewhere() -> None:
        """Noted for the person, or on the meeting that is over, before this sheet existed."""
        nonlocal count
        count += 1
        typed.add(line := f"earlier {count}")
        c.preparation.change_lines(r.choice([f"person:{ana}", f"meeting:{gone}"]), add=line)

    def delete(w: Window) -> None:
        """The owner removes a line that was noted earlier: the only other way one leaves."""
        sheet = c.preparation.sheet(**w.of)
        noted = [x for s in sheet.sections if s.key == "waiting" for x in s.lines]
        if noted:
            line = r.choice(noted)
            c.preparation.change_lines(line.box, remove=line.text)
            if not any(_raw(x) == _raw(line.text) for x in [*w.lines()]):
                typed.discard(line.text)

    def put(w: Window, how: str) -> None:
        nonlocal last, cleared
        if not w.save():
            return  # no box, no writing
        sheet = c.preparation.sheet(**w.of)
        sent = w.lines()
        chosen = keys(sheet) if r.random() < 0.8 else []
        if (not sent and not chosen) or len(sent) > 50:  # more than fits: refused
            return
        try:
            if how == "failed":
                with pytest.MonkeyPatch.context() as m:
                    m.setattr(c.preparation, "_write", lambda *a: (_ for _ in ()).throw(OSError()))
                    with pytest.raises(OSError):
                        c.preparation.put(
                            w.of.get("meeting_id"), w.of.get("person_id"), chosen, sent
                        )
                return
            out = c.preparation.put(w.of.get("meeting_id"), w.of.get("person_id"), chosen, sent)
        except LockedError:
            return
        except Exception as e:
            assert "nothing is chosen" in str(e)
            return
        cleared += len(out.cleared)
        if how == "typing":
            type_into(w)
        if how == "lost":
            return  # the answer never arrived
        w.box = "\n".join(x for x in w.box.split("\n") if x.strip() not in out.there)
        w.save()
        last = (w, out)

    def undo(how: str) -> None:
        nonlocal last
        if not last or not last[1].undo:
            return
        w, out = last
        last = None
        try:
            c.preparation.undo(out.note.id, out.note.rev, out.undo or 0)
        except (ConflictError, LockedError):
            return
        back = [x for x in [*out.there, *out.cleared] if x != COPY]
        have = set(w.lines())
        w.box = "\n".join([w.box, *[x for x in back if x.strip() not in have]]).strip("\n")
        if how != "not saved yet":
            w.save()

    elsewhere()
    for _ in range(70):
        w = r.choice(windows)
        act = r.choice(
            [
                "type",
                "type",
                "type",
                "put",
                "put",
                "undo",
                "reload",
                "save",
                "lock",
                "old",
                "del",
                "who",
                "use",
            ]
        )
        if act == "type":
            type_into(w)
        elif act == "old":
            elsewhere()
        elif act == "del":
            delete(w)
        elif act == "put":
            put(w, r.choice(["", "", "typing", "failed", "lost"]))
        elif act == "undo":
            undo(r.choice(["", "not saved yet"]))
        elif act == "save":
            w.save()
        elif act == "reload":
            # what is unsaved is kept by the browser and sent again; a page that holds lines of a
            # locked meeting asks before it is closed, and stays
            if w.save() or w.of.get("person_id"):
                w.load()
        elif act == "who":  # somebody joins the coming meeting, or leaves it again
            alone = len(c.meetings.get(coming)[0].people_ids) == 1
            c.meetings.update(coming, {"people": ["Ana Lee", "Bo Kim"] if alone else ["Ana Lee"]})
        elif act == "use":
            sheet = c.preparation.sheet(**w.of)
            if sheet.stood and w.save():
                with contextlib.suppress(LockedError):
                    c.preparation.use_lines(sheet.stood[0].key, sheet.draft_key)
                    w.load()
        elif locked:
            c.notes.remove_lock(locked)
            locked = None
        elif note := c.meeting_notes.noted().get(coming):
            c.notes.lock(note)
            locked = note
        if locked:
            c.locks.unlock(PASSWORD)
            sealed = {_read(x) for x in c.notes.get(locked).body.split("\n")}
        else:
            sealed = set()
        missing = {_raw(x) for x in typed} - everywhere(c, windows) - sealed
        assert not missing, f"seed {seed}: {missing} is nowhere after {act}"
    assert cleared or seed not in (0, 1, 2)  # the walk does reach the lines noted earlier
