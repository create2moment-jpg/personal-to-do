"""The data is restored from outside while the app runs (B-174): nothing kept in memory about the
old data is used on the new one, and no file of the new data is removed on the word of the old."""

from __future__ import annotations

import hashlib
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container, build_container
from ppos.domain.pictures import Picture
from ppos.infrastructure import backup
from ppos.infrastructure.backup import create_backup, restore_backup
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_connections
from ppos.shared.errors import LockedError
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
