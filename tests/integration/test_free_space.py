"""B-093 "Free up space": only what nothing uses any more, only when asked for."""

from __future__ import annotations

import hashlib
import json
import multiprocessing
import os
import signal
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application import free_space
from ppos.bootstrap import Container, build_container
from ppos.domain.locks import SEALED_PREFIX
from ppos.domain.pictures import Picture, Seen, names_in
from ppos.infrastructure.backup import (
    PREVIOUS_MARKER,
    AutoBackup,
    create_backup,
    put_back_previous_copy,
    restore_backup,
    restore_into_running_app,
)
from ppos.infrastructure.config import Settings
from ppos.infrastructure.unused_record import RECORD, UnusedRecord
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError, LockedError, ValidationError
from ppos_api import unused_look
from ppos_api.maintenance import Maintenance

PW = "correct horse"


def png(word: str) -> bytes:
    return b"\x89PNG\r\n\x1a\n" + hashlib.sha256(word.encode()).digest() * 40


def name_of(word: str) -> str:
    return hashlib.sha256(png(word)).hexdigest() + ".png"


def link(word: str) -> str:
    return f"![x](/api/notes/files/{name_of(word)})"


DAY = 25 * 3600


def record(settings: Settings) -> Path:
    return settings.local_data_dir / "config" / "unused-since.json"


def age_files(settings: Settings) -> None:
    for folder in ("note-files", "boards"):
        for path in (settings.local_data_dir / folder).rglob("*"):
            if path.is_file():
                when = path.stat().st_mtime - DAY
                os.utime(path, (when, when))


def age(settings: Settings) -> None:
    """As if a day had gone by: for the files and for the record of what is unused."""
    age_files(settings)
    if record(settings).exists():
        held = json.loads(record(settings).read_text())
        held["looked"] -= DAY
        held["seen"] = {k: [a - DAY, run, mono - DAY] for k, (a, run, mono) in held["seen"].items()}
        record(settings).write_text(json.dumps(held))


def later(c: Container) -> None:
    """A look, and a day after it."""
    c.free_space.look()
    age(c.settings)


def listed(c: Container) -> set[str]:
    return {u.name for u in c.free_space.look().unused}


def files(settings: Settings) -> int:
    base = settings.local_data_dir
    return sum(p.is_file() for f in ("note-files", "boards") for p in (base / f).rglob("*"))


def orphan(c: Container, word: str) -> tuple[str, str, bool]:
    c.notes.save_attachment(png(word))
    later(c)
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
    later(c)
    assert listed(c) == {name_of("orphan")}


def test_an_upload_of_the_last_hour_is_not_listed(container: Container) -> None:
    c = container
    c.notes.save_attachment(png("new"))
    look = c.free_space.look()
    assert (look.unused, look.waiting) == ([], 1)
    removed, _, kept = c.free_space.remove([("note-files", name_of("new"), False)])
    assert removed == 0 and kept[0].why and files(c.settings) == 1
    later(c)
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
    later(c)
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
    later(c)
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

    def held(*args: object) -> object:
        inside.set()
        go.wait(10)
        return real(*args)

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

    def once(rel: str, *how: Any) -> None:
        real(rel, *how)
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
    later(c)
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
    client.get("/api/storage/unused")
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


def _scratch_pad(c: Container) -> Callable[[str], object]:
    pad = c.scratch.create()[0].id
    return lambda text: c.scratch.update(pad, body=text, expected_rev=c.scratch.get(pad).rev)


def _task(c: Container) -> Callable[[str], object]:
    task = c.tasks.create("T").id
    return lambda text: c.tasks.update(task, {"description": text})


def _note(c: Container) -> Callable[[str], object]:
    note = c.notes.create(title="N", body="start").id
    return lambda text: c.notes.update(note, {"body": text or "start"})


def _locked_note(c: Container) -> Callable[[str], object]:
    c.locks.setup(PW)
    note = c.notes.create(title="S", body="start", locked=True).id
    return lambda text: c.notes.update(note, {"body": text or "start"})


def _sticky(c: Container) -> Callable[[str], object]:
    board = c.boards.create(title="B").id
    item(c, board, "s", "sticky", "start")
    return lambda text: item(c, board, "s", "sticky", text or "start")


