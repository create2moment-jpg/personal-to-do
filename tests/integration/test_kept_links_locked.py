"""The row of kept link names (``application/kept_links.py``) says nothing about what is locked."""

from __future__ import annotations

import io
import zipfile

from fastapi.testclient import TestClient

from ppos.bootstrap import Container

PASSWORD = "correct horse"


def row(c: Container) -> str:
    with c.uow.read() as uow:
        return str(uow.settings.kept_links())


def doubts(c: Container) -> set[str]:
    with c.uow.read() as uow:
        return set(uow.settings.kept_links().get("doubt", {}))


def kept_badly(c: Container) -> tuple[str, str]:
    """A note renamed badly while another links to it: (the renamed one, the linking one)."""
    a = c.notes.create(title="Alpha", body="a").id
    source = c.notes.create(title="Source", body="[[Alpha]]").id
    c.notes.update(a, {"title": "Alpha [x]"})
    assert source in row(c)
    return a, source


def test_a_linking_note_that_is_locked_leaves_the_row(container: Container) -> None:
    c = container
    c.locks.setup(PASSWORD)
    _, source = kept_badly(c)
    board = c.boards.create(title="Plan").id
    by_hand = c.notes.create(title="By hand", body="[[board:Plan]]").id
    c.boards.update(board, {"title": "Plan ["})
    c.notes.lock(source)
    c.notes.lock(by_hand)
    assert source not in row(c) and by_hand not in row(c)
    # locked again after it was opened, and saved while locked
    c.notes.remove_lock(source)
    c.notes.lock(source)
    c.notes.update(source, {"body": "[[Alpha]] still"})
    assert source not in row(c)


def test_a_drawings_note_is_caught_up_without_being_named_while_locked(
    container: Container,
) -> None:
    c = container
    c.locks.setup(PASSWORD)
    note = c.notes.create(title="Later", body="x").id
    board = c.drawings.create(note)
    c.notes.update(note, {"body": f"[[board:{board.title}]]"})
    c.boards.update(board.id, {"title": "Two ["})
    c.notes.lock(note)
    assert note not in row(c)
    c.locks.lock()
    c.boards.update(board.id, {"title": "Three ["})  # still waiting, and still not named
    assert note not in row(c)
    c.locks.unlock(PASSWORD)
    c.boards.update(board.id, {"title": "Four"})
    assert c.notes.get(note).body == "[[board:Four]]"


def test_opened_again_the_drawings_note_is_a_source_like_any(container: Container) -> None:
    c = container
    c.locks.setup(PASSWORD)
    note = c.notes.create(title="Later", body="x").id
    board = c.drawings.create(note)
    c.notes.update(note, {"body": f"[[board:{board.title}]]"})
    c.boards.update(board.id, {"title": "Two ["})
    c.notes.lock(note)
    c.notes.remove_lock(note)
    c.notes.update(note, {"body": "taken out"})
    c.notes.update(note, {"body": f"new [[board:{board.title}]]"})
    c.boards.update(board.id, {"title": "Three"})
    assert c.notes.get(note).body == f"new [[board:{board.title}]]"


def test_an_earlier_title_stays_as_doubt_only_while_an_open_note_needs_it(
    container: Container,
) -> None:
    c = container
    c.locks.setup(PASSWORD)
    a, _ = kept_badly(c)
    b = c.notes.create(title="Alpha", body="b").id
    assert doubts(c) == {"alpha"}
    c.notes.lock(a)
    assert doubts(c) == {"alpha"}  # B is open and has the name
    c.notes.lock(b)
    assert "alpha" not in row(c).casefold()


def test_the_doubt_goes_with_the_lock_when_nobody_has_the_name(container: Container) -> None:
    c = container
    c.locks.setup(PASSWORD)
    a, _ = kept_badly(c)
    b = c.notes.create(title="Alpha", body="b").id
    c.notes.update(b, {"title": "Bravo ["})  # B keeps nothing: the only link was A's
    c.notes.lock(a)
    assert "alpha" not in row(c).casefold()


def test_the_doubt_goes_when_the_other_note_leaves_the_name(container: Container) -> None:
    c = container
    c.locks.setup(PASSWORD)
    a, _ = kept_badly(c)
    b = c.notes.create(title="Alpha", body="b").id
    c.notes.lock(a)
    c.notes.update(b, {"title": "Bravo ["})
    assert "alpha" not in row(c).casefold()


def test_the_other_note_locked_first(container: Container) -> None:
    c = container
    c.locks.setup(PASSWORD)
    kept_badly(c)
    b = c.notes.create(title="Alpha", body="b").id
    c.notes.lock(b)
    c.notes.update(b, {"title": "Bravo"})
    assert "alpha" not in row(c).casefold()


def test_the_same_for_a_boards_earlier_title(container: Container) -> None:
    c = container
    c.locks.setup(PASSWORD)
    a = c.boards.create(title="Alpha").id
    c.notes.create(title="Source", body="[[board:Alpha]]")
    c.boards.update(a, {"title": "Alpha ["})
    b = c.boards.create(title="Alpha").id
    assert doubts(c) == {"board:alpha"}
    c.boards.lock(a)
    assert doubts(c) == {"board:alpha"}
    c.boards.lock(b)
    assert "alpha" not in row(c).casefold()


def test_the_row_is_in_no_export_and_no_settings_answer(
    client: TestClient,
) -> None:
    a = client.post("/api/notes", json={"title": "Alpha", "body": "a"}).json()["id"]
    client.post("/api/notes", json={"title": "Source", "body": "[[Alpha]]"})
    assert client.patch(f"/api/notes/{a}", json={"title": "Alpha [x]"}).status_code == 200
    answer = client.get("/api/settings").text
    assert "kept_links" not in answer and "doubt" not in answer
    res = client.post("/api/export-all", json={})
    assert res.status_code == 200
    with zipfile.ZipFile(io.BytesIO(res.content)) as z:
        everything = b"".join(z.read(n) for n in z.namelist())
    assert b"Alpha" in everything  # the export holds the notes
    assert b"kept_links" not in everything and b'"doubt"' not in everything
