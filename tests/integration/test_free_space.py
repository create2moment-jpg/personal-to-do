"""B-093 "Free up space": only what nothing uses any more, only when asked for."""

from __future__ import annotations

import hashlib
import multiprocessing
import os
import signal
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.application.pictures import ARRIVING_FOR
from ppos.bootstrap import Container, build_container
from ppos.domain.pictures import Picture
from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock
from ppos.shared.errors import LockedError, ValidationError

PW = "correct horse"


def png(word: str) -> bytes:
    return b"\x89PNG\r\n\x1a\n" + hashlib.sha256(word.encode()).digest() * 40


def name_of(word: str) -> str:
    return hashlib.sha256(png(word)).hexdigest() + ".png"


def link(word: str) -> str:
    return f"![x](/api/notes/files/{name_of(word)})"


def age(settings: Settings) -> None:
    """As if everything had been uploaded more than an hour ago."""
    for folder in ("note-files", "boards"):
        for path in (settings.local_data_dir / folder).rglob("*"):
            if path.is_file():
                when = path.stat().st_mtime - ARRIVING_FOR - 1
                os.utime(path, (when, when))


def listed(c: Container) -> set[str]:
    return {u.name for u in c.free_space.look().unused}


def files(settings: Settings) -> int:
    base = settings.local_data_dir
    return sum(p.is_file() for f in ("note-files", "boards") for p in (base / f).rglob("*"))


def orphan(c: Container, word: str) -> tuple[str, str, bool]:
    c.notes.save_attachment(png(word))
    age(c.settings)
    return ("note-files", name_of(word), False)


def item(c: Container, board: str, ident: str, kind: str, text: str) -> None:
    new = {"id": ident, "kind": kind, "text": text, "x": 0, "y": 0, "w": 90, "h": 90}
    c.boards.apply_changes(board, [new], [])


def test_whatever_still_has_it_keeps_it(container: Container, clock: FixedClock) -> None:
    c = container
    words = ["open", "version", "trash", "board", "gone-item", "sticky", "orphan"]
    for w in words:
        c.notes.save_attachment(png(w))
    c.notes.create(title="N", body=link("open"))
    n = c.notes.create(title="V", body=link("version")).id
    c.notes.update(n, {"body": "taken out"}, force_snapshot=True)
    c.notes.delete(c.notes.create(title="T", body=link("trash")).id)
    for w in ("board", "gone-item"):
        c.boards.save_image(c.boards.create(title=w).id, png(w))
    b = c.boards.create(title="B").id
    item(c, b, "i", "image", name_of("board"))
    item(c, b, "j", "image", name_of("gone-item"))
    item(c, b, "s", "sticky", f"see /api/notes/files/{name_of('sticky')}")
    clock.advance(hours=2)  # so that the board keeps a version before the change
    c.boards.apply_changes(b, [], ["j", "s"])  # only an earlier version of the board has them
    age(c.settings)
    assert listed(c) == {name_of("orphan")}


def test_an_upload_of_the_last_hour_is_not_listed(container: Container) -> None:
    c = container
    c.notes.save_attachment(png("new"))
    look = c.free_space.look()
    assert (look.unused, look.recent) == ([], 1)
    removed, _, kept = c.free_space.remove([("note-files", name_of("new"), False)])
    assert removed == 0 and kept[0].why and files(c.settings) == 1
    age(c.settings)
    assert listed(c) == {name_of("new")}


def test_removing_takes_the_file_and_the_words_read_from_it(container: Container) -> None:
    c = container
    reader = c.picture_text
    reader._read, reader.available = lambda _data: "a secret", lambda: True
    c.notes.save_attachment(png("x"))
    n = c.notes.create(title="N", body=link("x")).id
    reader.read(Picture("note-files", name_of("x")))
    c.notes.delete(n)
    c.notes.purge_deleted(n)
    age(c.settings)
    one = ("note-files", name_of("x"), False)
    removed, freed, kept = c.free_space.remove([one, one])
    assert (removed, freed, kept) == (1, len(png("x")), [])
    assert files(c.settings) == 0
    with c.uow.read() as uow:
        assert uow.picture_text.texts() == {}
    assert c.free_space.remove([one]) == (0, 0, [])  # another window asked too


