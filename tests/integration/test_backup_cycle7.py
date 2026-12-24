"""Cycle 7 (B7-2/3/4): every safety backup findable, none deleted without asking, only the app's own
top-level items backed up, and an honest message when a file cannot be READ."""

import gzip
import os
import tarfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure.backup import (
    BackupError,
    backup_kind,
    create_backup,
    list_backups,
    prune_backups,
    prune_safety_backups,
)
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_connections
from ppos_api.main import create_app


def _app(settings: Settings) -> TestClient:
    app = create_app(settings)
    return TestClient(
        app,
        base_url="http://127.0.0.1",
        headers={"Authorization": f"Bearer {app.state.api_token}"},
    )


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web")


def _aged(settings: Settings, label: str, days: int) -> str:
    settings.backups_dir.mkdir(parents=True, exist_ok=True)
    t = datetime.now(timezone.utc) - timedelta(
        days=days, seconds=len(list(settings.backups_dir.iterdir()))
    )
    p = settings.backups_dir / f"ppos-{t:%Y%m%dT%H%M%S}{len(label):02d}Z-{label}.tar.gz"
    p.write_bytes(b"x" * 100)
    os.utime(p, (t.timestamp(), t.timestamp()))
    return p.name


def test_old_safety_backups_survive_keep_n_the_daily_backup_and_a_restore(
    settings: Settings,
) -> None:
    with _app(settings) as c:
        made = [_aged(settings, "before-restore", 100 - i) for i in range(8)]
        _aged(settings, "auto", 3)
        r = c.put("/api/backup/auto", json={"enabled": True, "keep": 1, "confirm_prune": True})
        assert r.status_code == 200, r.text
        c.put(
            "/api/backup/auto", json={"enabled": True, "keep": 30}
        )  # raising keep deletes nothing
        c.get("/api/backup")  # the daily backup is taken here
        archive = create_backup(settings, label="base").path
        assert (
            c.post("/api/backup/restore", json={"name": archive.name, "confirm": True}).status_code
            == 200
        )
        names = {b.name for b in list_backups(settings)}
        assert set(made) <= names  # not one of the 8 old safety backups went
    close_connections(settings.db_path)


def test_prune_backups_only_touches_automatic_ones(settings: Settings) -> None:
    safety = _aged(settings, "before-restore", 200)
    manual = _aged(settings, "app", 200)
    for d in (5, 6, 7):
        _aged(settings, "auto", d)
    assert prune_backups(settings, 1) == 2
    names = {b.name for b in list_backups(settings)}
    assert {safety, manual} <= names


def test_status_lists_every_safety_backup_with_its_kind_and_offers_the_clean_up(
    settings: Settings,
) -> None:
    with _app(settings) as c:
        for i in range(12):
            _aged(settings, "before-restore", 40 + i)
        _aged(settings, "before-put-back", 1)
        _aged(settings, "auto", 1)
        _aged(settings, "app", 2)
        st = c.get("/api/backup").json()
        rows = {b["name"]: b for b in st["backups"]}
        assert len(rows) == st["count"] >= 15  # all of them, not the newest 8 or 20
        assert st["safety_count"] == 13
        kinds = {b["kind"] for b in rows.values()}
        assert {"before-restore", "before-put-back", "automatic", "manual"} <= kinds
        assert st["last"]["kind"] in (
            "automatic",
            "manual",
        )  # a safety backup is not "your last backup"
        assert st["last_safety"]["safety"] is True
        old = {b["name"] for b in st["safety_old"]}
        assert len(old) == 10  # older than 30 days and not among the newest three
        # nothing is deleted without confirming exactly what was shown
        assert c.post("/api/backup/safety/clean", json={"names": sorted(old)}).status_code == 422
        assert (
            c.post("/api/backup/safety/clean", json={"confirm": True, "names": []}).status_code
            == 409
        )
        r = c.post("/api/backup/safety/clean", json={"confirm": True, "names": sorted(old)})
        assert r.status_code == 200 and r.json()["safety_count"] == 3
    close_connections(settings.db_path)


def test_prune_safety_backups_is_only_the_explicit_clean_up(settings: Settings) -> None:
    for i in range(5):
        _aged(settings, "before-restore", 60 + i)
    assert prune_safety_backups(settings) == 2
    assert backup_kind("ppos-20261201T100000Z-before-put-back.tar.gz") == "before-put-back"


def test_foreign_top_level_entries_are_left_out_of_a_backup_and_named(settings: Settings) -> None:
    with _app(settings):
        pass
    close_connections(settings.db_path)
    root = settings.local_data_dir
    (root / ".Trash-0").mkdir()
    (root / ".Trash-0" / "info").write_text("trashed")
    (root / "lost+found").mkdir()
    (root / "someones-file.txt").write_text("not ours")
    (root / "notes" / "keep.md").write_text("ours")
    info = create_backup(settings, label="check")
    with tarfile.open(info.path) as tar:
        members = tar.getnames()
    assert not any(n.startswith((".Trash-0", "lost+found", "someones-file")) for n in members)
    assert "notes/keep.md" in members
    with _app(settings) as c:
        assert {".Trash-0", "lost+found", "someones-file.txt"} <= set(
            c.get("/api/backup").json()["foreign_entries"]
        )
    close_connections(settings.db_path)


@pytest.mark.skipif(os.name != "posix" or os.geteuid() == 0, reason="needs a non-root POSIX user")
def test_an_unreadable_own_file_says_it_cannot_read_not_write(settings: Settings) -> None:
    with _app(settings):
        pass
    close_connections(settings.db_path)
    secret = settings.local_data_dir / "notes" / "locked.md"
    secret.write_text("x")
    secret.chmod(0)
    try:
        with pytest.raises(BackupError) as e:
            create_backup(settings, label="x")
        assert "could not read" in str(e.value) and "notes/locked.md" in str(e.value)
        assert "allowed to write" not in str(e.value)
    finally:
        secret.chmod(0o600)


def test_a_read_failure_on_one_file_names_the_file_and_says_read(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ppos.infrastructure import backup as backup_mod

    with _app(settings):
        pass
    close_connections(settings.db_path)
    (settings.local_data_dir / "notes" / "other-user.md").write_text("x")
    real = backup_mod._sha256

    def deny(path: Path) -> str:
        if path.name == "other-user.md":
            raise PermissionError(13, "Permission denied", str(path))
        return real(path)

    monkeypatch.setattr(backup_mod, "_sha256", deny)
    with pytest.raises(BackupError) as e:
        create_backup(settings, label="x")
    assert "could not read" in str(e.value) and "notes/other-user.md" in str(e.value)
    assert "allowed to write" not in str(e.value)


def test_a_backup_is_compressed_at_gzip_level_6_not_the_slowest(settings: Settings) -> None:
    """Level 9 takes much longer for a file hardly any smaller: a backup is made every day."""
    with _app(settings):
        pass
    close_connections(settings.db_path)
    real = gzip.GzipFile.__init__
    levels: list[int] = []

    def seen(self: gzip.GzipFile, *args: object, **kwargs: object) -> None:
        real(self, *args, **kwargs)  # type: ignore[arg-type]
        if self.mode == gzip.WRITE:  # type: ignore[attr-defined]
            levels.append(args[2] if len(args) > 2 else kwargs.get("compresslevel", 9))  # type: ignore[arg-type]

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(gzip.GzipFile, "__init__", seen)
        info = create_backup(settings, label="level")
    assert levels == [6]
    assert info.path.read_bytes()[:2] == b"\x1f\x8b"  # the same format: older versions open it
