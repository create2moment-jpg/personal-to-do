"""B4-1/B4-5/B4-6: a crash at any step of a restore leaves a whole workspace; backups are atomic."""

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure import backup as backup_mod
from ppos.infrastructure.backup import (
    clean_partial_backups,
    create_backup,
    journal_path,
    list_backups,
    previous_copies,
    recover_interrupted_restore,
    restore_into_running_app,
)
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_connections, connect
from ppos_api.main import create_app


class Crash(BaseException):
    """Stands in for kill -9: nothing in the restore may catch or clean up after it."""


def _app(settings: Settings) -> TestClient:
    app = create_app(settings)
    return TestClient(
        app,
        base_url="http://127.0.0.1",
        headers={"Authorization": f"Bearer {app.state.api_token}"},
    )


def _titles(settings: Settings) -> set[str]:
    conn = connect(settings.db_path)
    try:
        return {r[0] for r in conn.execute("select title from tasks")}
    finally:
        conn.close()


@pytest.fixture
def seeded(tmp_path: Path) -> Iterator[tuple[Settings, Path]]:
    settings = Settings(local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web")
    with _app(settings) as c:
        c.post("/api/tasks", json={"title": "in the backup"})
        archive = create_backup(settings, label="base").path
        c.post("/api/tasks", json={"title": "made after the backup"})
    close_connections(settings.db_path)
    yield settings, archive


@pytest.mark.parametrize(
    ("step", "outcome", "restored"),
    [
        ("staged", "unchanged", False),
        ("aside", "rolled_back", False),
        ("live", "completed", True),
        ("finished", "completed", True),
    ],
)
def test_crash_at_every_step_leaves_a_whole_workspace(
    seeded: tuple[Settings, Path],
    monkeypatch: pytest.MonkeyPatch,
    step: str,
    outcome: str,
    restored: bool,
) -> None:
    settings, archive = seeded

    def boom(at: str) -> None:
        if at == step:
            raise Crash(at)

    monkeypatch.setattr(backup_mod, "_checkpoint", boom)
    with pytest.raises(Crash):
        restore_into_running_app(settings, archive)
    monkeypatch.undo()
    assert journal_path(settings).exists()  # the crash is on record

    # the next start (create_app) resolves it before anything opens the data folder
    with _app(settings) as c:
        assert not journal_path(settings).exists()
        health = c.get("/api/health").json()
        assert health["restore_notice"] and "restore was interrupted" in health["restore_notice"]
        assert settings.db_path.is_file()
        titles = _titles(settings)
        assert "in the backup" in titles
        assert ("made after the backup" in titles) is (not restored)
        assert c.get("/api/tasks").status_code == 200
        st = c.get("/api/backup").json()
        assert st["restore_notice"]["outcome"] == outcome
        assert c.delete("/api/backup/notice").json()["restore_notice"] is None
    # no scratch folders are left beside the data folder
    assert [p.name for p in settings.local_data_dir.parent.glob(".data.tmp-*")] == []


def test_crash_after_the_swap_keeps_old_data_and_put_back_restores_it(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, archive = seeded
    monkeypatch.setattr(
        backup_mod,
        "_checkpoint",
        lambda at: (_ for _ in ()).throw(Crash()) if at == "live" else None,
    )
    with pytest.raises(Crash):
        restore_into_running_app(settings, archive)
    monkeypatch.undo()
    with _app(settings) as c:
        assert "made after the backup" not in _titles(settings)
        copies = c.get("/api/backup").json()["previous_copies"]
        assert len(copies) == 1  # the old data: offered for "Put back", not only Delete
        name = copies[0]["name"]
        assert (
            c.post(f"/api/backup/previous/{name}/put-back", json={"confirm": False}).status_code
            == 422
        )
        r = c.post(f"/api/backup/previous/{name}/put-back", json={"confirm": True})
        assert r.status_code == 200, r.text
        assert "made after the backup" in _titles(settings)
        assert r.json()["safety_backup"].endswith("-before-put-back.tar.gz")
        assert not journal_path(settings).exists()
    assert not previous_copies(settings) or all(
        (p / "db").exists() for p, _ in previous_copies(settings)
    )


def test_a_failed_rename_is_rolled_back_in_process(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, archive = seeded

    def fail(at: str) -> None:
        if at == "aside":
            raise OSError("disk went away")

    monkeypatch.setattr(backup_mod, "_checkpoint", fail)
    with pytest.raises(backup_mod.BackupError):
        restore_into_running_app(settings, archive)
    monkeypatch.undo()
    assert not journal_path(settings).exists()
    assert "made after the backup" in _titles(settings)  # old data is back where it was


def test_stale_scratch_folders_and_partial_backups_are_cleaned_on_start(tmp_path: Path) -> None:
    settings = Settings(local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web")
    with _app(settings):
        pass
    stale = tmp_path / ".data.tmp-restore-new-abc"
    stale.mkdir()
    (stale / "x").write_text("plaintext")
    partial = settings.backups_dir / "ppos-20260101T000000000000Z-app.tar.gz.partial"
    partial.write_bytes(b"cut short")
    assert list_backups(settings) == []  # never listed as a backup
    with _app(settings):
        pass
    assert not stale.exists() and not partial.exists()


def test_backup_is_written_to_a_private_partial_file_then_renamed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web")
    with _app(settings):
        pass
    seen: list[tuple[str, int]] = []
    real = backup_mod._sync

    def spy(path: Path) -> None:
        seen.append((path.name, path.stat().st_mode & 0o777))
        real(path)

    monkeypatch.setattr(backup_mod, "_sync", spy)
    info = create_backup(settings, label="app")
    assert seen and seen[0][0].endswith(".partial")
    if os.name == "posix":
        assert seen[0][1] == 0o600
    assert info.path.name.endswith(".tar.gz") and info.path.exists()
    enc = create_backup(settings, label="app", passphrase="a long enough passphrase")
    assert enc.path.name.endswith(".tar.gz.enc")
    assert [p.name for p in settings.backups_dir.glob("*.partial")] == []
    assert clean_partial_backups(settings) == 0

    def crash(path: Path) -> None:
        raise Crash

    monkeypatch.setattr(backup_mod, "_sync", crash)
    with pytest.raises(Crash):
        create_backup(settings, label="app")
    assert [p.name for p in settings.backups_dir.glob("*.partial")] == []
    assert len(list_backups(settings)) == 2


def test_recover_does_nothing_without_a_journal(tmp_path: Path) -> None:
    settings = Settings(local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web")
    assert recover_interrupted_restore(settings) is None


def test_a_corrupt_backup_is_refused_before_any_safety_backup_is_written(
    seeded: tuple[Settings, Path],
) -> None:
    import tarfile

    settings, archive = seeded
    bad = settings.backups_dir / "ppos-20260101T000000000000Z-bad.tar.gz"
    with tarfile.open(archive) as src, tarfile.open(bad, "w:gz") as dst:
        for m in src.getmembers():
            data = src.extractfile(m)
            if m.name == "db/ppos.sqlite3" and data is not None:
                raw = bytearray(data.read())
                raw[100] ^= 0xFF  # flip a byte: the checksum no longer matches
                import io

                m.size = len(raw)
                dst.addfile(m, io.BytesIO(bytes(raw)))
            else:
                dst.addfile(m, data)
    before = {b.name for b in list_backups(settings)}
    with pytest.raises(backup_mod.BackupError, match="checksum"):
        restore_into_running_app(settings, bad)
    assert {b.name for b in list_backups(settings)} == before  # no "before-restore" file
    assert "made after the backup" in _titles(settings)
    assert [p.name for p in settings.local_data_dir.parent.glob(".data.tmp-*")] == []
