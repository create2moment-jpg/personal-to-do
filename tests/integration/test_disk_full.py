"""A full disk is said in plain words, nothing is lost by it, and the app goes on by itself.

``small_disk`` is a real file system of 40 MB that really fills up; it needs the right to mount one.
Where that is not given, the same is checked with the errors raised where SQLite and the system
raise them.
"""

from __future__ import annotations

import errno
import shutil
import sqlite3
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos import cli
from ppos.infrastructure import backup, db, disk_space
from ppos.infrastructure.config import Settings
from ppos.infrastructure.disk_space import LOW, MB, DiskSpace
from ppos_api.main import create_app

GB = 1000 * MB
Usage = type(shutil.disk_usage("/"))


@pytest.fixture
def small_disk(tmp_path: Path) -> Iterator[Path]:
    disk = tmp_path / "disk"
    disk.mkdir()
    made = sys.platform == "linux" and shutil.which("mount") is not None
    made = (
        made
        and not subprocess.run(
            ["mount", "-t", "tmpfs", "-o", "size=40m", "tmpfs", str(disk)],
            capture_output=True,
            check=False,
        ).returncode
    )
    if not made:
        pytest.skip("no right to mount a small disk here (the errors are raised by hand below)")
    try:
        yield disk
    finally:
        subprocess.run(["umount", "-l", str(disk)], check=True)


def fill(disk: Path) -> Path:
    """Not one byte stays free."""
    big = disk / "other people's film"
    with big.open("ab", buffering=0) as f:
        for size in (1 << 20, 4096, 1):
            try:
                while f.write(b"x" * size):
                    pass
            except OSError as exc:
                assert exc.errno == errno.ENOSPC
    assert shutil.disk_usage(disk).free == 0
    return big


def app_on(data: Path) -> TestClient:
    app = create_app(Settings(local_data_dir=data, require_pairing=False))
    auth = {"Authorization": f"Bearer {app.state.api_token}"}
    return TestClient(app, base_url="http://127.0.0.1", headers=auth)


# ------------------------------------------------------------------------- a disk that is full
def test_the_running_app_says_it_and_goes_on_when_there_is_space(small_disk: Path) -> None:
    data = small_disk / "data"
    client = app_on(data)
    kept = client.post("/api/notes", json={"title": "Kept", "body": "every word"}).json()["id"]
    (data / "backups" / "ppos-20260101T000000Z-manual.tar.gz").write_bytes(b"0" * 3 * MB)
    film = fill(small_disk)
    for _ in range(2):  # and it stays that way, for reading too
        for r in (
            client.get("/api/tasks"),
            client.post("/api/tasks", json={"title": "New"}),
            client.patch(f"/api/notes/{kept}", json={"body": "other words"}),
            client.post("/api/notes/attachments", content=b"\x89PNG\r\n\x1a\n" + b"0" * 9000),
        ):
            assert r.status_code == 507, r.text
            assert r.json()["error"] == "DiskFull"
            assert f"The disk is full (the one with “{data}”)" in r.json()["detail"]
            assert f"1 backup, 3 MB (“{data / 'backups'}”)" in r.json()["help"]
        health = client.get("/api/health")
        assert health.status_code == 200
        assert "The disk is full" in health.json()["disk_full"]
        assert health.json()["disk_low"] is None
    before = sorted(p for p in data.rglob("*") if "ppos.sqlite3-" not in p.name)

    film.unlink()
    assert client.get("/api/health").json()["disk_full"] is None  # no restart
    assert client.get(f"/api/notes/{kept}").json()["body"] == "every word"
    assert client.post("/api/tasks", json={"title": "New"}).status_code == 201
    after = [p for p in data.rglob("*") if "ppos.sqlite3-" not in p.name]
    assert set(before) <= set(after)  # nothing was deleted
    with sqlite3.connect(data / "db" / "ppos.sqlite3") as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


def test_a_save_that_is_too_big_for_the_rest(small_disk: Path) -> None:
    """SQLITE_FULL: there is room to read and for small things, but not for this."""
    client = app_on(small_disk / "data")
    film = fill(small_disk)
    with film.open("r+b") as f:
        f.truncate(film.stat().st_size - 3 * MB)
    note = {"title": "Long", "body": "words " * 330_000}
    assert client.post("/api/notes", json=note).status_code == 507
    assert client.get("/api/notes").json() == []  # whole or not at all
    assert "The disk is full" in client.get("/api/health").json()["disk_full"]
    film.unlink()
    assert client.get("/api/health").json()["disk_full"] is None
    assert client.post("/api/notes", json=note).status_code == 201


def test_the_command_line_says_it_and_a_first_start_is_not_half_done(
    small_disk: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    import uvicorn

    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: None)
    old = small_disk / "old"
    app_on(old).post("/api/tasks", json={"title": "Kept"})
    film = fill(small_disk)
    for data in (old, small_disk / "new"):
        for command in (["serve", "--port", "0", "--no-open"], ["migrate", "up"], ["doctor"]):
            capsys.readouterr()
            code = cli.main(["--data-dir", str(data), *command])
            said = capsys.readouterr()
            assert "The disk is full" in said.out + said.err, (data, command)
            assert "permissions" not in said.err and "Traceback" not in said.err
            assert code == 1
    assert cli.main(["--data-dir", str(old), "backup"]) == 1
    assert "not enough free disk space" in capsys.readouterr().err
    film.unlink()
    for data in (old, small_disk / "new"):
        assert cli.main(["--data-dir", str(data), "serve", "--port", "0", "--no-open"]) == 0
    assert [t["title"] for t in app_on(old).get("/api/tasks").json()] == ["Kept"]


