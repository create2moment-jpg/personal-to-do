"""The row of kept link names (``application/kept_links.py``) says nothing about what is locked."""

from __future__ import annotations

import io
import random
import zipfile

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.shared.errors import ConflictError, LockedError, NotFoundError, ValidationError

PASSWORD = "correct horse"


def row(c: Container) -> str:
    with c.uow.read() as uow:
        return str(uow.settings.kept_links())


def doubts(c: Container) -> list[str]:
    with c.uow.read() as uow:
        return list(uow.settings.kept_links().get("doubt", []))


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


def test_the_doubt_names_nothing_and_no_locked_note(container: Container) -> None:
    c = container
    c.locks.setup(PASSWORD)
    _, source = kept_badly(c)
    c.notes.create(title="Alpha", body="b")
    assert doubts(c) == [source]  # the ids of open notes alone
    c.notes.lock(source)
    assert doubts(c) == []
    assert "alpha" not in row(c).casefold()


@pytest.mark.parametrize("how", ["before", "after"])
def test_nobody_follows_where_the_name_had_an_earlier_holder(
    container: Container, how: str
) -> None:
    c = container
    c.locks.setup(PASSWORD)
    a, source = kept_badly(c)
    b = c.notes.create(title="Alpha", body="b").id
    if how == "before":
        c.notes.lock(a)
    c.notes.update(b, {"title": "Bravo ["})  # its bad rename takes no link that meant A
    if how == "after":
        c.notes.lock(a)
    c.notes.update(b, {"title": "Bravo"})
    third = c.notes.create(title="Alpha", body="c").id
    c.notes.update(third, {"title": "Charlie ["})
    c.notes.update(third, {"title": "Charlie"})
    assert c.notes.get(source).body == "[[Alpha]]"


def test_a_locked_board_keeps_no_earlier_name(container: Container) -> None:
    c = container
    c.locks.setup(PASSWORD)
    a = c.boards.create(title="Alpha").id
    source = c.notes.create(title="Source", body="[[board:Alpha]]").id
    c.boards.update(a, {"title": "Alpha ["})
    c.boards.lock(a)
    assert "alpha" not in row(c).casefold() and a not in row(c)
    c.boards.update(a, {"title": "Beta ["})  # renamed while locked: nothing is kept either
    assert "alpha" not in row(c).casefold() and a not in row(c)
    c.boards.update(a, {"title": "Gamma"})
    assert c.notes.get(source).body == "[[board:Alpha]]"  # corrected by hand


def test_no_order_of_steps_puts_anything_locked_in_the_row(container: Container) -> None:
    """A small random run: notes, boards and drawings renamed, locked, opened and trashed."""
    c = container
    c.locks.setup(PASSWORD)
    names = [f"T{i}" for i in range(4)]
    items: dict[str, tuple[str, set[str]]] = {}  # id -> (kind, the names it had)
    locked: set[str] = set()
    trashed: set[str] = set()
    for seed in range(8):  # one workspace: each run goes on where the last one ended
        rng = random.Random(seed)

        def links(rng: random.Random) -> str:
            return " ".join(f"[[{n}]] [[board:{n}]]" for n in rng.sample(names, 2))

        def make(kind: str, rng: random.Random, items: dict[str, tuple[str, set[str]]]) -> None:
            title = rng.choice(names)
            if kind == "board":
                items[c.boards.create(title=title).id] = (kind, {title})
            else:
                items[c.notes.create(title=title, body=links(rng)).id] = ("note", {title})

        for kind in ("note", "board", "note", "board"):
            make(kind, rng, items)
        for _ in range(40):
            item = rng.choice(list(items))
            kind, had = items[item]
            op = rng.choice(["bad", "good", "lock", "unlock", "trash", "make", "edit", "draw"])
            svc = c.notes if kind == "note" else c.boards
            try:
                if item in trashed:
                    svc.restore_deleted(item)
                    trashed.discard(item)
                elif op in ("bad", "good"):
                    title = rng.choice(names) + (" [x]" if op == "bad" else "")
                    svc.update(item, {"title": title})
                    had.add(title)
                elif op == "lock" and item not in locked:
                    svc.lock(item)
                    locked.add(item)
                elif op == "unlock" and item in locked:
                    svc.remove_lock(item)
                    locked.discard(item)
                elif op == "trash":
                    svc.delete(item)
                    trashed.add(item)
                elif op == "make":
                    make(rng.choice(["note", "board"]), rng, items)
                elif op == "edit" and kind == "note":
                    c.notes.update(item, {"body": links(rng)})
                elif op == "draw" and kind == "note":
                    board = c.drawings.create(item)
                    items[board.id] = ("board", {board.title})
                    c.notes.update(item, {"body": f"[[board:{board.title}]] {links(rng)}"})
            except (ConflictError, LockedError, NotFoundError, ValidationError):
                continue
            with c.uow.read() as uow:
                data = uow.settings.kept_links()
            said = str(data)
            assert not [i for i in locked if i in said], (seed, said)
            for owner, kept in data.get("of", {}).items():
                prefix = "board:" if items[owner][0] == "board" else ""
                assert set(kept) <= {prefix + n for n in items[owner][1]}, (seed, said)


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


@pytest.mark.parametrize(
    "damaged",
    [
        '{"of": [], "doubt": 7}',
        '{"of": {"x": 1}, "doubt": []}',
        '{"of": {"x": {"Alpha": "y"}}}',
        '{"of": {}, "doubt": {"alpha": {"had": ["x"]}}}',
        "[1, 2]",
        '"text"',
        "null",
        "not json",
    ],
)
def test_a_damaged_row_never_keeps_a_note_from_being_saved(
    container: Container, damaged: str
) -> None:
    c = container
    c.locks.setup(PASSWORD)
    a, source = kept_badly(c)
    with c.uow() as uow:
        done = uow.conn.execute(  # type: ignore[attr-defined]
            "UPDATE workspace_settings SET value = ? WHERE value LIKE ?", (damaged, f"%{source}%")
        )
        assert done.rowcount == 1
        uow.commit()
    c.notes.update(source, {"body": "[[Alpha]] and more"})
    made = c.notes.create(title="Alpha", body="new").id
    c.boards.create(title="Plan")
    c.notes.update(a, {"title": "Gamma"})
    c.notes.lock(made)
    c.notes.remove_lock(made)
    c.notes.delete(made)
    assert c.notes.get(source).body == "[[Alpha]] and more"
    assert row(c) == "{'of': {}, 'doubt': []}"
