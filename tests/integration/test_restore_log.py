"""Put back and restore: nothing that is only in the database's write-ahead log gets lost."""

import os
import shutil
import sqlite3
import struct
import subprocess
import sys
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos import cli
from ppos.infrastructure.backup import (
    create_backup,
    previous_copies,
    put_back_previous_copy,
    restore_backup,
    restore_into_running_app,
)
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_connections
from ppos_api.main import create_app


def _add(settings: Settings, title: str) -> None:
    with TestClient(create_app(settings), base_url="http://127.0.0.1") as c:
        assert c.post("/api/tasks", json={"title": title}).status_code == 201
    close_connections(settings.db_path)


def _titles(db: Path) -> set[str]:
    with closing(sqlite3.connect(db)) as conn:
        return {r[0] for r in conn.execute("SELECT title FROM tasks")}


@pytest.fixture
def seeded(tmp_path: Path) -> Iterator[tuple[Settings, Path]]:
    """A workspace with one task in the backup and one made after it."""
    settings = Settings(
        local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web", auth=False
    )
    _add(settings, "in the backup")
    archive = create_backup(settings, label="base").path
    archive = Path(shutil.move(archive, tmp_path / archive.name))
    _add(settings, "made after the backup")
    yield settings, archive
    close_connections(settings.db_path)


def _in_a_log(db: Path, *titles: str) -> bytes:
    """Leave ``db`` with its newest changes only in its write-ahead log: the task "in the backup"
    is renamed once per title, one commit each. Returns the log."""
    scratch = db.with_name("scratch.sqlite3")
    shutil.copyfile(db, scratch)
    old = "in the backup"
    with closing(sqlite3.connect(scratch, isolation_level=None)) as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA wal_autocheckpoint = 0")
        for title in titles:
            conn.execute("UPDATE tasks SET title = ? WHERE title = ?", (title, old))
            old = title
        shutil.copyfile(scratch, db)
        log = Path(f"{scratch}-wal").read_bytes()
    Path(f"{db}-wal").write_bytes(log)
    for p in db.parent.glob("scratch.sqlite3*"):
        p.unlink()
    return log


def _damage_the_log(db: Path) -> bytes:
    """Two commits in the log and a flipped byte in the first: both are lost."""
    raw = bytearray(_in_a_log(db, "first lost", "second lost"))
    assert struct.unpack(">I", raw[:4])[0] in (0x377F0682, 0x377F0683)
    raw[32 + 24 + 100] ^= 0xFF
    Path(f"{db}-wal").write_bytes(bytes(raw))
    return bytes(raw)


@pytest.fixture
def set_aside(seeded: tuple[Settings, Path]) -> tuple[Settings, Path]:
    settings, _ = seeded
    folder = settings.local_data_dir.with_name("data.pre-restore-20260101T000000Z")
    shutil.copytree(settings.local_data_dir, folder)
    return settings, folder


_HOLD = (
    "import sqlite3,sys,time\n"
    "c=sqlite3.connect(sys.argv[1], isolation_level=None)\n"
    "if sys.argv[2]=='reading': c.execute('BEGIN')\n"
    "c.execute('select count(*) from sqlite_master').fetchall()\n"
    "print(1,flush=True)\n"
    "time.sleep(60)\n"
)


@pytest.mark.skipif(os.name != "posix", reason="an open file cannot be renamed on Windows")
@pytest.mark.parametrize("how", ["idle", "reading"])
def test_put_back_keeps_what_is_only_in_the_log(set_aside: tuple[Settings, Path], how: str) -> None:
    settings, folder = set_aside
    db = folder / "db" / "ppos.sqlite3"
    _in_a_log(db, "only in the log")
    other = subprocess.Popen(  # another program that has the database open
        [sys.executable, "-c", _HOLD, str(db), how], stdout=subprocess.PIPE
    )
    try:
        assert other.stdout is not None
        other.stdout.readline()
        result = put_back_previous_copy(settings, folder.name)
    finally:
        other.kill()
        other.wait()
    assert "only in the log" in _titles(settings.db_path)
    assert "note" not in result  # a sound log is not called damaged


def test_the_folder_moved_aside_has_its_log_folded_in(
    seeded: tuple[Settings, Path], tmp_path: Path
) -> None:
    settings, archive = seeded
    _in_a_log(settings.db_path, "only in the log")
    aside = restore_backup(settings, archive, force=True)
    assert aside is not None
    alone = tmp_path / "alone.sqlite3"
    shutil.copyfile(aside / "db" / "ppos.sqlite3", alone)
    assert "only in the log" in _titles(alone)


def test_put_back_says_when_a_damaged_log_loses_changes(
    set_aside: tuple[Settings, Path],
) -> None:
    settings, folder = set_aside
    damaged = _damage_the_log(folder / "db" / "ppos.sqlite3")
    result = put_back_previous_copy(settings, folder.name)
    assert "log is damaged" in result["note"]
    (kept,) = (settings.local_data_dir / "db").glob("ppos.sqlite3-wal.damaged-*")
    assert kept.read_bytes() == damaged
    assert str(kept) in result["note"]
    assert "in the backup" in _titles(settings.db_path)  # what the database file itself holds


@pytest.mark.parametrize("cut", [1, 2000])
def test_a_commit_cut_short_by_a_crash_is_not_called_lost(
    set_aside: tuple[Settings, Path], cut: int
) -> None:
    settings, folder = set_aside
    db = folder / "db" / "ppos.sqlite3"
    log = _in_a_log(db, "finished", "half written")
    Path(f"{db}-wal").write_bytes(log[:-cut])
    result = put_back_previous_copy(settings, folder.name)
    assert "note" not in result
    assert "finished" in _titles(settings.db_path)


def test_the_app_restore_keeps_the_folder_whose_log_is_damaged(
    seeded: tuple[Settings, Path],
) -> None:
    settings, archive = seeded
    damaged = _damage_the_log(settings.db_path)
    result = restore_into_running_app(settings, archive)
    ((aside, _),) = previous_copies(settings)  # not removed: the log may hold what is lost
    (kept,) = (aside / "db").glob("ppos.sqlite3-wal.damaged-*")
    assert kept.read_bytes() == damaged and str(kept) in result["note"]


def test_the_command_line_says_that_the_live_log_is_damaged(
    seeded: tuple[Settings, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    settings, archive = seeded
    _damage_the_log(settings.db_path)
    where = ["--data-dir", str(settings.local_data_dir)]
    assert cli.main([*where, "restore", str(archive), "--force"]) == 0
    assert "log is damaged" in capsys.readouterr().out
    ((aside, _),) = previous_copies(settings)
    assert list((aside / "db").glob("ppos.sqlite3-wal.damaged-*"))


def test_no_room_to_check_the_safety_backup_is_no_failed_restore(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    from ppos.infrastructure import backup

    settings, archive = seeded
    real = backup.stage_dir

    def full(at: Settings, kind: str) -> Path:
        if kind == "verify":
            raise backup.BackupError("There is not enough free disk space for temporary files.")
        return real(at, kind)

    monkeypatch.setattr(backup, "stage_dir", full)
    with TestClient(create_app(settings), base_url="http://127.0.0.1"):
        result = restore_into_running_app(settings, archive)
    assert _titles(settings.db_path) == {"in the backup"}
    kept = Path(result["previous_data"])  # not proven, so not removed
    assert "made after the backup" in _titles(
        kept / settings.db_path.relative_to(settings.local_data_dir)
    )