def test_the_choice_about_automatic_backups_survives(small_disk: Path) -> None:
    settings = Settings(local_data_dir=small_disk / "data")
    backup.set_auto_settings(settings, enabled=False, keep=9)
    fill(small_disk)
    with pytest.raises(OSError, match="No space"):
        backup.set_auto_settings(settings, enabled=True, keep=3)
    assert backup.auto_settings(settings) == {"enabled": False, "keep": 9}


# --------------------------------------------------------- the same, with the errors made by hand
def sqlite_error(code: int, text: str) -> sqlite3.OperationalError:
    exc = sqlite3.OperationalError(text)
    exc.sqlite_errorcode = code
    return exc


FULL = sqlite_error(sqlite3.SQLITE_FULL, "database or disk is full")
IO = sqlite_error(sqlite3.SQLITE_IOERR | (19 << 8), "disk I/O error")  # ..._SHMSIZE


def free(monkeypatch: pytest.MonkeyPatch, left: int, total: int = 500 * GB) -> None:
    monkeypatch.setattr(shutil, "disk_usage", lambda _: Usage(total, total - left, left))


@pytest.mark.parametrize(
    ("exc", "left", "full"),
    [
        (OSError(errno.ENOSPC, "No space left on device"), 50 * GB, True),
        (FULL, 5 * MB, True),
        (sqlite3.OperationalError("database or disk is full"), 5 * MB, True),  # Python 3.10
        (IO, 1000, True),
        (sqlite3.OperationalError("disk I/O error"), 1000, True),
        (IO, 5 * GB, False),  # a bad disk
        (sqlite3.OperationalError("disk I/O error"), 5 * GB, False),
        (sqlite_error(sqlite3.SQLITE_BUSY, "database is locked"), 0, False),
        (sqlite_error(sqlite3.SQLITE_CORRUPT, "malformed"), 0, False),
        (OSError(errno.EIO, "Input/output error"), 0, False),
        (PermissionError(errno.EACCES, "Permission denied"), 0, False),
        (ValueError("disk I/O error"), 0, False),
    ],
)
def test_only_a_full_disk_is_called_full(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, exc: Exception, left: int, full: bool
) -> None:
    free(monkeypatch, left)
    assert (DiskSpace(settings).failed(exc) is not None) is full


def test_requests_with_errors_made_by_hand(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = settings.model_copy(update={"require_pairing": False})
    app = create_app(settings)
    auth = {"Authorization": f"Bearer {app.state.api_token}"}
    client = TestClient(
        app, base_url="http://127.0.0.1", headers=auth, raise_server_exceptions=False
    )

    def broken(exc: Exception, left: int) -> int:
        def refuse(*_: Any) -> None:
            raise exc

        with monkeypatch.context() as m:
            free(m, left)
            m.setattr("ppos.infrastructure.sqlite_repos.connect", refuse)
            return client.get("/api/tasks").status_code

    assert broken(IO, 0) == 507
    assert broken(OSError(errno.ENOSPC, "No space left on device"), 0) == 507
    assert broken(IO, 5 * GB) == 500  # as before
    assert broken(OSError(errno.EIO, "Input/output error"), 0) == 500
    assert client.get("/api/tasks").status_code == 200


def test_which_disk_is_named(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    disk = DiskSpace(settings)
    free(monkeypatch, 5 * GB)
    stick = disk.failed(OSError(errno.ENOSPC, "No space", str(tmp_path / "stick" / "a.zip")))
    assert stick and f"“{tmp_path / 'stick'}”" in stick.message
    unknown = disk.failed(OSError(errno.ENOSPC, "No space"))
    assert unknown and "The disk is full. Nothing" in unknown.message
    free(monkeypatch, 0)
    own = disk.failed(OSError(errno.ENOSPC, "No space"))
    assert own and f"“{settings.local_data_dir}”" in own.message


def test_a_failure_is_said_for_a_minute_or_until_there_is_more_space(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = [0.0]
    disk = DiskSpace(settings, lambda: now[0])
    free(monkeypatch, 4 * MB)
    assert disk.full() is None
    disk.failed(FULL)
    now[0] = 59
    assert disk.full()
    free(monkeypatch, 9 * MB)
    assert disk.full() is None
    disk.failed(FULL)
    now[0] = 130
    assert disk.full() is None


def test_little_space_is_said_before(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    app_on(settings.local_data_dir)
    monkeypatch.setattr(disk_space, "space_for_backup", lambda _: 10 * MB)

    def low(left: int, total: int = 500 * GB) -> bool:
        free(monkeypatch, left, total)
        return DiskSpace(settings).low() is not None

    assert low(LOW - 1) and not low(LOW)
    assert low(99 * MB, GB) and not low(100 * MB, GB)  # a small disk: a tenth of it
    monkeypatch.setattr(disk_space, "space_for_backup", lambda _: 2 * GB)
    assert low(2 * GB - 1) and not low(2 * GB)  # the next backup would not fit

    free(monkeypatch, 120 * MB)
    health = app_on(settings.local_data_dir).get("/api/health").json()
    assert health["disk_full"] is None and "Only 120 MB are free" in health["disk_low"]
    assert cli.main(["--data-dir", str(settings.local_data_dir), "doctor"]) == 0
    assert "disk space:     LOW. Only 120 MB" in capsys.readouterr().out


def test_nothing_is_looked_for_where_nothing_is(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    usage = shutil.disk_usage(tmp_path)  # held still: other tests write to the same disk

    def disk_usage(at: Path) -> object:
        if at != tmp_path:
            raise FileNotFoundError(at)
        return usage

    monkeypatch.setattr(shutil, "disk_usage", disk_usage)
    assert db.free_space(tmp_path / "not" / "there") == usage.free
