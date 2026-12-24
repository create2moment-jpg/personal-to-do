"""The data is restored from outside while the app runs (B-174): nothing kept in memory about the
old data is used on the new one, and no file of the new data is removed on the word of the old."""

from __future__ import annotations

import ast
import asyncio
import hashlib
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container, build_container
from ppos.domain.pictures import Picture
from ppos.infrastructure import backup, document_store
from ppos.infrastructure.backup import create_backup, restore_backup
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_connections
from ppos.infrastructure.document_store import DocumentStore
from ppos.infrastructure.restore_count import set_restore_epoch
from ppos.shared.errors import LockedError
from ppos_api import maintenance as maintenance_mod
from ppos_api.main import create_app

PW = "correct horse"
OTHER = "another secret 7"


def _png() -> bytes:
    return b"\x89PNG\r\n\x1a\n" + hashlib.sha256(b"forget").digest() * 40


def _name(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest() + ".png"


def _finish() -> None:
    for t in threading.enumerate():
        if t.name in ("ppos-pictures", "ppos-leftovers"):
            t.join(60)
            assert not t.is_alive()


def _outside(settings: Settings, archive: Path) -> None:
    """What ``ppos restore`` does: another process, so it closes none of this one's connections."""
    with pytest.MonkeyPatch.context() as other:
        other.setattr(backup, "close_connections", lambda _path: 0)
        restore_backup(settings, archive, force=True)


def _data(c: Container, lock: str) -> tuple[str, Path]:
    """A note with a picture, a backup of it: without a lock, or with one of its own."""
    c.notes.save_attachment(_png())
    note = c.notes.create(title="N", body=f"text ![p](/api/notes/files/{_name(_png())})").id
    if lock == "another lock":
        c.locks.setup(OTHER)
    archive = create_backup(c.settings, label="base").path
    moved = archive.rename(c.settings.local_data_dir.parent / f"{lock[:2]}-{archive.name}")
    close_connections(c.settings.db_path)
    return note, moved


@pytest.mark.parametrize("lock", ["no lock", "another lock"])
def test_a_note_is_not_locked_with_the_key_of_the_old_data(tmp_path: Path, lock: str) -> None:
    settings = Settings(local_data_dir=tmp_path / "data", auth=False)
    if lock == "another lock":
        elsewhere = Settings(local_data_dir=tmp_path / "elsewhere", auth=False)
        note, archive = _data(build_container(elsewhere), lock)
        client = TestClient(create_app(settings))
    else:
        client = TestClient(create_app(settings))
        note, archive = _data(client.app.state.container, lock)  # type: ignore[attr-defined]
    assert client.post("/api/lock/setup", json={"password": PW}).status_code < 300
    _outside(settings, archive)
    deadline = time.monotonic() + 30
    r = client.post(f"/api/notes/{note}/lock")
    while r.status_code == 503 and time.monotonic() < deadline:  # the timer saw the restore first
        time.sleep(0.05)
        r = client.post(f"/api/notes/{note}/lock")
    assert r.status_code == 423, r.text
    assert "text" in client.get(f"/api/notes/{note}").json()["body"]


@pytest.mark.parametrize("lock", ["no lock", "another lock"])
def test_the_key_is_checked_against_the_stored_lock(tmp_path: Path, lock: str) -> None:
    """Also with no request in between that could notice the restore."""
    settings = Settings(local_data_dir=tmp_path / "data", auth=False)
    if lock == "another lock":
        elsewhere = Settings(local_data_dir=tmp_path / "elsewhere", auth=False)
        note, archive = _data(build_container(elsewhere), lock)
        c = build_container(settings)
    else:
        c = build_container(settings)
        note, archive = _data(c, lock)
    c.locks.setup(PW)
    _outside(settings, archive)
    with pytest.raises(LockedError):
        c.notes.lock(note)
    assert "text" in c.notes.get(note).body
    assert not c.locks.is_unlocked()


@pytest.mark.parametrize("lock", ["no lock", "another lock"])
def test_originals_of_the_restored_data_are_not_removed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lock: str
) -> None:
    """The restore comes between encrypting a picture and removing the readable one."""
    settings = Settings(local_data_dir=tmp_path / "data", auth=False)
    if lock == "another lock":
        elsewhere = Settings(local_data_dir=tmp_path / "elsewhere", auth=False)
        _, archive = _data(build_container(elsewhere), lock)
        c = build_container(settings)
        c.notes.save_attachment(_png())
        note = c.notes.create(title="N", body=f"![p](/api/notes/files/{_name(_png())})").id
    else:
        c = build_container(settings)
        note, archive = _data(c, lock)
    c.locks.setup(PW)
    done: list[bool] = []
    held = c.pictures._on_the_way

    def swap_then_say() -> set[Picture]:  # asked after the look at all uses, before the removal
        if not done and c.pictures._moving.locked():
            done.append(True)
            _outside(settings, archive)
        return held()

    monkeypatch.setattr(c.pictures, "_on_the_way", swap_then_say)
    c.notes.lock(note)
    _finish()
    original = settings.local_data_dir / "note-files" / _name(_png())[:2] / _name(_png())
    assert done and original.read_bytes() == _png()


