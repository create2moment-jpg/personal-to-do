"""Pictures of locked notes and boards (docs/specs/lock-pictures.md): encrypted, and never lost."""

from __future__ import annotations

import hashlib
import json
import multiprocessing
import os
import signal
import threading
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application import pictures as moving
from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container, build_container
from ppos.domain.boards import MAX_STYLE, SEALED_STYLE, BoardItem
from ppos.domain.book import NodeKind
from ppos.domain.pictures import SEALED_PICTURE, Picture, pack, unpack
from ppos.infrastructure import backup, document_store
from ppos.infrastructure.backup import create_backup, export_json, restore_backup
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import connect
from ppos.infrastructure.document_store import DocumentStore
from ppos.shared.clock import FixedClock
from ppos.shared.errors import LockedError, NotFoundError
from ppos_api.main import create_app
from ppos_api.workspace import Workspace, open_workspace

PW = "correct horse"


def png(n: int) -> bytes:
    return b"\x89PNG\r\n\x1a\n" + hashlib.sha256(str(n).encode()).digest() * (40 + n)


def name_of(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest() + ".png"


def link(data: bytes) -> str:
    return f"![pic](/api/notes/files/{name_of(data)})"


def files(settings: Settings, folder: str) -> tuple[set[str], int]:
    """(names in the open, how many encrypted ones)."""
    found = [p for p in (settings.local_data_dir / folder).rglob("*") if p.is_file()]
    return {p.name for p in found if p.suffix != ".enc"}, sum(p.suffix == ".enc" for p in found)


def trace(settings: Settings, data: bytes) -> list[str]:
    """Where in the data folder (backups apart) the picture or its hash can still be found."""
    sha = hashlib.sha256(data).hexdigest()
    return [
        str(p.relative_to(settings.local_data_dir))
        for p in settings.local_data_dir.rglob("*")
        if p.is_file()
        and "backups" not in p.parts
        and (sha in p.name or data[8:40] in (raw := p.read_bytes()) or sha.encode() in raw)
    ]


def note_with(c: Container, *pictures: bytes, title: str = "N") -> str:
    for data in pictures:
        c.notes.save_attachment(data)
    return c.notes.create(title=title, body="\n\n".join(map(link, pictures))).id


def board_with(c: Container, *pictures: bytes) -> str:
    board = c.boards.create(title="B").id
    for i, data in enumerate(pictures):
        c.boards.save_image(board, data)
        put(c, board, f"i{i}", data)
    return board


def put(c: Container, board: str, item: str, data: bytes) -> None:
    new = {"id": item, "kind": "image", "text": name_of(data), "x": 0, "y": 0, "w": 9, "h": 9}
    c.boards.apply_changes(board, [new], [])


def finish() -> None:
    for t in threading.enumerate():
        if t.name in ("ppos-pictures", "ppos-leftovers"):
            t.join(60)
            assert not t.is_alive()


# ------------------------------------------------------------------------------- lock and open
def test_locking_a_note_encrypts_its_pictures_with_its_versions(container: Container) -> None:
    c, s = container, container.settings
    n = note_with(c, png(1), png(2))
    c.notes.update(n, {"body": link(png(1))}, force_snapshot=True)  # 2 is only in a version now
    other = note_with(c, png(3))
    c.locks.setup(PW)
    assert trace(s, png(1)) and trace(s, png(2))
    c.notes.lock(n)
    assert trace(s, png(1)) == [] and trace(s, png(2)) == []
    assert files(s, "note-files") == ({name_of(png(3))}, 2)  # the other note's is untouched
    for data in (png(1), png(2)):
        assert c.notes.attachment(name_of(data)) == (data, "image/png", True)
    assert c.notes.attachment(name_of(png(3))) == (png(3), "image/png", False)

    c.locks.lock()
    with pytest.raises(LockedError):
        c.notes.attachment(name_of(png(1)))
    with pytest.raises(LockedError):  # the same answer: it does not say which ones are there
        c.notes.attachment(name_of(png(99)))
    assert c.notes.attachment(name_of(png(3)))[0] == png(3)
    c.locks.unlock(PW)
    with pytest.raises(NotFoundError):
        c.notes.attachment(name_of(png(99)))

    c.notes.update(n, {"body": link(png(1)) + link(png(4))})  # pasted while it is locked
    c.notes.save_attachment(png(4))
    c.notes.update(n, {"body": link(png(4)) + link(png(1))})
    assert trace(s, png(4)) == []

    c.notes.remove_lock(n)
    pictures = {name_of(png(i)) for i in (1, 2, 3, 4)}
    assert files(s, "note-files") == (pictures, 0)
    assert c.notes.get(other).body == link(png(3))


def test_locking_a_board_encrypts_pictures_and_their_names(container: Container) -> None:
    c, s = container, container.settings
    board = board_with(c, png(1), png(2))
    c.locks.setup(PW)
    c.boards.lock(board)
    assert trace(s, png(1)) == [] and trace(s, png(2)) == []
    shown = {i.id: i for i in c.boards.get(board).items}
    assert shown["i0"].text == name_of(png(1)) and shown["i0"].style == {}  # as before
    assert c.boards.image(shown["i0"].text) == (png(1), "image/png", True)

    # moving it, and a new one: never in the open
    c.boards.apply_changes(board, [{"id": "i0", "x": 50}], [])
    c.boards.save_image(board, png(3))
    assert trace(s, png(3)) == []
    put(c, board, "i3", png(3))
    assert trace(s, png(3)) == [] and trace(s, png(1)) == []
    assert c.boards.image(name_of(png(3)))[0] == png(3)
    c.locks.lock()
    with pytest.raises(LockedError):
        c.boards.image(name_of(png(1)))
    with pytest.raises(LockedError):
        c.boards.get(board)
    c.locks.unlock(PW)

    c.boards.delete(board)  # the trash keeps it as it is
    c.pictures.everything()
    assert trace(s, png(1)) == []
    c.boards.restore_deleted(board)
    c.boards.remove_lock(board)
    assert files(s, "boards") == ({name_of(png(i)) for i in (1, 2, 3)}, 0)
    assert [i.style for i in c.boards.get(board).items] == [{}, {}, {}]


WORDS = {
    "drawName": "Layoffs",
    "drawSrc": "flow: Budget -> Layoffs " * 200,
    "notes": "Quiet! " * 500,
}


def readable(settings: Settings, export: Path) -> list[str]:
    raw = b"".join(p.read_bytes() for p in settings.db_path.parent.iterdir())
    raw += export.read_bytes()
    secret = [*(w.strip()[:20] for w in WORDS.values()), "Payroll", name_of(png(1))[:64]]
    return [w for w in secret if w.encode() in raw]


def test_a_picture_a_drawing_and_speaker_notes_on_one_locked_board(
    container: Container, tmp_path: Path
) -> None:
    c, s = container, container.settings
    assert "picture" not in SEALED_STYLE  # its label is that of the hidden name
    # the picture has words too, and as much of a style as fits: its name is hidden all the same
    full = {"alt": "a" * (MAX_STYLE - 20)}
    box = {"x": 0, "y": 0, "w": 9, "h": 9}
    items = [
        {"id": "p", "kind": "image", "text": name_of(png(1)), "style": full | WORDS, **box},
        {"id": "f", "kind": "frame", "text": "Payroll", "style": WORDS, **box},
    ]
    board = c.boards.create(title="B").id
    c.boards.save_image(board, png(1))
    c.boards.apply_changes(board, items, [])
    before = {i.id: (i.text, i.style) for i in c.boards.get(board).items}
    export = export_json(s, tmp_path / "export.json")
    assert "Layoffs" in export.read_text()

    def same(b: str = board) -> bool:
        return {i.id: (i.text, i.style) for i in c.boards.get(b).items} == before

    c.locks.setup(PW)
    c.boards.lock(board)
    export_json(s, export)
    assert same() and readable(s, export) == [] and trace(s, png(1)) == []

    c.boards.apply_changes(board, [{"id": "p", "x": 5}, {"id": "f", "x": 5}], [])
    assert same() and readable(s, export) == []
    conn = connect(s.db_path)  # as an older version left it: only the picture's name in the open
    conn.execute("UPDATE board_items SET text = ? WHERE id = 'p'", (name_of(png(1)),))
    conn.execute("UPDATE board_items SET style = json_remove(style, '$.sealed_picture')")
    conn.close()
    c.pictures.everything()
    export_json(s, export)
    assert same() and readable(s, export) == []

    c.locks.change_password("another horse", current=PW)
    c.locks.lock()
    c.locks.unlock("another horse")
    assert same() and c.boards.image(name_of(png(1)))[0] == png(1)

    # copied to an open board by the editor, which sends what it shows
    other = c.boards.create(title="Copy").id
    shown = c.boards.get(board).items
    c.boards.apply_changes(
        other, [{"id": i.id + "2", "kind": i.kind, "text": i.text, "style": i.style, **box}
                for i in shown], []
    )  # fmt: skip
    assert c.pictures.still_open(board_id=board) == 1
    copied = c.boards.get(other).items
    assert {i.id[0]: (i.text, i.style) for i in copied} == before
    assert SEALED_PICTURE not in str([i.style for i in copied])

    c.boards.remove_lock(board)
    assert same() and files(s, "boards") == ({name_of(png(1))}, 0)
    c.locks.lock()
    assert same()  # nothing on it needs the lock any more


def test_what_something_open_uses_stays_open_until_the_last_use_goes(
    settings: Settings, clock: FixedClock
) -> None:
    ws = open_workspace(settings, clock)
    c = ws.container
    n, other = note_with(c, png(1), png(2), png(3)), note_with(c, png(1), title="Open")
    book = c.book.create_book("Book").id
    page = c.book.create_node(book, NodeKind.PAGE, "P", body=link(png(2))).id
    c.locks.setup(PW)
    c.notes.lock(n)
    finish()
    assert c.pictures.still_open(note_id=n) == 2
    assert files(settings, "note-files") == ({name_of(png(1)), name_of(png(2))}, 1)
    c.notes.delete(other)  # in the trash: it can come back
    c.pictures.everything()
    assert c.pictures.still_open(note_id=n) == 2
    c.notes.purge_deleted(other)
    finish()
    assert files(settings, "note-files") == ({name_of(png(2))}, 2)
    c.book.delete_node(page)
    c.book.purge_deleted(page)
    finish()
    assert files(settings, "note-files") == (set(), 3)
    assert c.pictures.still_open(note_id=n) == 0


def test_the_last_open_board_goes_and_leaves_no_name_behind(
    settings: Settings, clock: FixedClock
) -> None:
    c = open_workspace(settings, clock).container
    board, other = board_with(c, png(1)), board_with(c, png(1))
    c.locks.setup(PW)
    c.boards.lock(board)
    finish()
    assert c.pictures.still_open(board_id=board) == 1
    c.boards.delete(other)
    [(trashed, _)] = c.boards.trashed()
    assert trashed.deleted_at
    c.boards.purge_deleted([(other, trashed.deleted_at)])
    finish()
    assert trace(settings, png(1)) == []
    assert c.boards.image(name_of(png(1)))[0] == png(1)


def test_text_copied_out_of_a_locked_note_brings_its_picture_along(container: Container) -> None:
    c = container
    n = note_with(c, png(1))
    c.locks.setup(PW)
    c.notes.lock(n)
    c.notes.create(title="Open copy", body=c.notes.get(n).body)
    c.locks.lock()
    assert c.notes.attachment(name_of(png(1))) == (png(1), "image/png", False)
    c.locks.unlock(PW)
    # a locked copy shows the same picture
    copy = c.notes.create_copy("N", "copy", c.notes.get(n).body, locked=True)
    assert c.pictures.still_open(note_id=copy.id) == 1


def test_a_locked_note_in_the_trash_keeps_its_picture_locked(container: Container) -> None:
    c = container
    n = note_with(c, png(1))
    c.locks.setup(PW)
    c.notes.lock(n)
    c.notes.delete(n)
    c.notes.save_attachment(png(1))  # the same picture again, used by nothing else
    c.pictures.everything()
    assert files(c.settings, "note-files") == (set(), 1)
    c.notes.restore_deleted(n)
    assert c.notes.attachment(name_of(png(1)))[0] == png(1)


def test_a_new_password_a_backup_and_a_restore_keep_the_pictures(
    settings: Settings, clock: FixedClock
) -> None:
    c = build_container(settings, clock)
    n, board = note_with(c, png(1)), board_with(c, png(2))
    c.locks.setup(PW)
    c.notes.lock(n)
    c.boards.lock(board)
    c.locks.change_password("another horse", current=PW)
    made = create_backup(settings)
    restore_backup(settings, made.path, force=True)
    c = build_container(settings, clock)
    c.locks.unlock("another horse")
    assert c.notes.attachment(name_of(png(1)))[0] == png(1)
    assert c.boards.image(c.boards.get(board).items[0].text)[0] == png(2)


# ----------------------------------------------------------------------------- the browser
def test_locked_pictures_are_not_kept_by_the_browser(
    settings: Settings, clock: FixedClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app(settings, clock)
    who = {"Authorization": f"Bearer {app.state.api_token}"}
    with TestClient(app, base_url="http://127.0.0.1", headers=who) as client:
        url = client.post("/api/notes/attachments", content=png(1)).json()["url"]
        body = {"title": "N", "body": f"![]({url})"}
        n = client.post("/api/notes", json=body).json()["id"]
        client.post("/api/notes", json={"title": "Also", "body": f"![]({url})"})
        r = client.get(url)
        assert r.headers["cache-control"] == "private, no-cache"
        again = client.get(url, headers={"If-None-Match": r.headers["etag"]})
        assert again.status_code == 304 and not again.content
        with monkeypatch.context() as m:  # nothing is read for that
            m.setattr(DocumentStore, "read", lambda *a: pytest.fail("read"))
            assert client.get(url, headers={"If-None-Match": r.headers["etag"]}).status_code == 304

        client.post("/api/lock/setup", json={"password": PW})
        locked = client.post(f"/api/notes/{n}/lock")
        assert locked.json()["pictures_open"] == 1  # "Also" shows it
        assert "clear-site-data" not in locked.headers  # nothing was encrypted
        only = client.post("/api/notes/attachments", content=png(2)).json()["url"]
        m = client.post("/api/notes", json={"title": "M", "body": f"![]({only})"}).json()["id"]
        etag = client.get(only).headers["etag"]
        locked = client.post(f"/api/notes/{m}/lock")
        assert locked.json()["pictures_open"] == 0
        assert locked.headers["clear-site-data"] == '"cache"'
        r = client.get(only, headers={"If-None-Match": etag})
        assert r.status_code == 200 and r.content == png(2)
        assert r.headers["cache-control"] == "no-store" and "etag" not in r.headers
        client.post("/api/lock/lock")
        r = client.get(only, headers={"If-None-Match": etag})
        assert r.status_code == 423 and r.headers["cache-control"] == "no-store"
        finish()


# ------------------------------------------------------------- locked by an older version
@pytest.fixture
def old(settings: Settings, clock: FixedClock) -> tuple[str, str]:
    """A locked note and board whose pictures are in the open, as before this."""
    c = build_container(settings, clock)
    c.uow.on_pictures = lambda opened, closed: None
    c.boards._pictures = None
    n, board = note_with(c, png(1), png(2)), board_with(c, png(3))
    note_with(c, png(4), title="Open")
    c.locks.setup(PW)
    c.notes.lock(n)
    c.boards.lock(board)
    assert trace(settings, png(1)) and trace(settings, png(3))
    return n, board


def unlock(settings: Settings, clock: FixedClock) -> Workspace:
    ws = open_workspace(settings, clock)
    ws.container.locks.unlock(PW)
    finish()
    return ws


def backups(settings: Settings) -> list[str]:
    return [p.name for p in settings.backups_dir.glob("ppos-*-pre-lock-pictures.tar.gz")]


def test_pictures_locked_before_are_encrypted_once_after_a_backup(
    settings: Settings, clock: FixedClock, old: tuple[str, str]
) -> None:
    ws = unlock(settings, clock)
    assert [trace(settings, png(i)) for i in (1, 2, 3)] == [[], [], []]
    assert files(settings, "note-files") == ({name_of(png(4))}, 2)
    assert len(backups(settings)) == 1 and ws.container.pictures.encrypted_once == 3
    assert ws.container.boards.get(old[1]).items[0].text == name_of(png(3))
    ws = unlock(settings, clock)
    assert len(backups(settings)) == 1 and ws.container.pictures.encrypted_once == 0


def test_failures_after_the_backup_do_not_make_more_backups(
    settings: Settings, clock: FixedClock, old: tuple[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    def full(self: DocumentStore, rel: str, data: bytes) -> None:
        raise OSError(28, "No space left on device")

    with monkeypatch.context() as m:
        m.setattr(DocumentStore, "write_checked", full)
        for _ in range(3):
            unlock(settings, clock)
    assert len(backups(settings)) == 1 and trace(settings, png(1))
    unlock(settings, clock)
    assert len(backups(settings)) == 1 and trace(settings, png(1)) == []


def test_without_a_backup_they_stay_as_they_are(
    settings: Settings, clock: FixedClock, old: tuple[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*a: object, **k: object) -> None:
        raise backup.BackupError("no")

    with monkeypatch.context() as m:
        m.setattr("ppos_api.workspace.create_backup", broken)
        unlock(settings, clock)
    assert files(settings, "note-files")[1] == files(settings, "boards")[1] == 0
    unlock(settings, clock)
    assert trace(settings, png(1)) == []


def test_an_older_version_shows_a_missing_picture_and_loses_nothing(
    settings: Settings, clock: FixedClock
) -> None:
    c = build_container(settings, clock)
    board = board_with(c, png(1))
    c.locks.setup(PW)
    c.boards.lock(board)
    conn = connect(settings.db_path)
    row = conn.execute("SELECT text, style FROM board_items").fetchone()
    now = clock.now()
    # what an older version does with it: the item is a picture it does not have, and is kept
    kept = BoardItem("i0", board, "image", now, now, text=row[0], style=json.loads(row[1]))
    assert kept.text != name_of(png(1)) and SEALED_PICTURE in kept.style
    conn.execute("UPDATE boards SET locked = 0")  # it removes the lock without the picture
    conn.close()
    c.locks.lock()
    assert c.boards.get(board).items[0].text == row[0]  # it opens
    c.locks.unlock(PW)
    c.pictures.everything()
    assert c.boards.get(board).items[0].text == name_of(png(1))
    assert files(settings, "boards") == ({name_of(png(1))}, 0)


# ------------------------------------------------------------------------ never lose one
def test_doubtful_files_and_failures_leave_the_picture(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    c, s = container, container.settings
    n = note_with(c, png(1), png(2))
    store = DocumentStore(s.local_data_dir, "note-files")
    changed = store.path(Picture("note-files", name_of(png(2))).path)
    changed.write_bytes(b"not that picture")
    c.notes.save_attachment(png(5))  # used by nothing
    c.locks.setup(PW)

    def full(self: DocumentStore, rel: str, data: bytes) -> None:
        raise OSError(28, "No space left on device")

    with monkeypatch.context() as m:
        m.setattr(DocumentStore, "write_checked", full)
        c.notes.lock(n)  # the text is locked all the same
    assert c.notes.get(n).locked and c.notes.attachment(name_of(png(1)))[0] == png(1)
    with monkeypatch.context() as m:  # what was written cannot be read as it was
        m.setattr(moving, "unpack", lambda whole: (name_of(png(1)), b"something else"))
        with pytest.raises(LockedError):
            c.pictures.everything()
    assert c.notes.attachment(name_of(png(1))) == (png(1), "image/png", False)
    c.pictures.everything()
    assert files(s, "note-files") == ({name_of(png(2)), name_of(png(5))}, 1)
    assert changed.read_bytes() == b"not that picture"


def test_an_open_use_saved_while_it_is_being_encrypted_keeps_it_open(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    c = container
    n = note_with(c, png(1))
    c.locks.setup(PW)

    def meanwhile(step: str) -> None:
        if step == "sealed" and len(c.notes.find(NoteQuery())) == 1:
            with c.uow() as uow:  # saved by another process, which does not put pictures back
                uow.conn.execute(  # type: ignore[attr-defined]
                    "INSERT INTO workspace_settings (key, value, updated_at) VALUES ('x', ?, '')",
                    (link(png(1)),),
                )
                uow.commit()

    monkeypatch.setattr(moving, "_checkpoint", meanwhile)
    c.notes.lock(n)
    assert c.notes.attachment(name_of(png(1))) == (png(1), "image/png", False)


def test_a_backup_made_while_pictures_move_has_every_picture(
    settings: Settings, clock: FixedClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    c = build_container(settings, clock)
    n = note_with(c, png(1), png(2))
    c.locks.setup(PW)
    real, turns = backup._data_files, []

    def listed(root: Path) -> list[Path]:
        out = real(root)
        turns.append(1)
        if len(turns) == 1:
            c.notes.lock(n)  # just after the files were listed
        if len(turns) == 2:
            c.notes.remove_lock(n)
        return out

    monkeypatch.setattr(backup, "_data_files", listed)
    made = create_backup(settings)
    restore_backup(settings, made.path, force=True)
    c = build_container(settings, clock)
    c.locks.unlock(PW)
    assert [c.notes.attachment(name_of(png(i)))[0] for i in (1, 2)] == [png(1), png(2)]


def killed_at(at: int, settings: Settings, what: str, note: str, board: str) -> None:
    """In a process of its own: the work, killed at step ``at``."""
    seen = 0

    def step(name: str) -> None:
        nonlocal seen
        seen += 1
        if seen == at:
            os.kill(os.getpid(), signal.SIGKILL)

    def around(where: Any, name: str) -> None:
        real = getattr(where, name)

        def run(*a: Any, **k: Any) -> Any:
            step(name)
            return real(*a, **k)

        setattr(where, name, run)

    moving._checkpoint = step
    around(document_store.os, "fsync")  # not renamed yet; renamed, but its folder not flushed
    around(DocumentStore, "delete")
    c = build_container(settings)
    c.locks.unlock(PW)
    if what == "lock":
        c.notes.lock(note)
        c.boards.lock(board)
    else:
        c.notes.remove_lock(note)
        c.boards.remove_lock(board)


@pytest.mark.skipif(not hasattr(signal, "SIGKILL"), reason="needs kill -9")
@pytest.mark.parametrize("what", ["lock", "remove"])
def test_killed_at_every_step_no_picture_is_lost(
    settings: Settings, clock: FixedClock, what: str
) -> None:
    c = build_container(settings, clock)
    n, board = note_with(c, png(1), png(2)), board_with(c, png(3))
    c.locks.setup(PW)
    own = multiprocessing.get_context("forkserver")  # starts with everything imported: quick
    own.set_forkserver_preload(["ppos.bootstrap", "ppos_api.main", "pytest"])
    kills = 0
    for at in range(1, 200):
        if what == "remove":
            c.notes.lock(n)
            c.boards.lock(board)
        p = own.Process(target=killed_at, args=(at, settings, what, n, board))
        p.start()
        p.join(60)
        c.locks.unlock(PW)
        got = [c.notes.attachment(name_of(png(i)))[0] for i in (1, 2)]
        got.append(c.boards.image(name_of(png(3)))[0])
        assert got == [png(1), png(2), png(3)], at
        assert c.boards.get(board).items[0].text == name_of(png(3))
        c.pictures.everything()  # the next unlock puts everything in its place
        for folder, kept in (("note-files", c.notes.get(n)), ("boards", c.boards.get(board).board)):
            opened, sealed = files(settings, folder)
            opened = {x for x in opened if not x.endswith(".part")}
            assert bool(opened) != bool(sealed) and bool(sealed) == kept.locked, at
        if p.exitcode == 0:
            break
        assert p.exitcode == -signal.SIGKILL
        kills += 1
        c.notes.remove_lock(n)
        c.boards.remove_lock(board)
    else:
        pytest.fail("it never finished")
    print("kills", kills)
    assert kills > 10
    assert len(c.notes.find(NoteQuery())) == 1


def test_a_packed_picture_does_not_tell_its_length() -> None:
    for data in (b"", b"x", png(3), bytes(65536), bytes(65537)):
        whole = pack("a.png", data)
        assert len(whole) % 65536 == 0 and unpack(whole) == ("a.png", data)
