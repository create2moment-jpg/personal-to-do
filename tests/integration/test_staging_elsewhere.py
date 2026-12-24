"""B-165: with PPOS_STAGING_DIR, a crash during a copy or backup leaves an unencrypted archive in a
folder that several installations may share. Each removes what it made, and only that."""

from __future__ import annotations

import os
import subprocess
import sys
import textwrap
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure import backup
from ppos.infrastructure.backup import (
    recover_at_start,
    staging,
    staging_left,
)
from ppos.infrastructure.config import REPO_ROOT, Settings
from ppos_api.main import create_app

posix = pytest.mark.skipif(os.name != "posix", reason="kill -9 and mounts")


def installation(where: Path) -> Settings:
    settings = Settings(local_data_dir=where / "data")  # both are called "data"
    create_app(settings)
    return settings


@pytest.fixture
def shared(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    folder = tmp_path / "shared-scratch"
    folder.mkdir()
    monkeypatch.setenv("PPOS_STAGING_DIR", str(folder))
    return folder


def killed_in_a_backup(settings: Settings, step: str) -> None:
    """A real process that is killed (-9) while the unencrypted archive is in the scratch folder."""
    script = textwrap.dedent(f"""
        import os, signal, tarfile
        from pathlib import Path
        from ppos.infrastructure import backup
        from ppos.infrastructure.config import Settings
        settings = Settings(local_data_dir=Path({str(settings.local_data_dir)!r}))
        def die(*a, **k):
            os.kill(os.getpid(), signal.SIGKILL)
        if {step!r} == "packing":
            tarfile.TarFile.add = die
            backup.create_backup(settings)
        else:  # as a copy does: the finished plaintext archive, before it is encrypted
            with backup.staging(settings, "copy") as tmp:
                backup._create_backup(settings, "copy", tmp)
                die()
    """)
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(sys.path), "PYTHONDONTWRITEBYTECODE": "1"}
    done = subprocess.run([sys.executable, "-c", script], cwd=REPO_ROOT, env=env, check=False)
    assert done.returncode == -9


def archives(folder: Path) -> list[Path]:
    return [p for p in folder.rglob("*") if p.is_file() and ".tar.gz" in p.name]


@posix
@pytest.mark.parametrize("step", ["copy", "packing"])
def test_what_a_killed_process_left_is_removed_at_the_next_start(
    tmp_path: Path, shared: Path, step: str
) -> None:
    mine = installation(tmp_path / "a")
    killed_in_a_backup(mine, step)
    assert list(shared.iterdir())
    recover_at_start(mine)
    assert list(shared.iterdir()) == []
    assert staging_left(mine) == []


@posix
def test_only_its_own_is_removed_from_a_shared_folder(tmp_path: Path, shared: Path) -> None:
    a, b = installation(tmp_path / "a"), installation(tmp_path / "b")
    killed_in_a_backup(a, "copy")
    theirs = list(shared.iterdir())
    for name in (".data.tmp-copy-99999999-1-old", "ppos-scratch-notmine", "holiday photos"):
        (shared / name).mkdir()
        (shared / name / "keep.txt").write_text("not yours", encoding="utf-8")
    before = sorted(p.relative_to(shared) for p in shared.rglob("*"))

    recover_at_start(b)
    assert sorted(p.relative_to(shared) for p in shared.rglob("*")) == before

    recover_at_start(a)
    left = sorted(p.name for p in shared.iterdir())
    assert left == [".data.tmp-copy-99999999-1-old", "holiday photos", "ppos-scratch-notmine"]
    assert not any(p.exists() for p in theirs)


def test_a_folder_that_a_process_works_in_stays(
    tmp_path: Path, shared: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mine = installation(tmp_path / "a")
    with staging(mine, "copy") as at_work:
        (at_work / "archive.tar.gz").write_bytes(b"x")
        recover_at_start(mine)
        assert (at_work / "archive.tar.gz").exists() and staging_left(mine) == []
        if os.name == "posix":  # its number says nothing from another container: the lock does
            monkeypatch.setattr(backup, "_ACTIVE", set())
            monkeypatch.setattr(backup, "_in_use", lambda p: False)
            recover_at_start(mine)
            assert (at_work / "archive.tar.gz").exists() and staging_left(mine) == []
    assert not at_work.exists()


@contextmanager
def mounted(folder: Path, options: str) -> Iterator[None]:
    done = subprocess.run(
        ["mount", "-t", "tmpfs", "-o", options, "tmpfs", str(folder)],
        capture_output=True,
        check=False,
    )
    if done.returncode:
        pytest.skip("cannot mount a small or read-only folder here")
    try:
        yield
    finally:
        subprocess.run(["umount", str(folder)], check=False)


@posix
def test_a_leftover_in_a_read_only_folder_is_said_in_settings(tmp_path: Path, shared: Path) -> None:
    mine = installation(tmp_path / "a")
    with mounted(shared, "size=20m"):
        killed_in_a_backup(mine, "copy")
        left = [str(p) for p in shared.iterdir()]
        subprocess.run(["mount", "-o", "remount,ro", str(shared)], check=True)
        recover_at_start(mine)  # does not fail the start
        assert staging_left(mine) == left and archives(shared)
        app = create_app(mine)
        auth = {"Authorization": f"Bearer {app.state.api_token}"}
        with TestClient(app, base_url="http://127.0.0.1", headers=auth) as client:
            answer = client.get("/api/backup").json()
            assert answer.get("staging_left") == left, answer


@posix
def test_a_full_disk_leaves_nothing_behind(tmp_path: Path, shared: Path) -> None:
    mine = installation(tmp_path / "a")
    (mine.local_data_dir / "documents").mkdir(exist_ok=True)
    (mine.local_data_dir / "documents" / "big.bin").write_bytes(os.urandom(3_000_000))
    with mounted(shared, "size=1m"):
        # as a copy does: the unencrypted archive is written into the scratch folder
        with pytest.raises(OSError, match="No space"), staging(mine, "copy") as tmp:
            backup._create_backup(mine, "copy", tmp)
        assert list(shared.iterdir()) == []