@pytest.mark.parametrize("where", [_scratch_pad, _task, _note, _locked_note, _sticky])
def test_taken_out_is_offered_only_a_day_after_a_look_found_it_unused(
    settings: Settings, where: Callable[[Container], Callable[[str], object]]
) -> None:
    c = build_container(settings)
    write = where(c)
    one = ("note-files", name_of("x"), False)
    c.notes.save_attachment(png("x"))
    write(link("x"))
    age(settings)
    assert listed(c) == set()  # in use: not written down
    write("")
    again = build_container(settings)  # a restart in between
    if again.locks.status()["configured"]:
        again.locks.unlock(PW)
    look = again.free_space.look()
    assert (look.unused, look.waiting) == ([], 1)
    assert again.free_space.remove([one])[0] == 0 and files(settings) == 1
    third = build_container(settings)  # and between the two looks
    if third.locks.status()["configured"]:
        third.locks.unlock(PW)
    age(settings)
    assert len(listed(third)) == 1


@pytest.mark.parametrize("locked", [False, True])
def test_a_note_deleted_for_good_waits_a_day_too(container: Container, locked: bool) -> None:
    c = container
    if locked:
        c.locks.setup(PW)
    n = c.notes.create(title="N", body="x", locked=locked).id
    c.notes.save_attachment(png("x"), n)
    c.notes.update(n, {"body": link("x")}, force_snapshot=True)
    c.notes.delete(n)
    age(c.settings)
    assert listed(c) == set()
    c.notes.purge_deleted(n)
    look = c.free_space.look()
    assert (look.unused, look.waiting) == ([], 1)
    later(c)
    assert len(listed(c)) == 1


def test_used_again_at_a_look_it_is_struck_from_the_record(container: Container) -> None:
    c = container
    orphan(c, "x")
    n = c.notes.create(title="N", body="start").id
    c.notes.update(n, {"body": link("x")})
    assert listed(c) == set() and name_of("x") not in record(c.settings).read_text()
    c.notes.update(n, {"body": "start"})
    age(c.settings)
    assert listed(c) == set()  # counted anew from this look


def test_a_file_written_again_after_it_was_seen_waits_anew(container: Container) -> None:
    c = container
    one = orphan(c, "x")
    assert c.free_space.remove([one])[0] == 1
    c.notes.save_attachment(png("x"))
    path = next(p for p in (c.settings.local_data_dir / "note-files").rglob("*.png"))
    os.utime(path, (time.time() - 2 * 3600,) * 2)
    look = c.free_space.look()
    assert (look.unused, look.waiting) == ([], 1)


def test_with_the_lock_closed_the_record_is_left_alone(container: Container) -> None:
    c = container
    orphan(c, "x")
    c.locks.setup(PW)
    c.notes.create(title="S", body="secret", locked=True)
    c.locks.lock()
    before = record(c.settings).read_bytes()
    assert c.free_space.look().closed and not c.free_space.look_if_due()
    assert record(c.settings).read_bytes() == before
    c.locks.unlock(PW)
    assert listed(c) == {name_of("x")}


def test_a_clock_that_jumps(container: Container, monkeypatch: pytest.MonkeyPatch) -> None:
    c = container
    one = orphan(c, "x")
    assert listed(c) == {name_of("x")}
    real = time.time
    monkeypatch.setattr(free_space.time, "time", lambda: real() - 30 * 86400)  # back
    assert listed(c) == set() and c.free_space.remove([one])[0] == 0
    monkeypatch.setattr(free_space.time, "time", real)
    assert listed(c) == set()  # what was written down then is older than the file: anew


