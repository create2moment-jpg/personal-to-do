"""B-131: the original of a marked-up picture is deleted only when nothing else uses it."""

from __future__ import annotations

import hashlib
import os
import threading
import time

import pytest
from fastapi.testclient import TestClient

from ppos.application.pictures import ARRIVING_FOR, JUST_ADDED
from ppos.bootstrap import Container
from ppos.domain.pictures import Picture
from ppos.infrastructure.config import Settings
from ppos.shared.errors import LockedError, NotFoundError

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
    note = c.notes.create(title="Mine", body="x").id
    c.notes.save_attachment(ORIGINAL, note)
    c.notes.update(note, {"body": LINK}, force_snapshot=True)
    assert c.pictures.remove(IN_NOTE, note) == ["this note"]
    c.notes.update(note, {"body": "marked up"}, force_snapshot=True)  # the old text is history
    assert c.pictures.remove(IN_NOTE, note) == []
    assert left(c.settings, "note-files") == 0
    assert c.pictures.remove(IN_NOTE, note) == []  # asked again: nothing to do, no error


def test_anything_else_that_uses_it_keeps_it(container: Container) -> None:
    c = container
    note = c.notes.create(title="Mine", body=LINK).id
    other = c.notes.create(title="Other", body=LINK).id
    c.notes.save_attachment(ORIGINAL, note)
    c.notes.update(note, {"body": "marked up"}, force_snapshot=True)
    used = c.pictures.remove(IN_NOTE, note)
    assert used == ["an earlier version of the note “Other”", "the note “Other”"]
    c.notes.delete(other)
    assert c.pictures.remove(IN_NOTE, note) == ["a deleted note (in the trash)"]
    assert left(c.settings, "note-files") == 1


def test_a_board_s_original_and_another_board(container: Container) -> None:
    c = container
    c.boards.save_image(c.boards.create(title="A").id, ORIGINAL)
    mine, other = c.boards.create(title="B").id, c.boards.create(title="C").id
    c.boards.save_image(mine, ORIGINAL)
    aged(c, ON_BOARD)
    on_board(c, mine, "i1")
    on_board(c, mine, "i2")
    on_board(c, other, "i3")
    assert c.pictures.remove(ON_BOARD, mine) == ["the board “C”", "this board"]
    c.boards.apply_changes(other, [], ["i3"])
    c.boards.apply_changes(mine, [], ["i2"])
    on_board(c, mine, "i1", "0" * 64 + ".png")  # replaced by the marked-up one
    used = c.pictures.remove(ON_BOARD, mine)
    assert "this board" not in used


def test_locked_things_are_looked_into_and_need_the_lock_open(container: Container) -> None:
    c = container
    c.locks.setup(PW)
    mine = c.notes.create(title="Mine", body=LINK).id
    other = c.notes.create(title="Secret", body=LINK).id
    c.notes.save_attachment(ORIGINAL, mine)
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
    note = client.post("/api/notes", json={"title": "N", "body": "x"}).json()["id"]
    client.post(f"/api/notes/attachments?note_id={note}", content=ORIGINAL)
    stranger = {"where": "notes", "name": NAME, "owner_id": "x"}
    assert client.post("/api/pictures/remove-original", json=stranger).status_code == 404
    body = {"where": "notes", "name": NAME, "owner_id": note}
    r = client.post("/api/pictures/remove-original", json=body)
    assert r.json() == {"removed": True, "used_by": []}
    assert client.get(f"/api/notes/files/{NAME}").status_code == 404
    bad = client.post("/api/pictures/remove-original", json={**body, "name": "../x.png"})
    assert bad.status_code == 422


def aged(c: Container, p: Picture, by: float = ARRIVING_FOR + 1) -> None:
    for path in (c.settings.local_data_dir / p.folder).rglob("*"):
        if path.is_file():
            when = path.stat().st_mtime - by
            os.utime(path, (when, when))


def marked_up(c: Container) -> str:
    """A note that had the picture and shows another one now."""
    note = c.notes.create(title="Mine", body="x").id
    c.notes.save_attachment(ORIGINAL, note)
    c.notes.update(note, {"body": LINK}, force_snapshot=True)
    c.notes.update(note, {"body": "marked up"}, force_snapshot=True)
    return note


def test_pasted_again_and_not_saved_yet_is_a_use(container: Container) -> None:
    c = container
    mine = marked_up(c)
    other = c.notes.create(title="Other", body="x").id
    c.notes.save_attachment(ORIGINAL, other)  # nothing is written: the file is there
    assert c.pictures.remove(IN_NOTE, mine) == [JUST_ADDED]
    aged(c, IN_NOTE)
    assert c.pictures.remove(IN_NOTE, mine) == []


def test_after_a_restart_a_fresh_file_is_a_use(container: Container) -> None:
    c = container
    mine = marked_up(c)
    c.pictures._arriving.clear()  # as after a restart
    assert c.pictures.remove(IN_NOTE, mine) == [JUST_ADDED]
    c.notes.save_attachment(ORIGINAL, mine)  # one's own paste does not hide the earlier one
    assert c.pictures.remove(IN_NOTE, mine) == [JUST_ADDED]
    aged(c, IN_NOTE)
    c.pictures._arriving.clear()
    assert c.pictures.remove(IN_NOTE, mine) == []


