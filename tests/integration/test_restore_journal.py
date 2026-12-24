"""A kill or a full disk at any step of a swap leaves a whole workspace and a true sentence."""

import shutil
import sqlite3
from collections.abc import Iterator
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos import cli
from ppos.infrastructure import backup as backup_mod
from ppos.infrastructure.backup import (
    checked_backup_for,
    create_backup,
    journal_path,
    previous_copies,
    put_back_previous_copy,
    recover_interrupted_restore,
    restore_backup,
    restore_into_running_app,
    undo_restore,
)
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_connections
from ppos.infrastructure.restore_count import read_restore_epoch
from ppos_api.main import create_app


class Crash(BaseException):
    """Stands in for kill -9."""


def _add(settings: Settings, title: str) -> None:
    with TestClient(create_app(settings), base_url="http://127.0.0.1") as c:
        assert c.post("/api/tasks", json={"title": title}).status_code == 201
    close_connections(settings.db_path)


def _titles(settings: Settings) -> set[str]:
    with closing(sqlite3.connect(settings.db_path)) as conn:
        return {r[0] for r in conn.execute("SELECT title FROM tasks")}


@pytest.fixture
def seeded(tmp_path: Path) -> Iterator[tuple[Settings, Path]]:
    settings = Settings(
        local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web", auth=False
    )
    _add(settings, "in the backup")
    archive = create_backup(settings, label="base").path
    archive = Path(shutil.move(archive, tmp_path / archive.name))
    _add(settings, "made after the backup")
    yield settings, archive
    close_connections(settings.db_path)


def _full_disk_at_live(monkeypatch: pytest.MonkeyPatch) -> None:
    real = backup_mod._write_journal

    def write(path: Path, data: dict[str, object]) -> None:
        if data.get("phase") == "live":
            raise OSError(28, "No space left on device")
        real(path, data)

    monkeypatch.setattr(backup_mod, "_write_journal", write)


@pytest.mark.parametrize("contents", [True, False])
def test_a_full_disk_after_the_folders_were_swapped_is_said_as_it_is(
    seeded: tuple[Settings, Path],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    contents: bool,
) -> None:
    settings, archive = seeded
    monkeypatch.setattr(backup_mod, "swaps_contents", lambda _s: contents)
    was = read_restore_epoch(settings.local_data_dir)
    _full_disk_at_live(monkeypatch)
    where = ["--data-dir", str(settings.local_data_dir)]
    assert cli.main([*where, "restore", str(archive), "--force"]) == 0
    out = capsys.readouterr().out
    assert "restored data is in place" in out and "as it was" not in out
    assert _titles(settings) == {"in the backup"}
    assert read_restore_epoch(settings.local_data_dir) == was + 1
    assert settings.backups_dir.is_dir()
    assert not journal_path(settings).exists()


@pytest.mark.parametrize("contents", [True, False])
def test_the_app_says_so_too_and_keeps_the_old_folder(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch, contents: bool
) -> None:
    settings, archive = seeded
    archive = Path(shutil.copy(archive, settings.backups_dir))
    monkeypatch.setattr(backup_mod, "swaps_contents", lambda _s: contents)
    _full_disk_at_live(monkeypatch)
    result = restore_into_running_app(settings, archive)
    assert "restored data is in place" in result["note"]
    assert result["previous_data"] and Path(result["previous_data"]).is_dir()