def test_a_clock_that_jumps_ahead_is_no_day(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    c = build_container(settings)
    one = ("note-files", name_of("x"), False)
    c.notes.save_attachment(png("x"))
    age_files(settings)
    assert listed(c) == set()  # the first look
    real = time.time
    # a day and a half: further ahead and the looks are too far apart to count at all
    monkeypatch.setattr(free_space.time, "time", lambda: real() + 36 * 3600)
    assert listed(c) == set() and c.free_space.remove([one])[0] == 0 and files(settings) == 1
    ran = time.monotonic  # the app really running for some hours
    monkeypatch.setattr(free_space.time, "monotonic", lambda: ran() + 5 * 3600)
    assert listed(c) == {name_of("x")}
    monkeypatch.setattr(free_space.time, "monotonic", ran)
    assert listed(build_container(settings)) == {name_of("x")}  # or another run of the app


@pytest.mark.parametrize(
    "damage",
    [
        "",
        "{",
        "[]",
        "null",
        '{"version": 2, "looked": 1, "seen": {}}',
        '{"version": 1, "looked": 1, "seen": {"../x": 1}}',
        '{"version": 1, "looked": 1, "seen": []}',
        '{"version": 1, "looked": "x", "seen": {}}',
        "[" * 100_000,
    ],
)
def test_a_damaged_record_starts_again_and_offers_nothing(
    container: Container, damage: str
) -> None:
    c = container
    one = orphan(c, "x")
    record(c.settings).write_text(damage)
    assert c.free_space.remove([one])[0] == 0
    look = c.free_space.look()
    assert (look.unused, look.waiting) == ([], 1)
    later(c)
    assert listed(c) == {name_of("x")}


def test_the_look_the_app_takes_by_itself(container: Container) -> None:
    c = container
    c.notes.save_attachment(png("x"))
    age(c.settings)
    maintenance = Maintenance(c.settings.local_data_dir)
    backup = AutoBackup(c.settings)
    maintenance.begin_write()
    assert not unused_look.step(c.free_space, maintenance, backup)  # somebody is saving
    maintenance.end_write(request=False)
    assert unused_look.step(c.free_space, maintenance, backup)
    assert not unused_look.step(c.free_space, maintenance, backup)  # once a day
    age(c.settings)
    assert listed(c) == {name_of("x")}
    assert files(c.settings) == 1  # it removes nothing
    age(c.settings)
    assert unused_look.step(c.free_space, maintenance, backup)


def _restored(settings: Settings, how: str, archive: Path) -> None:
    if how == "terminal":
        restore_backup(settings, archive, force=True)
    elif how == "app":
        restore_into_running_app(settings, archive)
    else:  # back to what a restore moved aside
        aside = restore_backup(settings, archive, force=True)
        assert aside is not None
        build_container(settings).free_space.look()
        (aside / RECORD).parent.mkdir(exist_ok=True)
        (aside / RECORD).write_text(record(settings).read_text())
        (aside / PREVIOUS_MARKER).write_text("{}")
        put_back_previous_copy(settings, aside.name)


@pytest.mark.parametrize("how", ["terminal", "app", "put-back"])
@pytest.mark.parametrize("backed_up", ["with a record", "without one"])
def test_after_a_restore_the_day_starts_again(settings: Settings, how: str, backed_up: str) -> None:
    c = build_container(settings)
    c.notes.save_attachment(png("x"))
    age_files(settings)
    if backed_up == "with a record":
        later(c)
    archive = create_backup(settings).path
    later(c)
    assert listed(c) == {name_of("x")}
    _restored(settings, how, archive)
    assert not record(settings).exists()
    again = build_container(settings)
    assert listed(again) == set()
    age(settings)
    assert listed(again) == {name_of("x")}


def _strays(settings: Settings) -> list[Path]:
    base = settings.local_data_dir
    name = name_of("stray")
    other = "00" if name[:2] != "00" else "11"
    made = [
        base / "note-files" / "readme.txt",
        base / "note-files" / name[:2] / "notes.txt",
        base / "note-files" / other / name,  # not its own sub-folder
        base / "note-files" / name[:2] / (name + ".tmp"),
        base / "note-files" / name[:2] / name.replace(".png", ".part"),
        base / "note-files" / "locked" / name[:2] / "x.enc",
        base / "boards" / "locked" / other / (name[:64] + ".enc"),
    ]
    for path in made:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"mine")
    (base / "boards" / name[:2] / name).mkdir(parents=True)  # a folder with such a name
    return made


def test_only_stored_names_in_their_own_folder_are_listed_or_touched(
    container: Container,
) -> None:
    c = container
    one = orphan(c, "x")
    strays = _strays(c.settings)
    later(c)
    assert [(u.folder, u.name) for u in c.free_space.look().unused] == [one[:2]]
    for bad in (name_of("stray")[:64] + ".part", name_of("stray")[:64] + ".tmp"):
        with pytest.raises(ValidationError):
            c.free_space.remove([("note-files", bad, False)])
    gone = c.free_space.remove([one, ("boards", name_of("stray"), False)])
    assert (gone[0], gone[2]) == (1, [])
    assert all(p.read_bytes() == b"mine" for p in strays)