def test_a_note_made_after_its_upload_claims_it(container: Container) -> None:
    c = container
    c.notes.save_attachment(ORIGINAL, upload="page-name-1")
    mine = c.notes.create(title="Picture", body=LINK).id
    c.notes.update(mine, {"body": "marked up"}, force_snapshot=True)
    assert c.pictures.remove(IN_NOTE, mine) == [JUST_ADDED]
    c.pictures.claim("page-name-1", mine)
    assert c.pictures.remove(IN_NOTE, mine) == []


def test_a_locked_picture_pasted_again_is_a_use(container: Container) -> None:
    c = container
    c.locks.setup(PW)
    mine = c.notes.create(title="Mine", body="x", locked=True).id
    other = c.notes.create(title="Other", body="x", locked=True).id
    c.notes.save_attachment(ORIGINAL, mine)
    c.notes.update(mine, {"body": LINK}, force_snapshot=True)
    c.notes.update(mine, {"body": "marked up"}, force_snapshot=True)
    aged(c, IN_NOTE)
    c.notes.save_attachment(ORIGINAL, other)
    assert c.pictures.remove(IN_NOTE, mine) == [JUST_ADDED]
    assert left(c.settings, "note-files") == 1


@pytest.mark.parametrize("first", ["upload", "removal"])
def test_upload_and_removal_at_once_lose_nothing(container: Container, first: str) -> None:
    c = container
    mine = marked_up(c)
    other = c.notes.create(title="Other", body="x").id
    aged(c, IN_NOTE)
    c.pictures._arriving.clear()
    store = c.pictures._stores["note-files"]
    inside, go = threading.Event(), threading.Event()
    step = "set_modified" if first == "upload" else "delete"
    real = getattr(store, step)

    def held(*args: object) -> None:
        inside.set()  # the first one is in the middle of its work, holding the lock
        go.wait(10)
        real(*args)

    setattr(store, step, held)
    removed: list[list[str]] = []
    upload = threading.Thread(target=lambda: c.notes.save_attachment(ORIGINAL, other))
    removal = threading.Thread(target=lambda: removed.append(c.pictures.remove(IN_NOTE, mine)))
    a, b = (upload, removal) if first == "upload" else (removal, upload)
    a.start()
    assert inside.wait(10)
    b.start()
    time.sleep(0.2)
    assert b.is_alive()  # it waits
    go.set()
    a.join(10)
    b.join(10)
    setattr(store, step, real)
    assert removed == ([[JUST_ADDED]] if first == "upload" else [[]])
    assert c.notes.attachment(NAME)[0] == ORIGINAL  # what was uploaded is there


def test_words_read_from_it_are_no_use_and_go_with_it(container: Container) -> None:
    c = container
    reader = c.picture_text
    reader._read, reader.available = lambda _data: "a secret", lambda: True
    mine = c.notes.create(title="Mine", body="x").id
    c.notes.save_attachment(ORIGINAL, mine)
    c.notes.update(mine, {"body": LINK}, force_snapshot=True)
    assert reader.read(IN_NOTE) == 2
    assert [h.entity_id for h in reader.find("secret")] == [mine]
    aged(c, IN_NOTE)
    c.pictures._arriving.clear()
    c.notes.update(mine, {"body": "marked up"}, force_snapshot=True)
    assert c.pictures.remove(IN_NOTE, mine) == []
    with c.uow.read() as uow:
        assert IN_NOTE not in uow.picture_text.texts()
    assert reader.find("secret") == []
    # a link to a file that is gone (an old version restored): no words, no failure, no loop
    c.settings_service.update({"picture_text": True})
    c.notes.update(mine, {"body": LINK}, force_snapshot=True)
    reader.step()
    assert reader.step() is False
    assert reader.find("secret") == []


def test_only_the_owner_that_had_it_may_remove_it(container: Container) -> None:
    c = container
    marked_up(c)
    stranger = c.notes.create(title="Stranger", body="x").id
    for owner in (stranger, "nothing-here"):
        with pytest.raises(NotFoundError):
            c.pictures.remove(IN_NOTE, owner)


def test_a_chip_to_it_is_a_use_and_files_that_are_no_pictures_are_not_removed(
    client: TestClient,
) -> None:
    note = client.post("/api/notes", json={"title": "N", "body": "x"}).json()["id"]
    client.post(f"/api/notes/attachments?note_id={note}", content=ORIGINAL)
    chip = {"title": "Chips", "body": f'[shot.png](/api/notes/files/{NAME} "1 KB")'}
    client.post("/api/notes", json=chip)
    body = {"where": "notes", "name": NAME, "owner_id": note}
    r = client.post("/api/pictures/remove-original", json=body)
    used = ["an earlier version of the note “Chips”", "the note “Chips”"]
    assert r.json() == {"removed": False, "used_by": used}
    file = {**body, "name": "0" * 64 + ".pdf"}
    assert client.post("/api/pictures/remove-original", json=file).status_code == 422


def test_an_upload_for_a_locked_note_is_never_written_in_the_open(container: Container) -> None:
    c = container
    c.locks.setup(PW)
    mine = c.notes.create(title="Mine", body="x", locked=True).id
    store = c.pictures._stores["note-files"]
    real, wrote = store.write_checked, []
    store.write_checked = lambda rel, data: (wrote.append(rel), real(rel, data))  # type: ignore[method-assign]
    c.notes.save_attachment(ORIGINAL, mine)
    c.notes.save_file("shot.png", ORIGINAL, mine)
    assert wrote and all(rel.endswith(".enc") for rel in wrote)