def test_a_kill_after_the_last_item_moved_in_is_completed(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, archive = seeded
    monkeypatch.setattr(backup_mod, "swaps_contents", lambda _s: True)
    real = backup_mod._write_journal

    def write(path: Path, data: dict[str, object]) -> None:
        if data.get("phase") == "live":
            raise Crash
        real(path, data)

    monkeypatch.setattr(backup_mod, "_write_journal", write)
    with pytest.raises(Crash):
        restore_backup(settings, archive, force=True)
    monkeypatch.setattr(backup_mod, "_write_journal", real)
    done = recover_interrupted_restore(settings)
    assert done is not None and done["outcome"] == "completed"
    assert _titles(settings) == {"in the backup"}


def _crash_at(monkeypatch: pytest.MonkeyPatch, step: str) -> None:
    def checkpoint(now: str) -> None:
        if now == step:
            raise Crash

    monkeypatch.setattr(backup_mod, "_checkpoint", checkpoint)


def _recover(monkeypatch: pytest.MonkeyPatch, settings: Settings) -> str:
    monkeypatch.setattr(backup_mod, "_checkpoint", lambda _s: None)
    done = recover_interrupted_restore(settings)
    assert done is not None
    return str(done["outcome"])


@pytest.mark.parametrize("contents", [True, False])
def test_recovery_does_not_mark_with_an_older_safety_backup(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch, contents: bool
) -> None:
    settings, archive = seeded
    monkeypatch.setattr(backup_mod, "swaps_contents", lambda _s: contents)
    create_backup(settings, label="before-restore")  # of an earlier restore
    _add(settings, "newer than that backup")
    _crash_at(monkeypatch, "live")
    with pytest.raises(Crash):
        restore_backup(settings, archive, force=True)  # makes no safety backup
    assert _recover(monkeypatch, settings) == "completed"
    ((aside, _),) = previous_copies(settings)
    assert checked_backup_for(settings, aside.name) is None


def test_recovery_marks_with_the_safety_backup_of_that_restore(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, archive = seeded
    archive = Path(shutil.copy(archive, settings.backups_dir))
    _crash_at(monkeypatch, "live")
    with pytest.raises(Crash):
        restore_into_running_app(settings, archive)
    assert _recover(monkeypatch, settings) == "completed"
    ((aside, _),) = previous_copies(settings)
    assert str(checked_backup_for(settings, aside.name)).endswith("-before-restore.tar.gz")


@pytest.mark.parametrize("contents", [True, False])
@pytest.mark.parametrize(
    ("step", "outcome", "swapped"),
    [
        ("staged", "unchanged", False),
        ("aside", "rolled_back", False),
        ("live", "completed", True),
        ("finished", "completed", True),
    ],
)
def test_a_kill_during_an_undo(
    seeded: tuple[Settings, Path],
    monkeypatch: pytest.MonkeyPatch,
    contents: bool,
    step: str,
    outcome: str,
    swapped: bool,
) -> None:
    settings, archive = seeded
    monkeypatch.setattr(backup_mod, "swaps_contents", lambda _s: contents)
    folder = restore_backup(settings, archive, force=True)
    assert folder is not None
    _crash_at(monkeypatch, step)
    with pytest.raises(Crash):
        undo_restore(settings, folder, [])
    assert _recover(monkeypatch, settings) == outcome
    assert ("made after the backup" in _titles(settings)) is swapped
    kept = [p for p, _ in previous_copies(settings) if (p / "db" / "ppos.sqlite3").is_file()]
    assert len(kept) == 1  # the other one of the two


@pytest.mark.parametrize("step", ["live", None])
def test_on_a_mount_point_the_emptied_folder_is_not_removed_with_what_it_holds(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch, step: str | None
) -> None:
    settings, _ = seeded
    monkeypatch.setattr(backup_mod, "swaps_contents", lambda _s: True)
    folder = settings.local_data_dir / ".pre-restore-20260101T000000Z"
    (folder / "db").mkdir(parents=True)
    shutil.copyfile(settings.db_path, folder / "db" / "ppos.sqlite3")
    (folder / "backups").mkdir()
    name = "ppos-20260101T000000000000Z-manual.tar.gz"
    settings.backups_dir.mkdir(exist_ok=True)
    (settings.backups_dir / name).write_bytes(b"one")
    (folder / "backups" / name).write_bytes(b"two, under the same name")
    if step:
        _crash_at(monkeypatch, step)
        with pytest.raises(Crash):
            put_back_previous_copy(settings, folder.name)
        _recover(monkeypatch, settings)
    else:
        put_back_previous_copy(settings, folder.name)
    assert (folder / "backups" / name).read_bytes() == b"two, under the same name"
