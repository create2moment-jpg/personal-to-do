"""B-131: the original of a marked-up picture is deleted only when nothing else uses it."""

from __future__ import annotations

import hashlib

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.domain.pictures import Picture
from ppos.infrastructure.config import Settings
from ppos.shared.errors import LockedError

PW = "correct horse"
ORIGINAL = b"\x89PNG\r\n\x1a\n" + hashlib.sha256(b"original").digest() * 40
NAME = hashlib.sha256(ORIGINAL).hexdigest() + ".png"
IN_NOTE = Picture("note-files", NAME)
ON_BOARD = Picture("boards", NAME)
LINK = f"![shot](/api/notes/files/{NAME})"


def left(settings: Settings, folder: str) -> int:
    return sum(p.is_file() for p in (settings.local_data_dir / folder).rglob("*"))


def on_board(c: Container, board: str, item: str, name: str = NAME) -> None:
    new = {"id": item, "kind": "image", "text": name, "x": 0, "y": 0, "w": 9, "h": 9}
    c.boards.apply_changes(board, [new], [])


def test_a_note_s_original_goes_although_its_own_history_had_it(container: Container) -> None:
    c = container
    c.notes.save_attachment(ORIGINAL)
    note = c.notes.create(title="Mine", body=LINK).id
    assert c.pictures.remove(IN_NOTE, note) == ["this note"]
    c.notes.update(note, {"body": "marked up"}, force_snapshot=True)  # the old text is history
    assert c.pictures.remove(IN_NOTE, note) == []
    assert left(c.settings, "note-files") == 0
    assert c.pictures.remove(IN_NOTE, note) == []  # asked again: nothing to do, no error


def test_anything_else_that_uses_it_keeps_it(container: Container) -> None:
    c = container
    c.notes.save_attachment(ORIGINAL)
    note = c.notes.create(title="Mine", body="no picture").id
    other = c.notes.create(title="Other", body=LINK).id
    used = c.pictures.remove(IN_NOTE, note)
    assert used == ["an earlier version of another note", "another note"]
    c.notes.delete(other)
    assert c.pictures.remove(IN_NOTE, note) == ["a deleted note (in the trash)"]
    assert left(c.settings, "note-files") == 1


def test_a_board_s_original_and_another_board(container: Container) -> None:
    c = container
    c.boards.save_image(c.boards.create(title="A").id, ORIGINAL)
    mine, other = c.boards.create(title="B").id, c.boards.create(title="C").id
    on_board(c, mine, "i1")
    on_board(c, mine, "i2")
    on_board(c, other, "i3")
    assert c.pictures.remove(ON_BOARD, mine) == ["another board", "this board"]
    c.boards.apply_changes(other, [], ["i3"])
    c.boards.apply_changes(mine, [], ["i2"])
    on_board(c, mine, "i1", "0" * 64 + ".png")  # replaced by the marked-up one
    assert "this board" not in c.pictures.remove(ON_BOARD, mine)


def test_locked_things_are_looked_into_and_need_the_lock_open(container: Container) -> None:
    c = container
    c.locks.setup(PW)
    c.notes.save_attachment(ORIGINAL)
    mine = c.notes.create(title="Mine", body=LINK).id
    other = c.notes.create(title="Secret", body=LINK).id
    c.notes.lock(mine)
    c.notes.lock(other)
    c.notes.update(mine, {"body": "marked up"}, force_snapshot=True)
    assert c.pictures.remove(IN_NOTE, mine) == ["a locked note"]
    c.locks.lock()
    with pytest.raises(LockedError, match="unlock first"):
        c.pictures.remove(IN_NOTE, mine)
    c.locks.unlock(PW)
    c.notes.update(other, {"body": "gone"}, force_snapshot=True)
    # the other note's history still has it
    assert c.pictures.remove(IN_NOTE, mine) == ["a locked note"]
    c.notes.delete(other)
    assert c.pictures.remove(IN_NOTE, mine) != []
    assert left(c.settings, "note-files") == 1


def test_a_locked_note_s_original_is_removed_encrypted_file_and_all(container: Container) -> None:
    c = container
    c.locks.setup(PW)
    mine = c.notes.create(title="Mine", body="x", locked=True).id
    c.notes.save_attachment(ORIGINAL, mine)
    c.notes.update(mine, {"body": LINK}, force_snapshot=True)
    c.notes.update(mine, {"body": "marked up"}, force_snapshot=True)
    assert c.pictures.remove(IN_NOTE, mine) == []
    assert left(c.settings, "note-files") == 0


def test_the_endpoint(client: TestClient) -> None:
    client.post("/api/notes/attachments", content=ORIGINAL)
    body = {"where": "notes", "name": NAME, "owner_id": "x"}
    r = client.post("/api/pictures/remove-original", json=body)
    assert r.json() == {"removed": True, "used_by": []}
    assert client.get(f"/api/notes/files/{NAME}").status_code == 404
    bad = client.post("/api/pictures/remove-original", json={**body, "name": "../x.png"})
    assert bad.status_code == 422