def test_used_again_between_the_list_and_the_click_it_stays_and_is_named(
    container: Container,
) -> None:
    c = container
    again, other = orphan(c, "again"), orphan(c, "other")
    assert listed(c) == {name_of("again"), name_of("other")}
    c.notes.create(title="Pasted", body=link("again"))
    removed, _, kept = c.free_space.remove([again, other])
    assert removed == 1
    why = ["an earlier version of the note “Pasted”", "the note “Pasted”"]
    assert [(k.name, k.why) for k in kept] == [(name_of("again"), why)]


def test_only_stored_files_can_be_named(container: Container) -> None:
    for bad in (
        ("documents", "a" * 64 + ".pdf", False),
        ("note-files", "../../db/ppos.sqlite3", False),
        ("note-files", "a" * 64 + ".png", True),
    ):
        with pytest.raises(ValidationError):
            container.free_space.remove([bad])


def test_with_something_locked_and_the_lock_closed_nothing_is_said(container: Container) -> None:
    c = container
    one = orphan(c, "orphan")
    c.locks.setup(PW)
    c.notes.create(title="S", body="secret", locked=True)
    c.locks.lock()
    look = c.free_space.look()
    assert (look.closed, look.unused) == (True, [])
    with pytest.raises(LockedError):
        c.free_space.remove([one])
    assert files(c.settings) == 1
    c.locks.unlock(PW)
    assert listed(c) == {name_of("orphan")}


def test_locked_notes_and_boards_keep_theirs_and_dead_encrypted_files_go(
    container: Container,
) -> None:
    c = container
    c.locks.setup(PW)
    n = c.notes.create(title="S", body="x", locked=True).id
    for w in ("mine", "bare", "dead"):
        c.notes.save_attachment(png(w), n)
    c.notes.update(n, {"body": link("dead")}, force_snapshot=True)
    gone = c.notes.create(title="G", body=link("dead"), locked=True).id
    c.notes.update(n, {"body": link("mine") + "\n" + name_of("bare")}, force_snapshot=True)
    c.notes.delete(gone)
    c.notes.purge_deleted(gone)
    b = c.boards.create(title="B").id
    c.boards.lock(b)
    c.boards.save_image(b, png("on-board"))
    with c.uow.read() as uow:
        assert uow.boards.get(b).locked  # type: ignore[union-attr]
    item(c, b, "i", "image", name_of("on-board"))
    item(c, b, "s", "sticky", link("sticky"))
    c.notes.save_attachment(png("sticky"), n)
    c.boards.save_image(b, png("unused-on-board"))
    age(c.settings)
    found = c.free_space.look().unused
    # "dead" is in the history of note n, so it stays; only the board's unused upload goes
    assert [(u.folder, u.sealed) for u in found] == [("boards", True)]
    removed, _, kept = c.free_space.remove([(u.folder, u.name, u.sealed) for u in found])
    assert (removed, kept, files(c.settings)) == (1, [], 5)


def _held(
    c: Container, first: Callable[[], object], second: Callable[[], object], at: str = "delete"
) -> None:
    """Start ``first``, stop it in the middle of its work, start ``second``: it has to wait."""
    store = c.pictures._stores["note-files"]
    inside, go = threading.Event(), threading.Event()
    real = getattr(store, at)

    def held(*args: object) -> None:
        inside.set()
        go.wait(10)
        real(*args)

    setattr(store, at, held)
    a, b = threading.Thread(target=first), threading.Thread(target=second)
    a.start()
    assert inside.wait(10)
    b.start()
    time.sleep(0.2)
    assert b.is_alive()
    go.set()
    a.join(10)
    b.join(10)
    setattr(store, at, real)


