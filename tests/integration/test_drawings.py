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
    assert c.boards.update(open_board.id, {"title": "Renamed"}).links_why == "locked"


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


def test_a_rename_that_could_not_be_followed_is_caught_up_at_the_next(
    container: Container,
) -> None:
    c = container
    c.boards.create(title="Taken")
    board = c.boards.create(title="Kitchen").id
    note = c.notes.create(title="N", body="[[board:Kitchen|Kitchen]]").id

    stuck = c.boards.update(board, {"title": "Kitchen ["})
    assert (stuck.links_left, stuck.links_why) == (1, "unlinkable")
    stuck = c.boards.update(board, {"title": "Taken"})
    assert (stuck.links_left, stuck.links_why) == (1, "taken")
    assert c.notes.get(note).body == "[[board:Kitchen|Kitchen]]"
    assert c.boards.update(board, {"title": "Kitchen new"}).links_left == 0
    assert c.notes.get(note).body == "[[board:Kitchen new|Kitchen new]]"


@pytest.mark.parametrize("how", ["made", "renamed", "restored", "imported"])
def test_a_boards_earlier_name_is_forgotten_when_another_board_gets_it(
    container: Container, how: str
) -> None:
    c = container
    other = c.boards.create(title="Alpha" if how == "restored" else "Other").id
    if how == "restored":
        c.boards.delete(other)
    a = c.boards.create(title="Alpha").id
    note = c.notes.create(title="N", body="[[board:Alpha]]").id
    c.boards.update(a, {"title": "Alpha ["})
    if how == "made":
        other = c.boards.create(title="alpha").id
    elif how == "renamed":
        c.boards.update(other, {"title": "Alpha"})
    elif how == "restored":
        c.boards.restore_deleted(other)
    else:
        other = c.boards.import_board("Alpha", [], "miro").id
    c.boards.delete(other)
    c.boards.update(a, {"title": "Gamma"})
    assert c.notes.get(note).body == "[[board:Alpha]]"


def test_a_board_link_written_after_the_rename_is_not_taken_along(container: Container) -> None:
    c = container
    a = c.boards.create(title="Alpha").id
    stays = c.notes.create(title="Stays", body="[[board:Alpha]]").id
    edited = c.notes.create(title="Edited", body="[[board:Alpha]]").id
    c.boards.update(a, {"title": "Alpha ["})
    c.notes.update(edited, {"body": "none"})
    c.notes.update(edited, {"body": "one day [[board:Alpha]]"})
    later = c.notes.create(title="Plan", body="one day [[board:Alpha]]").id
    c.boards.update(a, {"title": "Gamma"})
    assert c.notes.get(stays).body == "[[board:Gamma]]"
    assert c.notes.get(edited).body == "one day [[board:Alpha]]"
    assert c.notes.get(later).body == "one day [[board:Alpha]]"


@pytest.mark.parametrize("first", ["a", "b"])
def test_two_boards_that_left_one_name_badly(container: Container, first: str) -> None:
    c = container
    a = c.boards.create(title="Alpha").id
    for_a = c.notes.create(title="S", body="[[board:Alpha]]").id
    c.boards.update(a, {"title": "Alpha ["})
    b = c.boards.create(title="Alpha").id
    for_b = c.notes.create(title="S2", body="[[board:Alpha]]").id
    c.boards.update(b, {"title": "Alpha ]"})
    for which in (first, "b" if first == "a" else "a"):
        c.boards.update(a if which == "a" else b, {"title": "Gamma" if which == "a" else "Bravo"})
    assert c.notes.get(for_a).body == "[[board:Alpha]]"
    assert c.notes.get(for_b).body == "[[board:Bravo]]"


def test_the_drawings_locked_note_is_caught_up_and_others_are_said(container: Container) -> None:
    c = container
    c.locks.setup("correct horse")
    note = c.notes.create(title="Later", body="x")
    board = c.drawings.create(note.id)
    c.notes.update(note.id, {"body": f"[[board:{board.title}]]"})
    hand = c.notes.create(title="By hand", body=f"[[board:{board.title}]]").id
    c.notes.lock(note.id)
    c.notes.lock(hand)
    c.locks.lock()
    said = c.boards.update(board.id, {"title": "Second"})
    assert (said.links_left, said.links_why) == (2, "locked")
    c.locks.unlock("correct horse")
    said = c.boards.update(board.id, {"title": "Third"})
    assert (said.links_left, said.links_why) == (1, "locked")  # the one linked by hand
    assert c.notes.get(note.id).body == "[[board:Third]]"


def test_links_in_code_stay_as_they_are(container: Container) -> None:
    c = container
    board = c.boards.create(title="Old").id
    body = "[[board:Old]]\n\n    [[board:Old]]\n\n```\n[[board:Old]]\n"
    note = c.notes.create(title="N", body=body).id
    c.boards.update(board, {"title": "New"})
    assert c.notes.get(note).body == body.replace("[[board:Old]]", "[[board:New]]", 1)


def test_a_drawing_restored_under_a_locked_note_is_locked_or_said(container: Container) -> None:
    c = container
    c.locks.setup("correct horse")
    note = c.notes.create(title="Plan", body="x").id
    one, two = c.drawings.create(note), c.drawings.create(note)
    c.boards.delete(one.id)
    c.boards.delete(two.id)
    c.notes.lock(note)
    back = c.boards.restore_deleted(one.id)
    assert (back.locked, back.note_locked) == (True, "locked")
    c.locks.lock()
    back = c.boards.restore_deleted(two.id)
    assert (back.locked, back.note_locked) == (False, "open")
