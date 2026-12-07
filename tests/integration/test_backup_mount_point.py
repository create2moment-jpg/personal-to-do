"""B5-1/B5-4: backups and restore where the data folder cannot be renamed or its parent is
read-only (a Docker bind mount at /data), and readable, never-500 backup errors."""

import errno
import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure import backup as backup_mod
from ppos.infrastructure.backup import (
    BackupError,
    checked_backup_for,
    create_backup,
    journal_path,
    list_backups,
    previous_copies,
    recover_interrupted_restore,
    restore_into_running_app,
)
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_all_connections, connect
from ppos_api.main import create_app


class Crash(BaseException):
    """Stands in for kill -9."""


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
    settings = Settings(local_data_dir=tmp_path / "mnt" / "data", web_dist_dir=tmp_path / "no-web")
    with _app(settings) as c:
        c.post("/api/tasks", json={"title": "in the backup"})
        archive = create_backup(settings, label="base").path
        c.post("/api/tasks", json={"title": "made after the backup"})
    close_all_connections()
    yield settings, archive


def _read_only_parent(monkeypatch: pytest.MonkeyPatch, settings: Settings) -> None:
    """The container's "/": the parent cannot be written (tests run as root, so simulate it)."""
    parent = settings.local_data_dir.parent
    real = backup_mod._parent_writable
    monkeypatch.setattr(backup_mod, "_parent_writable", lambda p: False if p == parent else real(p))

    real_mkdtemp = backup_mod.tempfile.mkdtemp

    def guarded(*a: object, **kw: object) -> str:
        if kw.get("dir") == parent:
            raise PermissionError(errno.EACCES, "Permission denied", str(parent))
        return real_mkdtemp(*a, **kw)  # type: ignore[arg-type]

    monkeypatch.setattr(backup_mod.tempfile, "mkdtemp", guarded)


def _mount_point(monkeypatch: pytest.MonkeyPatch, settings: Settings) -> list[Path]:
    """The data folder is a mount point: renaming it is EBUSY; items inside it rename fine."""
    root = settings.local_data_dir
    real_ismount = os.path.ismount
    monkeypatch.setattr(os.path, "ismount", lambda p: Path(p) == root or real_ismount(p))
    refused: list[Path] = []
    real_rename = Path.rename

    def rename(self: Path, target: str | Path) -> Path:
        if self == root:
            refused.append(self)
            raise OSError(errno.EBUSY, "Device or resource busy", str(self))
        return real_rename(self, target)

    monkeypatch.setattr(Path, "rename", rename)
    return refused


