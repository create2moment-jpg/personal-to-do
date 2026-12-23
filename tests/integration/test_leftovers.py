"""Locked text and text deleted for good must be gone from the raw bytes of the data folder.

Every test looks for words that are nowhere else, in the database file and its write-ahead log."""

from __future__ import annotations

import hashlib
import json
import os
import re
import signal
import sqlite3
import subprocess
import sys
import tarfile
import threading
import time
from collections import namedtuple
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos import cli
from ppos.application.note_lines import LineAdded, LineRequest
from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container, build_container
from ppos.domain.book import NodeKind
from ppos.infrastructure import backup, leftovers, sqlite_repos
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.backup import create_backup, restore_backup
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock
from ppos_api.main import create_app
from ppos_api.workspace import Workspace, open_workspace

Before = Callable[[Settings], AbstractContextManager[None]]
Caplog = pytest.LogCaptureFixture
PW = "correct horse"
SMALL, LONG = 4, 900  # words: inside one page, and over several overflow pages


def words(tag: str, n: int) -> list[str]:
    """Each its own hash, so that no part of one is found by chance or in a compressed form."""
    return ["q" + hashlib.sha256(f"{tag}:{i}".encode()).hexdigest()[:14] for i in range(n)]


def left(settings: Settings, secret: list[str]) -> set[str]:
    return left_in(b"".join(p.read_bytes() for p in settings.db_path.parent.iterdir()), secret)


def left_in(raw: bytes, secret: list[str]) -> set[str]:
    """Which words are readable. The end is enough: the search index leaves out a common start."""
    ends = {w[-10:]: w for w in secret}
    # at every place, whatever comes next: a sealed text right after a title begins with an "e"
    found = re.findall(rb"(?=([0-9a-f]{10}))", raw)
    return {ends[f.decode()] for f in found if f.decode() in ends}


def readable(settings: Settings, secret: list[str]) -> bool:
    """Most of it is. Not every word: one at the end of a page goes on in another one."""
    return len(left(settings, secret)) > 0.7 * len(secret)


def checklist(text: list[str]) -> str:
    """A heading of the first word, then lines of two words and a name."""
    rows = zip(text[1::3], text[2::3], text[3::3], strict=True)
    return f"## {text[0]}\n" + "".join(f"- [ ] {a} {b} [[{c}]]\n" for a, b, c in rows)


def in_points(container: Container, text: list[str]) -> int:
    """How many of the words ``note_points`` holds."""
    conn = connect(container.settings.db_path)
    try:
        held = " ".join(
            " ".join(r)
            for r in conn.execute("SELECT heading, text, names FROM note_points").fetchall()
        )
    finally:
        conn.close()
    return sum(w in held for w in text)


def fill(container: Container) -> list[str]:
    """Notes and boards, short and long, with versions and vectors; then all of them locked."""
    notes, boards, secret = container.notes, container.boards, []
    ids = []
    for tag, n in (("short", SMALL), ("long", LONG)):
        old, new = words(f"{tag} old", n), words(f"{tag} new", n)
        note = notes.create(title=f"Note {tag}", body=" ".join(old))
        notes.update(note.id, {"body": " ".join(new)}, force_snapshot=True)
        notes.create(title=f"Beside {tag}", body=" ".join(words(f"beside {tag}", n)))
        ids.append(note.id)
        secret += old + new
    board = boards.create(title="Board")
    for turn in range(3):
        for item, n in (("a", SMALL), ("b", 200)):
            text = words(f"board {item} {turn}", n)
            secret += text
            new_item = {"id": item, "kind": "sticky", "text": " ".join(text), "x": 0, "y": 0}
            boards.apply_changes(board.id, [new_item], [])
    # checklist lines are also kept apart (B-121): words, heading and names, beside another note's
    for tag, n in (("points", SMALL), ("many points", LONG)):
        text = words(tag, n * 3 + 1)
        note = notes.create(title=f"List {tag}", body=checklist(text))
        notes.update(note.id, {"body": checklist(text) + "\nmore\n"}, force_snapshot=True)
        notes.create(title=f"List beside {tag}", body=checklist(words(f"beside {tag}", n * 3 + 1)))
        assert in_points(container, text) > 0.7 * len(text)
        ids.append(note.id)
        secret += text
    vector = words("vector", 100)
    with container.uow() as uow:
        for key in (f"note:{ids[0]}", f"board:{board.id}~a"):
            uow.embeddings.put(key, "model", "hash", 3, " ".join(vector).encode())
        uow.commit()
    container.locks.setup(PW)
    assert readable(container.settings, secret)  # until it is locked
    for note_id in ids:
        notes.lock(note_id)
    boards.lock(board.id)
    return secret + vector


