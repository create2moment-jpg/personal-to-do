"""`ppos restore` and `ppos restore --undo`: they show what is at stake, ask, refuse while the app
runs, and never delete."""

import json
import shutil
import socket
import sqlite3
import subprocess
import sys
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos import cli
from ppos.infrastructure.backup import create_backup, previous_copies
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_connections
from ppos_api.main import create_app


def _post(settings: Settings, path: str, body: dict[str, str]) -> None:
    with TestClient(create_app(settings), base_url="http://127.0.0.1") as c:
        r = c.post(path, json=body)
        assert r.status_code == 201, r.text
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
    _post(settings, "/api/tasks", {"title": "in the backup"})
    archive = create_backup(settings, label="base").path
    archive = Path(shutil.move(archive, tmp_path / archive.name))
    _post(settings, "/api/tasks", {"title": "made after the backup"})
    yield settings, archive
    close_connections(settings.db_path)


def _run(settings: Settings, *args: str) -> int:
    return cli.main(["--data-dir", str(settings.local_data_dir), *args])


def _answer(monkeypatch: pytest.MonkeyPatch, *answers: str) -> list[str]:
    asked: list[str] = []
    left = list(answers)

    def ask(prompt: str = "") -> str:
        asked.append(prompt)
        return left.pop(0)

    monkeypatch.setattr(cli, "_interactive", lambda: True)
    monkeypatch.setattr("builtins.input", ask)
    return asked


def _set_aside(settings: Settings) -> list[Path]:
    return [p for p, _ in previous_copies(settings)]