def _client(tmp_path: Path) -> tuple[TestClient, Settings]:
    settings = Settings(local_data_dir=tmp_path / "data", auth=False)
    return TestClient(create_app(settings)), settings


def _container(client: TestClient) -> Container:
    return client.app.state.container  # type: ignore[attr-defined,no-any-return]


def test_the_first_request_after_a_restore_from_outside_forgets(tmp_path: Path) -> None:
    client, settings = _client(tmp_path)
    _, archive = _data(_container(client), "no lock")
    client.post("/api/lock/setup", json={"password": PW})
    client.get("/api/tasks")
    _outside(settings, archive)
    status = client.get("/api/lock").json()
    assert not status["unlocked"] and not status["configured"]
    assert client.post("/api/tasks", json={"title": "a script"}).status_code == 201


def test_another_folder_id_alone_is_other_data(tmp_path: Path) -> None:
    client, settings = _client(tmp_path)
    client.post("/api/lock/setup", json={"password": PW})
    seen = client.get("/api/tasks").headers["X-PPOS-Data"]
    (settings.local_data_dir / "config" / "install_id").write_text("0123456789ab\n")
    r = client.post("/api/tasks", json={"title": "t"}, headers={"X-PPOS-Data": seen})
    assert r.status_code == 412
    assert not client.get("/api/lock").json()["unlocked"]


