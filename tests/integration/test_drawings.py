"""B-157: a drawing made in a note is a board that knows its note."""

from __future__ import annotations

import pytest

from ppos.bootstrap import Container
from ppos.shared.errors import ConflictError, LockedError, NotFoundError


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


def test_links_follow_a_renamed_board_in_the_rename_itself(container: Container) -> None:
    c = container
    board = c.boards.create(title="a").id  # a name that is also inside "board:"
    note = c.notes.create(title="Plan", body="[[board:a|a]] and [[board:a|the sketch]]\n")
    other = c.notes.create(title="Other", body="see [[board:a]] `[[board:a]]`\n")

    assert c.boards.update(board, {"title": "Kitchen"}).links_left == 0
    now = c.notes.get(note.id)
    assert now.body == "[[board:Kitchen|Kitchen]] and [[board:Kitchen|the sketch]]\n"
    assert now.rev == note.rev + 1
    assert c.notes.get(other.id).body == "see [[board:Kitchen]] `[[board:a]]`\n"
    # a second rename finds them again, and a save from before the rename is refused
    c.boards.update(board, {"title": "Kitchen 2"})
    assert "[[board:Kitchen 2]]" in c.notes.get(other.id).body
    with pytest.raises(ConflictError):
        c.notes.update(note.id, {"body": "old text"}, base_rev=note.rev)


def test_links_stay_when_the_old_name_is_another_boards_too(container: Container) -> None:
    c = container
    first = c.boards.create(title="Twin").id
    c.boards.create(title="Twin")
    note = c.notes.create(title="N", body="[[board:Twin]]").id
    c.boards.update(first, {"title": "Alone"})
    assert c.notes.get(note).body == "[[board:Twin]]"


def test_in_a_locked_note_the_link_follows_or_it_is_said(container: Container) -> None:
    c = container
    c.locks.setup("correct horse")
    note = c.notes.create(title="Secret", body="x", locked=True)
    board = c.drawings.create(note.id)
    c.notes.update(note.id, {"body": f"[[board:{board.title}|{board.title}]]"})

    assert c.boards.update(board.id, {"title": "Vault plan"}).links_left == 0
    assert c.notes.get(note.id).body == "[[board:Vault plan|Vault plan]]"

    # an unlocked board drawn in a note that was locked alone: nothing can be read, so it is said
    open_note = c.notes.create(title="Later", body="x")
    open_board = c.drawings.create(open_note.id)
    c.notes.update(open_note.id, {"body": f"[[board:{open_board.title}]]"})
    c.notes.lock(open_note.id)
    c.locks.lock()
    assert c.boards.update(open_board.id, {"title": "Renamed"}).links_left == 1


def test_the_same_key_makes_one_drawing_and_locking_lists_the_open_ones(
    container: Container,
) -> None:
    c = container
    c.locks.setup("correct horse")
    note = c.notes.create(title="Plan", body="x").id
    one = c.drawings.create(note, "k1")
    assert c.drawings.create(note, "k1").id == one.id
    two = c.drawings.create(note, "k2")
    assert [b.id for b in c.drawings.of_note(note)] == [one.id, two.id]
    c.boards.lock(one.id)
    c.boards.delete(two.id)
    assert c.drawings.of_note(note) == []