@pytest.fixture
def before(monkeypatch: pytest.MonkeyPatch) -> Before:
    """Write as the app did before this fix."""

    @contextmanager
    def use(settings: Settings) -> Iterator[None]:
        def old_connect(path: Path | str) -> sqlite3.Connection:
            conn = connect(path)
            conn.execute("PRAGMA secure_delete = OFF")
            return conn

        with monkeypatch.context() as m:
            m.setattr(sqlite_repos, "connect", old_connect)
            m.setattr(sqlite_repos.SqliteUnitOfWork, "wipe", lambda self: None)
            yield
        conn = connect(settings.db_path)
        conn.execute("PRAGMA user_version = 0")
        conn.close()

    return use


@pytest.fixture
def old(settings: Settings, clock: FixedClock, before: Before) -> list[str]:
    """A data folder with things locked by an older version: their text is still in the file."""
    with before(settings):
        secret = fill(build_container(settings, clock))
    assert readable(settings, secret)
    return secret


def is_clean(settings: Settings) -> bool:
    conn = connect(settings.db_path)
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        return bool(conn.execute("PRAGMA user_version").fetchone()[0] == leftovers.CLEAN)
    finally:
        conn.close()


def start(settings: Settings, clock: FixedClock) -> Workspace:
    """Open it as the app does, and wait for the work in the background."""
    ws = open_workspace(settings, clock)
    finish()
    return ws


def finish() -> None:
    for t in threading.enumerate():
        if t.name == "ppos-leftovers":
            t.join(60)
            assert not t.is_alive()


# ------------------------------------------------------------------------------------- locking
def test_locking_leaves_no_byte_of_the_text(container: Container) -> None:
    secret = fill(container)
    assert left(container.settings, secret) == set()
    # the text beside it is untouched, and what was locked opens again
    beside = words("beside long", LONG)
    assert readable(container.settings, beside)
    [note] = [n for n in container.notes.find(NoteQuery()) if n.title == "Note long"]
    assert container.notes.get(note.id).body == " ".join(words("long new", LONG))
    assert container.search("beside")


def test_while_something_reads_the_text_goes_at_the_next_chance(container: Container) -> None:
    reader = connect(container.settings.db_path)
    note = container.notes.create(title="N", body=" ".join(words("read", LONG)))
    container.locks.setup(PW)
    reader.execute("BEGIN")
    reader.execute("SELECT count(*) FROM notes").fetchone()  # it still sees the open text
    began = time.perf_counter()
    container.notes.lock(note.id)
    assert time.perf_counter() - began < 5  # it did not wait for the reader
    assert left(container.settings, words("read", LONG))
    reader.execute("COMMIT")
    container.notes.get(note.id)  # any use of the app
    assert left(container.settings, words("read", LONG)) == set()
    reader.close()


def test_lines_read_by_the_upgrade_to_0044_go_too(settings: Settings, clock: FixedClock) -> None:
    text = words("upgrade", LONG * 3 + 1)
    note = build_container(settings, clock).notes.create("List", checklist(text))
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    conn = connect(settings.db_path)
    mig.downgrade(conn, migrations, steps=len(migrations) - 43)
    mig.upgrade(conn, migrations)
    conn.close()
    after = build_container(settings, clock)  # reads the lines of the notes that are there
    assert in_points(after, text) == len(text)
    after.locks.setup(PW)
    after.notes.lock(note.id)
    assert in_points(after, text) == 0
    assert left(settings, text) == set()