def test_when_forgetting_fails_nothing_is_served_until_it_works(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, settings = _client(tmp_path)
    _, archive = _data(_container(client), "no lock")
    _outside(settings, archive)

    def broken() -> None:
        raise OSError("no")

    monkeypatch.setattr(_container(client), "data_replaced", broken)
    for r in (client.get("/api/tasks"), client.post("/api/tasks", json={"title": "t"})):
        assert r.status_code == 503 and r.json()["detail"] == maintenance_mod.STOP_MESSAGE
    assert client.get("/api/health").status_code == 200
    monkeypatch.undo()
    assert client.get("/api/tasks").status_code == 200  # tried again


def test_the_restore_in_the_app_helps_when_forgetting_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, settings = _client(tmp_path)
    _, archive = _data(_container(client), "no lock")
    name = client.post("/api/backup", json={}).json()["created"]
    _outside(settings, archive)
    monkeypatch.setattr(_container(client), "data_replaced", lambda: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        client.post("/api/backup/restore", json={"name": name, "confirm": True})
    assert client.get("/api/tasks").status_code == 503
    monkeypatch.undo()
    r = client.post("/api/backup/restore", json={"name": name, "confirm": True})
    assert r.status_code == 200, r.text
    assert client.get("/api/tasks").status_code == 200


def test_running_writes_first_and_waiting_reads_take_no_worker(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, settings = _client(tmp_path)
    _, archive = _data(_container(client), "no lock")
    workspace = client.app.state.workspace  # type: ignore[attr-defined]
    maintenance = workspace.maintenance
    go = threading.Event()
    forgot: list[bool] = []

    def slow() -> None:
        forgot.append(True)
        go.wait(20)

    monkeypatch.setattr(_container(client), "data_replaced", slow)
    assert maintenance.begin_write()  # a write that is running
    _outside(settings, archive)

    async def run() -> None:
        transport = httpx.ASGITransport(app=client.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as web:
            reads = [asyncio.create_task(web.get("/api/tasks")) for _ in range(80)]
            await asyncio.sleep(0.3)
            assert not forgot  # it waits for the write
            write = await web.post("/api/tasks", json={"title": "t"})
            assert write.status_code == 503
            maintenance.end_write()
            await asyncio.sleep(0.3)
            assert forgot
            # a plain route runs on a worker thread: there is one for it
            assert (await asyncio.wait_for(web.get("/healthz"), 2)).status_code == 200
            go.set()
            assert {r.status_code for r in await asyncio.gather(*reads)} == {200}

    asyncio.run(run())


@pytest.mark.skipif(not Path("/proc/self/stat").exists(), reason="start times are read in /proc")
@pytest.mark.parametrize("who", ["the restore", "another process with its number"])
def test_a_killed_restore_does_not_say_try_again_for_ever(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, who: str
) -> None:
    client, settings = _client(tmp_path)
    monkeypatch.setattr(maintenance_mod, "STUCK_AFTER", 0.3)
    monkeypatch.setattr(maintenance_mod, "SWAP_WAIT", 0.1)
    monkeypatch.setattr("ppos_api.main.READ_WAITS", 0.1)
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        tag = backup.process_tag(other.pid) if who == "the restore" else f"{other.pid}-1"
        close_connections(settings.db_path)
        root = settings.local_data_dir
        root.rename(tmp_path / "aside")  # killed between the two renames
        journal = {"phase": "staged", "pid": other.pid, "tag": tag}
        (tmp_path / f".{root.name}.restore-journal.json").write_text(json.dumps(journal))
        assert client.get("/api/tasks").json()["detail"] == maintenance_mod.RESTORING_MESSAGE
        time.sleep(0.4)
        said = client.get("/api/tasks")
        stop = who != "the restore"
        assert said.status_code == 503
        assert (said.json()["detail"] == maintenance_mod.STOP_MESSAGE) is stop
        assert not root.exists()  # nothing made a new folder there
    finally:
        other.kill()
        other.wait()


def test_nothing_encrypts_around_the_lock() -> None:
    """Sealing with the key of the lock goes through ``LockService``, which compares it with the
    stored lock. New code that needs to encrypt calls ``seal`` or ``seal_bytes`` there."""
    repo = Path(__file__).parents[2]
    ciphers = {"lock_crypto.py", "backup_crypto.py", "vault_recovery.py"}
    wrong: list[str] = []
    for path in [*(repo / "packages").rglob("*.py"), *(repo / "apps" / "api").rglob("*.py")]:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            where = f"{path.name}:{getattr(node, 'lineno', 0)}"
            if isinstance(node, ast.Attribute) and path.name != "locking.py":
                on = ast.unparse(node.value)
                if node.attr in ("seal", "seal_bytes") and "crypto" in on:
                    wrong.append(where)
                if node.attr == "_crypto" and "lock" in on:
                    wrong.append(where)
            if isinstance(node, ast.alias):
                if node.name == "AESGCM" and path.name not in ciphers:
                    wrong.append(where)
                if node.name == "AesGcmLockCrypto" and path.name != "bootstrap.py":
                    wrong.append(where)
    assert not wrong


def test_a_write_never_makes_the_data_folder(tmp_path: Path) -> None:
    """Between the two renames of a restore there is none; a new one would make the restore fail."""
    root = tmp_path / "data"
    store = DocumentStore(root, "note-files")
    rel = f"note-files/{_name(_png())[:2]}/{_name(_png())}"
    with pytest.raises(OSError):
        store.write_checked(rel, _png())
    with pytest.raises(OSError):
        store.save(hashlib.sha256(_png()).hexdigest(), ".png", _png())
    set_restore_epoch(root, 3)
    assert not root.exists()
    root.mkdir()  # folders below one that is there are made
    store.write_checked(rel, _png())
    assert store.read(rel) == _png()
    assert store.save(hashlib.sha256(b"x").hexdigest(), ".png", b"x")


@pytest.mark.parametrize("when", ["before the write", "during the write"])
def test_no_readable_copy_is_put_into_restored_data(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, when: str
) -> None:
    """A lock is removed, and the restore comes as the picture is written back in the open."""
    settings = Settings(local_data_dir=tmp_path / "data", auth=False)
    elsewhere = Settings(local_data_dir=tmp_path / "elsewhere", auth=False)
    build_container(elsewhere)
    archive = create_backup(elsewhere, label="empty").path
    c = build_container(settings)
    c.notes.save_attachment(_png())
    note = c.notes.create(title="N", body=f"![p](/api/notes/files/{_name(_png())})").id
    c.locks.setup(PW)
    c.notes.lock(note)
    _finish()
    original = settings.local_data_dir / "note-files" / _name(_png())[:2] / _name(_png())
    assert not original.exists()
    done: list[bool] = []

    def swap() -> None:
        if not done:
            done.append(True)
            _outside(settings, archive)

    write, flush = DocumentStore.write_checked, os.fsync

    def late_write(store: DocumentStore, rel: str, *args: Any) -> Any:
        swap()
        return write(store, rel, *args)

    def late_flush(fd: int) -> None:
        swap()
        flush(fd)

    if when == "before the write":
        monkeypatch.setattr(DocumentStore, "write_checked", late_write)
    else:
        monkeypatch.setattr(document_store.os, "fsync", late_flush)
    c.notes.remove_lock(note)
    _finish()
    assert done and not original.exists()
    assert not list(settings.local_data_dir.rglob("*.part"))


def test_forgetting_drops_the_key_before_anything_can_fail(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, settings = _client(tmp_path)
    c = _container(client)
    _, archive = _data(c, "no lock")
    client.post("/api/lock/setup", json={"password": PW})
    _outside(settings, archive)

    def broken() -> None:
        raise OSError("no")

    monkeypatch.setattr(c.assistant, "index_held", broken)
    assert client.get("/api/tasks").status_code == 503
    assert not c.locks.is_unlocked()


def test_reading_the_lock_again_drops_the_key_first(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    container.locks.setup(PW)

    def broken() -> None:
        raise OSError("no")

    monkeypatch.setattr(container.locks, "_keys", broken)
    with pytest.raises(OSError):
        container.locks.reload()
    assert not container.locks.is_unlocked()


@pytest.mark.parametrize("state", ["forgetting failed", "a swap runs", "a page from before"])
def test_lock_now_always_locks(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, state: str) -> None:
    client, settings = _client(tmp_path)
    c = _container(client)
    client.post("/api/lock/setup", json={"password": PW})
    headers = {}
    other = None
    if state == "forgetting failed":
        client.app.state.workspace.maintenance._failed = True  # type: ignore[attr-defined]
        monkeypatch.setattr(c, "data_replaced", lambda: 1 / 0)
    elif state == "a swap runs":
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        journal = {"phase": "staged", "pid": other.pid, "tag": backup.process_tag(other.pid)}
        name = f".{settings.local_data_dir.name}.restore-journal.json"
        (tmp_path / name).write_text(json.dumps(journal))
    else:
        headers = {"X-PPOS-Build": "old", "X-PPOS-Data": "0"}
    try:
        assert c.locks.is_unlocked()
        r = client.post("/api/lock/lock", headers=headers)
        assert r.status_code == 204, r.text
        assert not c.locks.is_unlocked()
    finally:
        if other:
            other.kill()
            other.wait()