def test_backup_works_when_the_parent_is_read_only(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, _ = seeded
    parent = settings.local_data_dir.parent
    _read_only_parent(monkeypatch, settings)
    before = sorted(p.name for p in parent.iterdir())
    with _app(settings) as c:
        r = c.post("/api/backup", json={})
        assert r.status_code == 201, r.text
        assert (
            c.post("/api/backup", json={"passphrase": "a long enough passphrase"}).status_code
            == 201
        )
        assert c.get("/api/backup").status_code == 200
    assert sorted(p.name for p in parent.iterdir()) == before  # nothing was written beside it
    assert not list(settings.local_data_dir.glob(".staging-*"))  # and scratch inside is cleaned
    # the scratch folder is never part of a backup
    import tarfile

    newest = settings.backups_dir / list_backups(settings)[-1].name
    with tarfile.open(newest) as tar:
        assert not [m.name for m in tar.getmembers() if ".staging-" in m.name]


def test_staging_dir_can_be_configured(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings, _ = seeded
    scratch = tmp_path / "scratch"
    monkeypatch.setenv("PPOS_STAGING_DIR", str(scratch))
    seen: list[Path] = []
    real = backup_mod.stage_dir
    monkeypatch.setattr(backup_mod, "stage_dir", lambda s, k: seen.append(real(s, k)) or seen[-1])
    create_backup(settings, label="app")
    assert seen and seen[0].parent == scratch


@pytest.mark.parametrize("simulate", ["read_only_parent", "mount_point"])
def test_restore_swaps_the_contents_when_the_folder_cannot_be_renamed(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch, simulate: str
) -> None:
    settings, archive = seeded
    root = settings.local_data_dir
    refused: list[Path] = []
    if simulate == "read_only_parent":
        _read_only_parent(monkeypatch, settings)
    else:
        refused = _mount_point(monkeypatch, settings)
    with _app(settings) as c:
        r = c.post("/api/backup/restore", json={"name": archive.name, "confirm": True})
        assert r.status_code == 200, r.text
        assert _titles(settings) == {"in the backup"}
        assert c.get("/api/tasks").status_code == 200
        out = c.get("/api/backup").json()
        # safety backup proven good -> the old copy is gone; the backups survive in place
        assert out["count"] >= 2 and out["previous_copies"] == []
    assert refused == []  # the data folder itself was never renamed
    assert not journal_path(settings).exists()
    assert not list(root.glob(".staging-*")) and not list(root.glob(".restore-*"))
    assert [p.name for p in root.parent.iterdir()] == ["data"]


def test_a_kept_copy_inside_a_mount_point_can_be_put_back(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, archive = seeded
    _mount_point(monkeypatch, settings)
    monkeypatch.setattr(backup_mod, "_safety_is_good", lambda *a, **k: False)  # so the copy is kept
    with _app(settings) as c:
        assert (
            c.post("/api/backup/restore", json={"name": archive.name, "confirm": True}).status_code
            == 200
        )
        copies = c.get("/api/backup").json()["previous_copies"]
        assert len(copies) == 1 and copies[0]["name"].startswith(".pre-restore-")
        assert _titles(settings) == {"in the backup"}
        name = copies[0]["name"]
        r = c.post(f"/api/backup/previous/{name}/put-back", json={"confirm": True})
        assert r.status_code == 200, r.text
        assert "made after the backup" in _titles(settings)
        kept = c.get("/api/backup").json()["previous_copies"]
        assert len(kept) == 1  # what was current before the put-back is offered in turn
        assert kept[0]["name"] != name
        # a backup of the live data never carries previous-data folders
        info = create_backup(settings, label="after")
        import tarfile

        with tarfile.open(info.path) as tar:
            assert not [m.name for m in tar.getmembers() if ".pre-restore-" in m.name]


@pytest.mark.parametrize(
    ("step", "outcome", "restored"),
    [
        ("staged", "unchanged", False),
        ("aside", "rolled_back", False),
        ("live", "completed", True),
        ("finished", "completed", True),
    ],
)
def test_crash_at_every_step_of_a_contents_swap(
    seeded: tuple[Settings, Path],
    monkeypatch: pytest.MonkeyPatch,
    step: str,
    outcome: str,
    restored: bool,
) -> None:
    settings, archive = seeded
    _mount_point(monkeypatch, settings)

    def boom(at: str) -> None:
        if at == step:
            raise Crash(at)

    monkeypatch.setattr(backup_mod, "_checkpoint", boom)
    with pytest.raises(Crash):
        restore_into_running_app(settings, archive)
    monkeypatch.setattr(backup_mod, "_checkpoint", lambda at: None)
    assert journal_path(settings).exists()
    with _app(settings) as c:
        assert not journal_path(settings).exists()
        titles = _titles(settings)
        assert "in the backup" in titles
        assert ("made after the backup" in titles) is (not restored)
        assert c.get("/api/backup").json()["restore_notice"]["outcome"] == outcome
    assert not list(settings.local_data_dir.glob(".staging-*"))


def test_a_kill_between_any_two_item_moves_leaves_a_whole_workspace(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Kill at the Nth rename of the swap, for every N: old or new data, never a mix."""
    import shutil

    settings, archive = seeded
    root = settings.local_data_dir
    _mount_point(monkeypatch, settings)
    base = Path.rename  # refuses to rename the mount point itself
    seen_outcomes: set[str] = set()
    for nth in range(1, 60):
        count = {"n": 0}

        def counting(
            self: Path, target: str | Path, _n: dict[str, int] = count, _at: int = nth
        ) -> Path:
            if root in (self.parent, Path(target).parent):
                _n["n"] += 1
                if _n["n"] == _at:
                    raise Crash(_at)
            return base(self, target)

        monkeypatch.setattr(Path, "rename", counting)
        crashed = False
        try:
            restore_into_running_app(settings, archive)
        except Crash:
            crashed = True
        monkeypatch.setattr(Path, "rename", base)
        close_all_connections()
        result = recover_interrupted_restore(settings)
        titles = _titles(settings)
        both = {"in the backup", "made after the backup"}
        assert titles in ({"in the backup"}, both), (nth, titles)
        assert settings.db_path.is_file()
        if result:
            seen_outcomes.add(result["outcome"])
        if not crashed:
            break
        if "made after the backup" not in titles:  # put the world back for the next round
            with _app(settings) as c:
                c.post("/api/tasks", json={"title": "made after the backup"})
            close_all_connections()
        for folder, _ in previous_copies(settings):
            shutil.rmtree(folder, ignore_errors=True)
    assert "rolled_back" in seen_outcomes


def test_an_ebusy_without_a_detectable_mount_is_reported_and_leaves_data_alone(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, archive = seeded
    root = settings.local_data_dir
    real_rename = Path.rename

    def rename(self: Path, target: str | Path) -> Path:
        if self == root:
            raise OSError(errno.EBUSY, "Device or resource busy", str(self))
        return real_rename(self, target)

    monkeypatch.setattr(Path, "rename", rename)
    with pytest.raises(BackupError, match="could not be swapped"):
        restore_into_running_app(settings, archive)
    monkeypatch.undo()
    assert "made after the backup" in _titles(settings)
    assert not journal_path(settings).exists()


def test_backup_failure_is_a_readable_message_not_a_500(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, _ = seeded

    def full(*a: object, **k: object) -> None:
        raise OSError(errno.ENOSPC, "No space left on device", "/data/backups/x")

    with _app(settings) as c:
        monkeypatch.setattr(backup_mod.tarfile, "open", full)
        r = c.post("/api/backup", json={})
        assert r.status_code == 400
        assert "not enough free disk space" in r.json()["detail"]
        assert "Errno" not in r.json()["detail"]


def test_get_backup_never_fails_and_shows_a_failing_automatic_backup(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, _ = seeded
    monkeypatch.setattr(backup_mod, "_auto_failure", None)
    calls: list[int] = []

    def denied(*a: object, **k: object) -> None:
        calls.append(1)
        raise PermissionError(errno.EACCES, "Permission denied", "/data/backups")

    monkeypatch.setattr(backup_mod, "create_backup", denied)
    with _app(settings) as c:
        r = c.get("/api/backup")
        assert r.status_code == 200, r.text
        assert "permission denied" in r.json()["auto_error"]["message"].lower()
        assert "Automatic backup failed" in c.get("/api/health").json()["backup_problem"]
        c.get("/api/backup")
        assert len(calls) == 1  # not retried on every look
        monkeypatch.setattr(backup_mod, "_auto_failure", None)
        monkeypatch.undo()
        assert c.get("/api/backup").json()["auto_error"] is None
    assert list_backups(settings)


def test_delete_a_backup_and_keep_n_covers_safety_backups(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    import time

    settings, archive = seeded
    with _app(settings) as c:
        for _i in range(3):  # three restores -> three safety backups
            r = c.post("/api/backup/restore", json={"name": archive.name, "confirm": True})
            assert r.status_code == 200, r.text
            time.sleep(0.02)
        out = c.get("/api/backup").json()
        safety = [b for b in out["backups"] if b["safety"]]
        assert len(safety) == 3
        # lowering "keep" asks first (it would delete safety backups too)
        r = c.put("/api/backup/auto", json={"enabled": True, "keep": 1})
        assert r.status_code == 409 and "safety backup" in r.json()["detail"]
        r = c.put("/api/backup/auto", json={"enabled": True, "keep": 1, "confirm_prune": True})
        assert sum(1 for b in r.json()["backups"] if b["safety"]) == 1
        assert any(b["name"] == archive.name for b in r.json()["backups"])  # manual: untouched
        # one backup, by name
        assert c.delete(f"/api/backup/file/{archive.name}").status_code == 200
        assert not archive.exists()
        assert c.delete(f"/api/backup/file/{archive.name}").status_code == 404
        assert c.delete("/api/backup/file/..%2Fpasswd").status_code in (404, 422)


def test_a_previous_folder_says_whether_a_checked_backup_of_it_exists(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, archive = seeded
    monkeypatch.setattr(backup_mod, "_safety_is_good", lambda *a, **k: False)
    with _app(settings) as c:
        assert (
            c.post("/api/backup/restore", json={"name": archive.name, "confirm": True}).status_code
            == 200
        )
        (copy,) = c.get("/api/backup").json()["previous_copies"]
        monkeypatch.undo()
        # the safety backup is sound: the check names it
        got = c.get(f"/api/backup/previous/{copy['name']}/check").json()
        assert got["checked_backup"].endswith("-before-restore.tar.gz")
        # damage it, and the folder has no checked backup any more
        path = settings.backups_dir / got["checked_backup"]
        path.write_bytes(path.read_bytes()[:200])
        assert c.get(f"/api/backup/previous/{copy['name']}/check").json()["checked_backup"] is None
        assert c.get("/api/backup/previous/nope/check").status_code == 404
    assert checked_backup_for(settings, copy["name"]) is None


def test_a_kill_while_the_safety_backup_is_checked_leaves_a_notice(
    seeded: tuple[Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, archive = seeded

    def killed(*a: object, **k: object) -> bool:
        raise Crash

    monkeypatch.setattr(backup_mod, "_safety_is_good", killed)
    with pytest.raises(Crash):
        restore_into_running_app(settings, archive)
    monkeypatch.undo()
    assert not journal_path(settings).exists()  # the journal is gone: only this notice tells
    with _app(settings) as c:
        assert "in the backup" in _titles(settings)
        notice = c.get("/api/backup").json()["restore_notice"]
        assert notice["outcome"] == "verify_interrupted"
        (copy,) = c.get("/api/backup").json()["previous_copies"]
        assert c.get(f"/api/backup/previous/{copy['name']}/check").json()["checked_backup"]