def test_only_what_really_went_is_counted(container: Container) -> None:
    c = container
    one = orphan(c, "x")
    store = c.pictures._stores["note-files"]
    real = store.delete

    def vanished(rel: str, *how: Any) -> bool:
        store.path(rel).unlink()  # something else removed it first
        return real(rel, *how)

    store.delete = vanished  # type: ignore[method-assign]
    assert c.free_space.remove([one])[:2] == (0, 0)


def test_a_file_that_cannot_be_deleted_does_not_stop_the_others(container: Container) -> None:
    c = container
    items = [orphan(c, w) for w in ("a", "b", "c")]
    store = c.pictures._stores["note-files"]
    real = store.delete

    def stuck(rel: str, *how: Any) -> bool:
        if name_of("b") in rel:
            raise PermissionError(13, "Permission denied")
        return real(rel, *how)

    store.delete = stuck  # type: ignore[method-assign]
    removed, freed, kept = c.free_space.remove(items)
    assert (removed, freed, files(c.settings)) == (2, 2 * len(png("a")), 1)
    assert [(k.name, k.why) for k in kept] == [
        (name_of("b"), ["it could not be deleted: Permission denied"])
    ]


@pytest.mark.parametrize("escaped", ["slash", "upper"])
def test_an_escaped_or_capital_address_is_a_use(container: Container, escaped: str) -> None:
    c = container
    orphan(c, "x")
    name = name_of("x")
    text = name.replace(".", "\\.") if escaped == "slash" else name.upper()
    c.notes.create(title="N", body=f"![x](/api/notes/files/{text})")
    later(c)
    assert listed(c) == set()


@pytest.mark.parametrize("locked", [False, True])
def test_an_escaped_address_in_the_trash_is_a_use(container: Container, locked: bool) -> None:
    """The trash keeps a note as JSON, which writes every backslash twice."""
    c = container
    orphan(c, "x")
    text = name_of("x").replace(".", "\\.")
    if locked:
        c.locks.setup(PW)
    body = f"![x](/api/notes/files/{text})"
    c.notes.delete(c.notes.create(title="N", body=body, locked=locked).id)
    later(c)
    assert listed(c) == set()


def test_a_name_behind_a_nul_sign_is_a_use(container: Container) -> None:
    """SQLite's own length() and lower() end at the first one."""
    c = container
    for w in ("x", "secret"):
        c.notes.save_attachment(png(w))
    c.locks.setup(PW)
    c.notes.create(title="N", body="a\x00 " + link("x") + " " + link("secret"))
    later(c)
    assert listed(c) == set()
    c.notes.create(title="S", body=link("secret"), locked=True)
    with c.uow() as uow:
        assert Picture("note-files", name_of("secret")) in uow.pictures.used_openly()


def test_a_name_is_found_behind_any_number_of_backslashes() -> None:
    stem = "ab" * 32
    for text in (json.dumps(json.dumps(f"{stem}\\.png")), stem + "\\" * 9 + ".PNG"):
        assert names_in(text) == {f"{stem}.png"}
    assert names_in("\\" * 5000 + ".png") == set()


def _many(c: Container, count: int) -> list[tuple[str, str, bool]]:
    for i in range(count):
        c.notes.save_attachment(png(f"m{i}"))
    later(c)
    return [("note-files", name_of(f"m{i}"), False) for i in range(count)]


def test_a_save_need_not_wait_for_the_whole_removal(container: Container) -> None:
    c = container
    items = _many(c, 600)
    note = c.notes.create(title="N", body="start").id
    store = c.pictures._stores["note-files"]
    real, started, left = store.delete, threading.Event(), []

    def slow(rel: str, *how: Any) -> bool:
        started.set()
        time.sleep(0.003)
        return real(rel, *how)

    def save() -> None:
        started.wait(10)
        began = time.monotonic()
        c.notes.update(note, {"body": link("m599")})  # not reached yet: it stays
        left.append((time.monotonic() - began, files(c.settings)))

    store.delete = slow  # type: ignore[method-assign]
    saver = threading.Thread(target=save)
    saver.start()
    began = time.monotonic()
    removed, _, kept = c.free_space.remove(items)
    whole = time.monotonic() - began
    saver.join(10)
    waited, still_there = left[0]
    assert waited < 0.75 * whole and still_there > 100
    assert (removed, [k.name for k in kept]) == (599, [name_of("m599")])