# ------------------------------------------------------------------ ppos restore
def test_restore_shows_both_sides_and_needs_a_typed_yes(
    seeded: tuple[Settings, Path],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    settings, archive = seeded
    _post(settings, "/api/notes", {"title": "secret title", "body": "x"})
    with closing(sqlite3.connect(settings.db_path)) as conn, conn:
        conn.execute("UPDATE notes SET locked = 1")
    asked = _answer(monkeypatch, "y")
    assert _run(settings, "restore", str(archive)) == 1
    out = capsys.readouterr().out
    assert len(asked) == 1 and "nothing was changed" in out
    assert str(settings.local_data_dir) in out and str(archive) in out
    assert "notes: 1 (1 locked)" in out and "tasks: 2," in out and "tasks: 1," in out
    assert "boards: 0" in out and out.count("last change 20") >= 3
    assert "secret title" not in out and "made after" not in out
    assert "made after the backup" in _titles(settings.db_path)

    _answer(monkeypatch, "yes")
    assert _run(settings, "restore", str(archive)) == 0
    out = capsys.readouterr().out
    assert _titles(settings.db_path) == {"in the backup"}
    assert f"--data-dir {settings.local_data_dir} restore --undo" in out


def test_force_shows_the_same_and_does_not_ask(
    seeded: tuple[Settings, Path],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    settings, archive = seeded
    asked = _answer(monkeypatch)
    assert _run(settings, "restore", str(archive), "--force") == 0
    out = capsys.readouterr().out
    assert not asked and "tasks: 2," in out and "tasks: 1," in out


def test_without_a_terminal_and_without_force_nothing_happens(
    seeded: tuple[Settings, Path],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    settings, archive = seeded
    monkeypatch.setattr(cli, "_interactive", lambda: False)
    assert _run(settings, "restore", str(archive)) == 1
    assert "--force" in capsys.readouterr().err
    assert "made after the backup" in _titles(settings.db_path)


class _FakeApp:
    """Another process whose number and open port stand in ``server.json``."""

    def __init__(self, settings: Settings) -> None:
        self.path = settings.local_data_dir / "config" / "server.json"
        self.process = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        self.port = socket.create_server(("127.0.0.1", 0))

    def start(self, **more: str) -> None:
        info = {"pid": self.process.pid, "host": "127.0.0.1", "port": self.port.getsockname()[1]}
        self.path.write_text(json.dumps(info | more), encoding="utf-8")

    def stop(self) -> None:
        self.port.close()
        self.process.kill()
        self.process.wait()


@pytest.fixture
def app_mark(seeded: tuple[Settings, Path]) -> Iterator[_FakeApp]:
    fake = _FakeApp(seeded[0])
    yield fake
    fake.stop()


@pytest.mark.parametrize("force", [["--force"], []])
def test_restore_refuses_while_the_app_runs(
    seeded: tuple[Settings, Path],
    app_mark: _FakeApp,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    force: list[str],
) -> None:
    settings, archive = seeded
    asked = _answer(monkeypatch, "yes")
    app_mark.start()
    assert _run(settings, "restore", str(archive), *force) == 1
    assert not asked and "is running" in capsys.readouterr().err
    assert "made after the backup" in _titles(settings.db_path)


def test_restore_asks_again_whether_the_app_runs_after_the_yes(
    seeded: tuple[Settings, Path],
    app_mark: _FakeApp,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    settings, archive = seeded
    monkeypatch.setattr(cli, "_interactive", lambda: True)
    monkeypatch.setattr("builtins.input", lambda _p="": app_mark.start() or "yes")
    assert _run(settings, "restore", str(archive)) == 1
    assert "is running" in capsys.readouterr().err
    assert "made after the backup" in _titles(settings.db_path)
    assert not _set_aside(settings)


@pytest.mark.skipif(not Path("/proc").is_dir(), reason="needs the start time of a process")
def test_the_mark_of_a_crashed_app_does_not_block(
    seeded: tuple[Settings, Path], app_mark: _FakeApp
) -> None:
    settings, archive = seeded
    # its number belongs to another process now, and another app answers on the port
    app_mark.start(process=f"{app_mark.process.pid}-1")
    assert _run(settings, "restore", str(archive), "--force") == 0


# ------------------------------------------------------------------ ppos restore --undo
def _files(root: Path) -> set[bytes]:
    return {
        p.read_bytes()
        for p in root.rglob("*")
        if p.is_file() and p.parent.name in ("note-files", "backups")
    }


@pytest.fixture
def set_aside(seeded: tuple[Settings, Path]) -> tuple[Settings, Path]:
    settings, _ = seeded
    folder = settings.local_data_dir.with_name("data.pre-restore-20260101T000000Z")
    shutil.copytree(settings.local_data_dir, folder)
    with closing(sqlite3.connect(folder / "db" / "ppos.sqlite3")) as conn, conn:
        conn.execute("UPDATE tasks SET title = 'set aside' WHERE title = 'in the backup'")
    return settings, folder


def test_undo_swaps_back_by_renames_and_deletes_nothing(
    seeded: tuple[Settings, Path],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    settings, archive = seeded
    (settings.local_data_dir / "note-files").mkdir(exist_ok=True)
    (settings.local_data_dir / "note-files" / "kept").write_bytes(b"a picture")
    assert _run(settings, "restore", str(archive), "--force") == 0
    (first,) = _set_aside(settings)
    inode = (first / "db" / "ppos.sqlite3").stat().st_ino
    later = create_backup(settings, label="later").path.name
    before = _files(settings.local_data_dir.parent)
    capsys.readouterr()

    _answer(monkeypatch, "no")
    assert _run(settings, "restore", "--undo") == 1
    assert _titles(settings.db_path) == {"in the backup"}
    _answer(monkeypatch, "yes")
    assert _run(settings, "restore", "--undo") == 0
    out = capsys.readouterr().out
    assert "made after the backup" in _titles(settings.db_path)
    assert settings.db_path.stat().st_ino == inode  # renamed, not copied
    assert before <= _files(settings.local_data_dir.parent)
    assert (settings.backups_dir / later).is_file()
    (second,) = _set_aside(settings)
    assert _titles(second / "db" / "ppos.sqlite3") == {"in the backup"}
    assert f"{settings.local_data_dir} now holds" in out and "Settings" in out

    assert _run(settings, "restore", "--undo", "--force") == 0  # and back again
    assert _titles(settings.db_path) == {"in the backup"}


def test_force_never_renames_a_folder_the_person_named(
    set_aside: tuple[Settings, Path],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    settings, folder = set_aside
    mine = folder.rename(folder.with_name("data.pre-restore-keep-this"))
    assert _run(settings, "restore", "--undo", "--force") == 1
    assert mine.is_dir() and str(mine) in capsys.readouterr().err
    _answer(monkeypatch, "yes")
    assert _run(settings, "restore", "--undo") == 0
    assert "set aside" in _titles(settings.db_path)


def test_undo_takes_the_newest_folder_the_app_named(
    set_aside: tuple[Settings, Path],
) -> None:
    settings, older = set_aside
    newer = older.with_name("data.pre-restore-20260202T000000Z-1")
    shutil.copytree(older, newer)
    mine = older.with_name("data.pre-restore-zzz")
    shutil.copytree(older, mine)
    assert _run(settings, "restore", "--undo", "--force") == 0
    assert not newer.exists() and older.is_dir() and mine.is_dir()


def test_nothing_to_undo_is_said(
    seeded: tuple[Settings, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    assert _run(seeded[0], "restore", "--undo", "--force") == 1
    assert "nothing to undo" in capsys.readouterr().err