@pytest.mark.parametrize("first", ["upload", "removal"])
def test_an_upload_while_removing_is_not_lost(container: Container, first: str) -> None:
    c = container
    one = orphan(c, "x")
    done: list[tuple[int, int, object]] = []
    upload = lambda: c.notes.save_attachment(png("x"))  # noqa: E731
    removal = lambda: done.append(c.free_space.remove([one]))  # noqa: E731
    if first == "upload":
        _held(c, upload, removal, at="set_modified")
        assert done[0][0] == 0
    else:
        _held(c, removal, upload)
        assert done[0][0] == 1
    assert c.notes.attachment(name_of("x"))[0] == png("x")


@pytest.mark.parametrize("how", ["paste", "undo", "restore-from-trash"])
def test_a_save_while_removing_waits_and_nothing_used_is_removed(
    container: Container, how: str
) -> None:
    c = container
    x, y = orphan(c, "x"), orphan(c, "y")
    n = c.notes.create(title="N", body="start").id
    t = c.notes.create(title="T", body=link("y")).id
    c.notes.update(n, {"body": "start " + link("y")}, force_snapshot=True)
    c.notes.update(n, {"body": "start"}, force_snapshot=True)
    c.notes.delete(t)
    saves = {
        "paste": lambda: c.notes.update(n, {"body": link("y")}),
        "undo": lambda: c.notes.update(n, {"body": "start " + link("y")}),
        "restore-from-trash": lambda: c.notes.restore_deleted(t),
    }
    done: list[tuple[int, int, object]] = []
    _held(c, lambda: done.append(c.free_space.remove([x, y])), saves[how])
    assert done[0][0] == 1  # y: versions and the trash had it all along
    assert c.notes.attachment(name_of("y"))[0] == png("y")


def test_two_removals_at_once(container: Container) -> None:
    c = container
    one = orphan(c, "x")
    done: list[tuple[int, int, object]] = []
    removal = lambda: done.append(c.free_space.remove([one]))  # noqa: E731
    _held(c, removal, removal)
    assert sorted(r[0] for r in done) == [0, 1]


def _killed(data_dir: str) -> None:
    """In a process of its own: die between two removals."""
    c = build_container(Settings(local_data_dir=Path(data_dir), log_level="WARNING"))
    store = c.pictures._stores["note-files"]
    real = store.delete

    def once(rel: str) -> None:
        real(rel)
        os.kill(os.getpid(), signal.SIGKILL)

    store.delete = once  # type: ignore[method-assign]
    c.free_space.remove([(u.folder, u.name, u.sealed) for u in c.free_space.look().unused])


@pytest.mark.skipif(sys.platform == "win32", reason="needs SIGKILL")
def test_killed_in_the_middle_the_rest_is_listed_again(settings: Settings) -> None:
    c = build_container(settings)
    for w in ("a", "b", "c"):
        orphan(c, w)
    used = c.notes.create(title="U", body="x").id
    c.notes.save_attachment(png("used"), used)
    c.notes.update(used, {"body": link("used")})
    age(settings)
    child = multiprocessing.get_context("spawn").Process(
        target=_killed, args=(str(settings.local_data_dir),)
    )
    child.start()
    child.join(60)
    assert child.exitcode == -signal.SIGKILL
    again = build_container(settings)
    left = again.free_space.look().unused
    assert len(left) == 2
    assert again.free_space.remove([(u.folder, u.name, u.sealed) for u in left])[0] == 2
    assert again.notes.attachment(name_of("used"))[0] == png("used")
    assert files(settings) == 1


def test_over_the_api(client: TestClient, settings: Settings) -> None:
    client.post("/api/notes/attachments", content=png("x"))
    age(settings)
    look = client.get("/api/storage/unused").json()
    assert [i["name"] for i in look["items"]] == [name_of("x")] and not look["closed"]
    space = client.get("/api/storage").json()
    assert space["pictures"] == len(png("x")) and space["database"] > 0
    one = {k: look["items"][0][k] for k in ("folder", "name", "sealed")}
    r = client.post("/api/storage/remove", json={"items": [one]})
    assert r.json() == {"removed": 1, "bytes": len(png("x")), "kept": []}
    assert r.headers["clear-site-data"] == '"cache"'
    assert client.post("/api/storage/remove", json={"items": []}).status_code == 422