def test_nothing_is_unpacked_again_while_nothing_changes(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    c = container
    items = _many(c, 450)
    seen: list[int] = []
    real = c.pictures.mentioned
    monkeypatch.setattr(c.pictures, "mentioned", lambda *a: seen.append(1) or real(*a))
    assert c.free_space.remove(items)[0] == 450
    assert len(seen) == 1


def _killed_at(data_dir: str, step: int) -> None:
    """Die just before or after the ``step``-th file goes, in a process of its own."""
    c = build_container(Settings(local_data_dir=Path(data_dir), log_level="WARNING"))
    store = c.pictures._stores["note-files"]
    real, done = store.delete, [0]

    def counted(rel: str, *how: Any) -> bool:
        done[0] += 1
        if done[0] == step:
            os.kill(os.getpid(), signal.SIGKILL)
        went = real(rel, *how)
        if done[0] == -step:
            os.kill(os.getpid(), signal.SIGKILL)
        return went

    store.delete = counted  # type: ignore[method-assign]
    c.free_space.remove([(u.folder, u.name, u.sealed) for u in c.free_space.look().unused])


@pytest.mark.skipif(sys.platform == "win32", reason="needs SIGKILL")
@pytest.mark.parametrize("step", [1, -1, 201, -250])
def test_killed_at_any_step_nothing_used_is_gone_and_it_can_be_done_again(
    settings: Settings, step: int
) -> None:
    c = build_container(settings)
    _many(c, 250)
    c.notes.save_attachment(png("used"))
    c.notes.create(title="U", body=link("used"))
    later(c)
    child = multiprocessing.get_context("spawn").Process(
        target=_killed_at, args=(str(settings.local_data_dir), step)
    )
    child.start()
    child.join(60)
    assert child.exitcode == -signal.SIGKILL
    again = build_container(settings)
    left = again.free_space.look().unused
    assert again.free_space.remove([(u.folder, u.name, u.sealed) for u in left])[0] == len(left)
    assert again.notes.attachment(name_of("used"))[0] == png("used")
    assert files(settings) == 1


def test_a_restore_waits_for_a_removal_and_brings_everything_back(
    client: TestClient, settings: Settings
) -> None:
    client.post("/api/notes/attachments", content=png("x"))
    client.get("/api/storage/unused")
    age(settings)
    backup = create_backup(settings).path.name
    c = client.app.state.container  # type: ignore[attr-defined]
    store = c.pictures._stores["note-files"]
    inside, go = threading.Event(), threading.Event()
    real = store.delete

    def held(rel: str, *how: Any) -> bool:
        inside.set()
        go.wait(10)
        return real(rel, *how)

    store.delete = held
    one = {"folder": "note-files", "name": name_of("x"), "sealed": False}
    answers: list[int] = []
    removal = threading.Thread(
        target=lambda: answers.append(
            client.post("/api/storage/remove", json={"items": [one]}).status_code
        )
    )
    restore = threading.Thread(
        target=lambda: answers.append(
            client.post("/api/backup/restore", json={"name": backup, "confirm": True}).status_code
        )
    )
    removal.start()
    assert inside.wait(10)
    restore.start()
    time.sleep(0.3)
    assert restore.is_alive(), answers
    go.set()
    removal.join(30)
    restore.join(60)
    assert answers == [200, 200] and files(settings) == 1


def test_a_marked_up_original_can_still_be_removed_after_it_was_taken_out(
    container: Container,
) -> None:
    c = container
    c.notes.save_attachment(png("x"))
    n = c.notes.create(title="N", body="start").id
    c.notes.update(n, {"body": link("x")})
    age(c.settings)
    c.notes.update(n, {"body": "start"})  # the marked-up copy took its place
    assert c.pictures.remove(Picture("note-files", name_of("x")), n) == []
    assert files(c.settings) == 0


@pytest.mark.parametrize("why", ["the app was off", "the lock was closed"])
def test_after_two_days_without_a_look_every_file_waits_anew(
    container: Container, why: str
) -> None:
    c = container
    one = orphan(c, "x")
    if why == "the lock was closed":
        c.locks.setup(PW)
        c.notes.create(title="S", body="secret", locked=True)
    c.free_space.look()  # written down
    if why == "the lock was closed":
        c.locks.lock()
    age(c.settings)
    if why == "the lock was closed":
        assert not c.free_space.look_if_due()  # no look, though one is due
    age(c.settings)  # more than two days, in which it may have been used and taken out again
    if why == "the lock was closed":
        c.locks.unlock(PW)
    else:
        assert c.free_space.remove([one])[0] == 0  # nor through a list made before
    look = c.free_space.look()
    assert (look.unused, look.waiting) == ([], 1)
    later(c)
    assert listed(c) == {name_of("x")}


def test_a_killed_removal_has_its_line_in_the_log(settings: Settings) -> None:
    c = build_container(settings)
    _many(c, 3)
    child = multiprocessing.get_context("spawn").Process(
        target=_killed_at, args=(str(settings.local_data_dir), -1)
    )
    child.start()
    child.join(60)
    assert child.exitcode == -signal.SIGKILL and files(settings) == 2
    with build_container(settings).uow.read() as uow:
        lines = uow.conn.execute(  # type: ignore[attr-defined]
            "SELECT details FROM audit_log WHERE action = 'remove_unused'"
        ).fetchall()
    assert [json.loads(r[0]) for r in lines] == [{"count": 3}]


def test_something_locked_that_cannot_be_read_stops_the_look_quietly(
    container: Container, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    c = container
    one = orphan(c, "x")
    c.locks.setup(PW)
    n = c.notes.create(title="SECRETTITLE", body="secret", locked=True).id
    later(c)
    with c.uow() as uow:
        uow.conn.execute(  # type: ignore[attr-defined]
            "UPDATE notes SET body = ? WHERE id = ?", (SEALED_PREFIX + "AAAA" * 8, n)
        )
        uow.commit()
    caplog.clear()
    real = time.time
    monkeypatch.setattr(free_space.time, "time", lambda: real() + 2 * 3600)
    for _ in range(3):  # as the app asks every five minutes
        assert not c.free_space.look_if_due()
    look = c.free_space.look()
    assert (look.unused, look.unreadable) == ([], True)
    said = [r for r in caplog.records if r.name == "ppos.storage"]
    assert len(said) == 1 and said[0].exc_info is None and "SECRET" not in said[0].getMessage()
    with pytest.raises(ConflictError):
        c.free_space.remove([one])
    assert files(c.settings) == 1
    monkeypatch.setattr(free_space.time, "time", lambda: real() + 27 * 3600)  # the next day
    assert not c.free_space.look_if_due()
    assert len([r for r in caplog.records if r.name == "ppos.storage"]) == 2


def test_two_copies_of_the_app_may_write_the_record_at_once(settings: Settings) -> None:
    build_container(settings)
    failed: list[BaseException] = []
    seen = {f"note-files/{name_of(str(i))}": Seen(1.0, "r", 1.0) for i in range(2000)}

    def write() -> None:
        try:
            for _ in range(30):
                UnusedRecord(settings.local_data_dir).write(1.0, seen)
        except BaseException as exc:  # told to the test's own thread
            failed.append(exc)

    both = [threading.Thread(target=write) for _ in range(2)]
    for t in both:
        t.start()
    for t in both:
        t.join(60)
    assert failed == [] and UnusedRecord(settings.local_data_dir).read() == (1.0, seen)
    assert [p.name for p in (settings.local_data_dir / "config").glob("unused*")] == [
        "unused-since.json"
    ]


def test_no_removal_starts_while_a_restore_runs(client: TestClient, settings: Settings) -> None:
    client.post("/api/notes/attachments", content=png("x"))
    client.get("/api/storage/unused")
    age(settings)
    one = {"folder": "note-files", "name": name_of("x"), "sealed": False}
    with client.app.state.maintenance.exclusive():  # type: ignore[attr-defined]
        assert client.post("/api/storage/remove", json={"items": [one]}).status_code == 503
    assert files(settings) == 1