# ----------------------------------------------------------------------- deleting for good
def test_deleting_for_good_and_emptying_the_trash_leave_nothing(
    container: Container, clock: FixedClock
) -> None:
    c = container
    text = {k: " ".join(words(k, LONG)) for k in ("n1", "n2", "t1", "t2", "p1", "p2", "s1", "s2")}
    until = clock.now().isoformat()
    n1, n2 = (c.notes.create(title=k, body=text[k]).id for k in ("n1", "n2"))
    t1, t2 = (c.tasks.create(title=k, description=text[k]).id for k in ("t1", "t2"))
    book = c.book.create_book("Book").id
    p1, p2 = (c.book.create_node(book, NodeKind.PAGE, k).id for k in ("p1", "p2"))
    for page, k in ((p1, "p1"), (p2, "p2")):
        c.book.update_node(page, {"body": text[k]})
    s1, s2 = (c.scratch.create(body=text[k])[0].id for k in ("s1", "s2"))
    board = c.boards.create(title="Board")
    item = {"id": "a", "kind": "text", "text": " ".join(words("b1", 200)), "x": 0, "y": 0}
    c.boards.apply_changes(board.id, [item], [])
    paper = " ".join(words("d1", LONG))
    doc = c.documents.ingest("paper.txt", paper.encode()).document.id
    c.documents.jobs.wait_idle()  # type: ignore[attr-defined]
    assert readable(c.settings, words("d1", LONG))
    secret = [w for t in text.values() for w in t.split()] + words("b1", 200)
    for x in (n1, n2):
        c.notes.delete(x)
    for x in (t1, t2):
        c.tasks.delete(x)
    for x in (p1, p2):
        c.book.delete_node(x)
    for x in (s1, s2):
        c.scratch.delete(x)
    c.boards.delete(board.id)
    assert readable(c.settings, secret)  # in the trash: it can be put back
    # with another connection open, SQLite does not fold in its log by itself at the end of a unit
    other = connect(c.settings.db_path)
    other.execute("SELECT count(*) FROM notes").fetchone()

    c.notes.purge_deleted(n1)
    assert left(c.settings, words("n1", LONG)) == set()
    c.tasks.purge(t1)
    assert left(c.settings, words("t1", LONG)) == set()
    c.book.purge_deleted(p1)
    assert left(c.settings, words("p1", LONG)) == set()
    c.scratch.delete_forever(s1)
    assert left(c.settings, words("s1", LONG)) == set()
    [(trashed, _)] = c.boards.trashed()
    assert trashed.deleted_at
    c.boards.purge_deleted([(board.id, trashed.deleted_at)])
    assert left(c.settings, words("b1", 200)) == set()
    c.documents.delete(doc)
    assert left(c.settings, words("d1", LONG)) == set()

    c.notes.empty_trash(until, 1)
    assert left(c.settings, words("n2", LONG)) == set()
    c.tasks.empty_trash(until, 1)
    assert left(c.settings, words("t2", LONG)) == set()
    c.book.empty_trash(book, until=until, expect=1)
    assert left(c.settings, words("p2", LONG)) == set()
    c.scratch.empty_trash(until, 1)
    assert left(c.settings, words("s2", LONG)) == set()
    other.close()


# --------------------------------------------------------------- locked by an older version
def test_what_an_older_version_locked_is_cleaned_once(
    settings: Settings, clock: FixedClock, old: list[str]
) -> None:
    ws = start(settings, clock)
    assert left(settings, old) == set() and is_clean(settings)
    [made] = settings.backups_dir.glob("ppos-*-pre-clean-up.tar.gz")
    assert left_in(database_in(made), old) == set()
    # nothing was lost
    ws.container.locks.unlock(PW)
    titles = {n.title: n.id for n in ws.container.notes.find(NoteQuery())}
    assert len(titles) == 8
    assert ws.container.notes.get(titles["Note long"]).body == " ".join(words("long new", LONG))
    # a second start does nothing more
    assert open_workspace(settings, clock).leftovers.start() is None
    assert len(list(settings.backups_dir.glob("ppos-*"))) == 1


def test_an_older_database_is_left_alone_until_something_is_locked(
    settings: Settings, clock: FixedClock, before: Before
) -> None:
    secret = words("edited", LONG)
    with before(settings):
        c = build_container(settings, clock)
        note = c.notes.create(title="N", body=" ".join(secret)).id
        c.notes.update(note, {"body": " ".join(secret[::-1])})
    ws = start(settings, clock)
    assert not list(settings.backups_dir.glob("ppos-*")) and not is_clean(settings)
    ws.container.locks.setup(PW)
    ws.container.notes.lock(note)  # what was edited before the update is cleaned now too
    finish()
    assert left(settings, secret) == set() and is_clean(settings)


