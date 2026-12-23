"""B-157: a drawing made in a note is a board that knows its note."""

from __future__ import annotations

import pytest

from ppos.bootstrap import Container
from ppos.shared.errors import LockedError, NotFoundError


def test_it_knows_its_note_and_survives_the_note(container: Container) -> None:
    c = container
    note = c.notes.create(title="Plan [v2] #1", body="x").id
    board = c.drawings.create(note)
    assert board.title == "Plan v2 1 drawing"
    assert c.drawings.create(note).title == "Plan v2 1 drawing 2"
    found = c.drawings.origin(board.id)
    assert found is not None and (found.note_id, found.home) == (note, "Inbox")

    c.notes.delete(note)
    assert c.drawings.origin(board.id) is None
    assert c.boards.get(board.id).board.title == board.title  # the board stays
    c.notes.restore_deleted(note)
    assert c.drawings.origin(board.id) is not None
    with pytest.raises(NotFoundError):
        c.drawings.create("no-such-note")


def test_in_a_locked_note_it_is_locked_from_the_start(container: Container) -> None:
    c = container
    c.locks.setup("correct horse")
    note = c.notes.create(title="Secret", body="x", locked=True).id
    board = c.drawings.create(note)
    assert board.locked
    c.locks.lock()
    with pytest.raises(LockedError):
        c.boards.get(board.id)
    with pytest.raises(LockedError):
        c.drawings.create(note)
    assert [b.title for b, _ in c.boards.all()] == ["Secret drawing"]