def test_without_space_it_waits_for_the_next_start(
    settings: Settings, clock: FixedClock, old: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    usage = namedtuple("usage", "total used free")
    with monkeypatch.context() as m:
        m.setattr(leftovers.shutil, "disk_usage", lambda p: usage(10**9, 10**9, 10**5))
        start(settings, clock)
    assert left(settings, old) and not is_clean(settings)
    assert not list(settings.backups_dir.glob("ppos-*"))  # it did not fill the disk with one
    start(settings, clock)
    assert left(settings, old) == set() and is_clean(settings)


def test_without_a_backup_nothing_is_rewritten(
    settings: Settings, clock: FixedClock, old: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*a: object, **k: object) -> None:
        raise backup.BackupError("no")

    with monkeypatch.context() as m:
        m.setattr("ppos_api.workspace.create_backup", broken)
        ws = start(settings, clock)
    assert left(settings, old) and not is_clean(settings)
    assert ws.container.notes.find(NoteQuery())  # and the app works
    assert ws.leftovers.start()  # not blocked by the failure
    finish()
    assert is_clean(settings)


def test_a_failed_rewrite_makes_no_backup_after_backup(
    settings: Settings, clock: FixedClock, old: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    def made() -> int:
        return len(list(settings.backups_dir.glob("ppos-*-pre-clean-up.tar.gz")))

    def fails(conn: sqlite3.Connection) -> None:
        raise sqlite3.OperationalError("database or disk is full")

    with monkeypatch.context() as m:
        m.setattr(leftovers, "clean", fails)
        for _ in range(3):
            ws = start(settings, clock)
        note = ws.container.notes.create(title="Later").id
        ws.container.locks.unlock(PW)
        ws.container.notes.lock(note)
        finish()
        assert made() == 1 and not is_clean(settings)
    later = datetime.now(timezone.utc) + leftovers.RETRY_AFTER
    monkeypatch.setattr(leftovers, "_now", lambda: later)
    start(settings, clock)
    assert made() == 2 and is_clean(settings) and left(settings, old) == set()


def test_a_command_meanwhile_says_that_the_app_is_busy(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    build_container(settings)
    holder = connect(settings.db_path)
    holder.execute("BEGIN IMMEDIATE")

    def write(args: object) -> int:
        conn = connect(settings.db_path)
        conn.execute("PRAGMA busy_timeout = 0")
        conn.execute("BEGIN IMMEDIATE")
        return 0

    monkeypatch.setattr(cli, "cmd_doctor", write)
    assert cli.main(["--data-dir", str(settings.local_data_dir), "doctor"]) == 1
    said = capsys.readouterr().err
    assert "busy" in said and "Try again" in said and "permissions" not in said
    holder.close()


def test_a_save_meanwhile_waits_and_is_kept(
    settings: Settings, clock: FixedClock, old: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    inside, go = threading.Event(), threading.Event()
    real = leftovers.clean

    def slow(conn: sqlite3.Connection) -> None:
        inside.set()
        assert go.wait(30)
        real(conn)

    monkeypatch.setattr(leftovers, "clean", slow)
    c = open_workspace(settings, clock).container
    assert inside.wait(30)
    saved: list[str] = []
    saver = threading.Thread(target=lambda: saved.append(c.notes.create(title="Now").id))
    saver.start()
    assert c.search("Note")  # reading goes on
    saver.join(0.3)
    assert saver.is_alive() and not saved
    go.set()
    saver.join(30)
    finish()
    assert c.notes.get(saved[0]).title == "Now" and is_clean(settings)


KILLED = """
import sys
from pathlib import Path
from ppos.infrastructure.db import connect
from ppos.infrastructure.leftovers import clean
conn = connect(Path(sys.argv[1]))
print("go", flush=True)
clean(conn)
print("done", flush=True)
"""


@pytest.mark.skipif(not hasattr(signal, "SIGKILL"), reason="needs kill -9")
def test_killed_in_the_middle_the_database_is_whole(
    settings: Settings, clock: FixedClock, old: list[str]
) -> None:
    c = build_container(settings, clock)
    for i in range(40):
        c.notes.create(title=f"More {i}", body=" ".join(words(f"more {i}", LONG)))

    def content() -> list[tuple[object, ...]]:
        conn = connect(settings.db_path)
        try:
            assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            conn.execute("INSERT INTO search_index(search_index) VALUES ('integrity-check')")
            rows = conn.execute("SELECT id, body, locked FROM notes ORDER BY id")
            return [tuple(r) for r in rows]
        finally:
            conn.close()

    whole = content()
    root = Path(__file__).parents[2]
    env = {**os.environ, "PYTHONPATH": str(root / "packages")}
    finished = 0
    for delay in (0, 0.01, 0.02, 0.03, 0.05):
        p = subprocess.Popen(
            [sys.executable, "-c", KILLED, str(settings.db_path)],
            stdout=subprocess.PIPE,
            env=env,
            text=True,
        )
        assert p.stdout and p.stdout.readline() == "go\n"
        time.sleep(delay)
        p.kill()
        finished += "done" in p.stdout.read()
        p.wait()
        assert content() == whole
    assert finished < 5  # some were really killed in it
    start(settings, clock)
    assert left(settings, old) == set() and is_clean(settings) and content() == whole


# ------------------------------------------------------------------------------------- backups
def database_in(archive: Path) -> bytes:
    with tarfile.open(archive) as tar:
        f = tar.extractfile("db/ppos.sqlite3")
        assert f
        return f.read()


def test_a_new_backup_holds_none_of_it(settings: Settings, old: list[str]) -> None:
    raw = settings.db_path.read_bytes()
    made = create_backup(settings)
    assert left_in(database_in(made.path), old) == set()
    assert settings.db_path.read_bytes() == raw  # a backup changes nothing in the data


def test_a_backup_that_cannot_be_cleaned_is_still_made(
    settings: Settings, old: list[str], monkeypatch: pytest.MonkeyPatch, caplog: Caplog
) -> None:
    def full(conn: sqlite3.Connection) -> None:
        raise sqlite3.OperationalError("database or disk is full")

    monkeypatch.setattr(backup, "clean", full)
    made = create_backup(settings, damaged="refuse")
    assert left_in(database_in(made.path), old)
    assert "could not be removed from the backup" in caplog.text


def test_an_older_backup_that_is_restored_is_cleaned(
    settings: Settings, clock: FixedClock, old: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    with monkeypatch.context() as m:
        m.setattr(backup, "clean", lambda conn: None)  # made by an older version
        older = create_backup(settings).path
    kept = older.read_bytes()
    start(settings, clock)
    assert is_clean(settings)
    restore_backup(settings, older, force=True)  # in a terminal: the next start cleans it
    assert left(settings, old) and not is_clean(settings)
    app = create_app(settings, clock)
    finish()
    assert left(settings, old) == set() and is_clean(settings)
    who = {"Authorization": f"Bearer {app.state.api_token}"}
    with TestClient(app, base_url="http://127.0.0.1", headers=who) as client:
        done = client.post("/api/backup/restore", json={"name": older.name, "confirm": True})
    assert done.status_code == 200, done.text  # in the app: it is cleaned at once
    finish()
    assert left(settings, old) == set() and is_clean(settings)
    assert older.read_bytes() == kept  # older backups are never changed or deleted


# ------------------------------------------------------------------ what it was called before
def history(settings: Settings) -> str:
    conn = connect(settings.db_path)
    try:
        return " ".join(r[0] for r in conn.execute("SELECT details FROM audit_log"))
    finally:
        conn.close()


def renamed(c: Container, tag: str) -> tuple[str, str, list[str]]:
    """A note named after its first line and a board, both renamed, deleted and put back since."""
    first, second, third = words(f"titles {tag}", 3)
    note = c.notes.create(title="", body=f"{first}\nmore")  # a quick idea
    assert note.title == first
    beside = c.notes.create(title="Beside", body=f"see [[{first}]]")
    board = c.boards.create(title=second)
    c.boards.delete(board.id)
    c.boards.restore_deleted(board.id)
    c.notes.delete(note.id)
    c.notes.restore_deleted(note.id)
    c.notes.update(note.id, {"title": third, "body": "other"}, force_snapshot=True)
    c.notes.update(note.id, {"title": f"Note {tag}"}, force_snapshot=True)
    c.boards.update(board.id, {"title": f"Board {tag}"})
    assert '"from"' in history(c.settings)
    c.notes.delete(beside.id)  # its text had the old title too, and it is not locked
    c.notes.purge_deleted(beside.id)
    assert {first, second, third} <= set(re.findall("q[0-9a-f]{14}", history(c.settings)))
    return note.id, board.id, [first, second, third]


def test_earlier_titles_go_when_a_note_or_board_is_locked(container: Container) -> None:
    c = container
    note, board, old_titles = renamed(c, "a")
    kept = c.notes.create(title="Open", body="x")
    c.notes.update(kept.id, {"title": "Still open"})
    c.locks.setup(PW)
    c.notes.lock(note)
    c.boards.lock(board)
    assert left(c.settings, old_titles) == set()
    said = history(c.settings)
    assert "Note a" in said and '"Open"' in said  # its present title; another note's history
    # the person still sees what it was called, and has it back when the lock is taken off
    first, _, third = old_titles
    assert [v.title for v in c.notes.versions(note)] == ["Note a", third, first]

    # a rename while it is locked leaves nothing either
    secret = words("renamed", 2)
    for name in (*secret, "Now"):
        c.notes.update(note, {"title": name}, force_snapshot=True)
        c.boards.update(board, {"title": name})
        c.boards.delete(board)
        c.boards.restore_deleted(board)
    c.notes.delete(note)
    assert left(c.settings, [*old_titles, *secret, *words("titles a", 3)]) == set()
    c.notes.restore_deleted(note)
    c.notes.remove_lock(note)
    conn = connect(c.settings.db_path)
    names = [r[0] for r in conn.execute("SELECT title FROM note_versions WHERE note_id = ?"
                                        " ORDER BY version", (note,))]  # fmt: skip
    conn.close()
    assert names == [first, third, "Note a", *secret, "Now"]


def test_earlier_titles_of_what_was_locked_before_go_once(
    settings: Settings, clock: FixedClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Locked by the version before: one note is in the trash, one was deleted for good. Few rows
    change, so it is done at every start that finds some, without a backup or a rewrite."""
    c = build_container(settings, clock)
    c.locks.setup(PW)
    with monkeypatch.context() as m:
        m.setattr(sqlite_repos.SqliteAuditLog, "forget_titles", lambda *a: None)
        m.setattr(type(c.notes), "_seal_titles", lambda *a: None)
        made = [renamed(c, tag) for tag in ("a", "b", "c")]
        for note, board, _ in made:
            c.notes.lock(note)
            c.boards.lock(board)
        c.notes.delete(made[1][0])
        c.notes.delete(made[2][0])
        c.notes.purge_deleted(made[2][0])
        c.boards.delete(made[2][1])
    unlocked, _, open_titles = renamed(c, "open")
    c.notes.lock(unlocked)
    c.notes.remove_lock(unlocked)
    c.boards.create(title="x")
    conn = connect(settings.db_path)
    conn.execute("PRAGMA user_version = 1")  # cleaned by that version
    conn.close()
    old_titles = [t for *_, titles in made for t in titles]
    assert left(settings, old_titles) == set(old_titles)

    before_that = create_backup(settings).path
    ws = start(settings, clock)
    said = history(settings)
    assert not [t for t in old_titles if t in said]
    assert all(f"Note {tag}" in said for tag in "abc")
    assert open_titles[1] in said  # that board is not locked
    boards = [titles[1] for *_, titles in made]
    assert left(settings, boards) == set()
    assert left_in(database_in(before_that), boards) == set()  # nor in a backup from before
    assert list(settings.backups_dir.glob("ppos-*")) == [before_that]
    assert ws.leftovers.start() is None
    versions_left = [t for titles in made[:2] for t in titles[2][::2]]
    assert left(settings, old_titles) == set(versions_left)

    # the versions need the key: at the next unlock
    ws.container.locks.unlock(PW)
    for t in threading.enumerate():
        if t.name == "ppos-pictures":
            t.join(60)
    finish()
    assert left(settings, old_titles) == set()
    first, _, third = made[1][2]
    ws.container.notes.restore_deleted(made[1][0])
    versions = ws.container.notes.versions(made[1][0])
    assert [v.title for v in versions] == ["Note b", third, first]


def test_old_titles_do_not_wait_for_a_clean_up_that_was_stopped(
    settings: Settings, clock: FixedClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Killed after its backup, the rewrite waits a day. The titles go at the next start."""
    c = build_container(settings, clock)
    c.locks.setup(PW)
    with monkeypatch.context() as m:
        m.setattr(sqlite_repos.SqliteAuditLog, "forget_titles", lambda *a: None)
        note, board, titles = renamed(c, "a")
        c.notes.lock(note)
        c.boards.lock(board)
    conn = connect(settings.db_path)
    conn.execute("PRAGMA user_version = 0")
    conn.close()
    with monkeypatch.context() as m:
        m.setattr(leftovers, "clean", lambda conn: 1 / 0)
        m.setattr(leftovers.LeftoverCleaner, "_forget", lambda self: None)
        start(settings, clock)
    assert all(t in history(settings) for t in titles) and not is_clean(settings)
    start(settings, clock)
    assert not [t for t in titles if t in history(settings)]
    assert left(settings, titles) == set()
    assert not is_clean(settings)  # that part still waits
    assert len(list(settings.backups_dir.glob("ppos-*"))) == 1


def test_the_history_of_an_unlocked_database_is_never_rewritten(
    settings: Settings, clock: FixedClock
) -> None:
    c = build_container(settings, clock)
    _, _, titles = renamed(c, "a")
    conn = connect(settings.db_path)
    conn.execute("PRAGMA user_version = 1")
    conn.close()
    start(settings, clock)
    assert all(t in history(settings) for t in titles)
    assert not list(settings.backups_dir.glob("ppos-*"))


def test_lines_sent_to_a_note_leave_no_word_behind(container: Container) -> None:
    """Every kind of write a line from quick capture makes, then the notes are locked."""
    c = container
    w = words("lines", 14)
    note = c.notes.create(title="Running", body=f"{w[0]}\n")

    def add(text: str, key: str, **more: object) -> LineAdded:
        return c.note_lines.add(LineRequest(text, key=key, **more))  # type: ignore[arg-type]

    def undo(a: LineAdded) -> None:
        c.note_lines.undo(a.note.id, a.note.rev, a.before, a.line, a.spot, a.made_note)

    add(f">Running #{w[1]}: {w[2]}", "k1", create_heading=True)
    journal = add(f"log: {w[3]}", "k2").note
    add(f">Running: {w[4]}", "k3", first=True)
    undo(add(f">Running: {w[5]}", "k4"))
    made = add(f">Made #{w[6]}: {w[7]}", "k5", create_note=True).note
    add(f">Running: {w[4]}", "k3", first=True)  # told again
    c.locks.setup(PW)
    for note_id in (note.id, journal.id, made.id):
        c.notes.lock(note_id)
    assert left(c.settings, w) == set()
    # into a locked note, while the lock is open
    add(f">Running #{w[8]}: {w[9]}", "k6", create_heading=True)
    add(f"log: {w[10]}", "k7")
    undo(add(f">Running #{w[1]}: {w[11]}", "k8"))
    again = add(f">Running #{w[8]}: {w[9]}", "k6", create_heading=True)
    assert again.repeated
    assert left(c.settings, w) == set()
    c.locks.lock()
    closed = add(f">Running #{w[8]}: {w[9]}", "k6", create_heading=True)
    assert (closed.repeated, closed.line, closed.heading, closed.before) == (True, "", None, None)
    conn = connect(c.settings.db_path)
    rows = conn.execute("SELECT details FROM audit_log WHERE entity_type = 'note_line'").fetchall()
    conn.close()
    assert len(rows) == 8
    allowed = {"request", "print", "note_id", "rev", "at", "clock"}
    allowed |= {"under_heading", "made_note", "made_heading"}
    for (details,) in rows:
        kept = json.loads(details)
        assert set(kept) == allowed
        assert all(isinstance(kept[k], bool) for k in ("under_heading", "made_heading"))
