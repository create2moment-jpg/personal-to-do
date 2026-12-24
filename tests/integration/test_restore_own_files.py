"""B-182: the owner's own files in the data folder are in no backup, so the folder a restore moves
aside may only be deleted when they are back in the live folder. Real files, links, mounts, and
restores killed with -9."""

from __future__ import annotations

import os
import shlex
import shutil
import subprocess
import sys
import tarfile
import textwrap
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure import backup
from ppos.infrastructure.backup import (
    create_backup,
    previous_copies,
    put_back_previous_copy,
    recover_at_start,
    restore_backup,
    restore_into_running_app,
    undo_restore,
)
from ppos.infrastructure.config import REPO_ROOT, Settings
from ppos.infrastructure.db import close_connections
from ppos_api.main import create_app

pytestmark = pytest.mark.skipif(os.name != "posix", reason="links, mounts and kill -9")


def _app(settings: Settings) -> TestClient:
    app = create_app(settings)
    auth = {"Authorization": f"Bearer {app.state.api_token}"}
    return TestClient(app, base_url="http://127.0.0.1", headers=auth)


@pytest.fixture(params=["folder", "mount"])
def mode(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> str:
    """How the data folder is swapped: renamed, or (a mount point) its contents."""
    if request.param == "mount":
        monkeypatch.setattr(backup.os.path, "ismount", lambda p: Path(p).name == "data")
    return str(request.param)


@pytest.fixture
def workspace(tmp_path: Path) -> tuple[Settings, Path]:
    settings = Settings(local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web")
    with _app(settings) as c:
        c.post("/api/tasks", json={"title": "in the backup"})
        (settings.local_data_dir / "documents" / "kept.txt").write_text("a document")
        archive = create_backup(settings, label="base").path
        c.post("/api/tasks", json={"title": "made after the backup"})
    close_connections(settings.db_path)
    return settings, archive


FILES = {
    "my-notes.txt": "mine",
    "my folder/deep/a.txt": "deep",
    ".Trash-0/gone.txt": "trash",
    "exports/last-year.json": "{}",
    "exports/sub/x.csv": "1",
}
EMPTY = ("my empty folder", "documents/my empty folder", "exports/later")
LINKS = ("my link", "documents/link to a file", "boards/link to a folder", "exports/link")


def own_files(root: Path) -> Path:
    """The owner's things, none of which any backup carries; returns the folder links point to."""
    outside = root.parent / "outside"
    outside.mkdir(exist_ok=True)
    (outside / "precious.txt").write_text("outside")
    for rel, text in FILES.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text)
    for rel in EMPTY:
        (root / rel).mkdir(parents=True)
    for rel in LINKS:
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).symlink_to(outside if "file" not in rel else outside / "precious.txt")
    os.mkfifo(root / "documents" / "pipe")
    return outside


def all_there(root: Path) -> None:
    for rel, text in FILES.items():
        assert (root / rel).read_text() == text, rel
    for rel in EMPTY:
        assert (root / rel).is_dir(), rel
    for rel in LINKS:
        assert (root / rel).is_symlink(), rel
    assert (root / "documents" / "pipe").is_fifo()
    assert (root.parent / "outside" / "precious.txt").read_text() == "outside"
    assert [p.name for p in (root.parent / "outside").iterdir()] == ["precious.txt"]


def test_an_in_app_restore_leaves_the_owners_files_where_they_were(
    workspace: tuple[Settings, Path], mode: str
) -> None:
    settings, archive = workspace
    own_files(settings.local_data_dir)
    result = restore_into_running_app(settings, archive)
    all_there(settings.local_data_dir)
    assert result["previous_data"] is None and previous_copies(settings) == []


@pytest.mark.parametrize("how", ["restore", "restore and undo"])
def test_a_restore_in_the_terminal(workspace: tuple[Settings, Path], mode: str, how: str) -> None:
    settings, archive = workspace
    own_files(settings.local_data_dir)
    aside = restore_backup(settings, archive, force=True)
    assert aside is not None
    all_there(settings.local_data_dir)
    if how == "restore and undo":
        undo_restore(settings, aside, [])
        all_there(settings.local_data_dir)


def test_put_back(
    workspace: tuple[Settings, Path], mode: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, archive = workspace
    with monkeypatch.context() as patch:
        patch.setattr(backup, "_safety_is_good", lambda *a, **k: False)  # keep the folder
        restore_into_running_app(settings, archive)
    ((kept, _),) = previous_copies(settings)
    (kept / "from then.txt").write_text("then")
    (kept / "exports").mkdir(exist_ok=True)
    (kept / "exports" / "then link").symlink_to(settings.local_data_dir.parent)
    own_files(settings.local_data_dir)
    result = backup.put_back_previous_copy(settings, kept.name)
    all_there(settings.local_data_dir)
    assert (settings.local_data_dir / "from then.txt").read_text() == "then"
    assert (settings.local_data_dir / "exports" / "then link").is_symlink()
    assert result["previous_data"] is None and previous_copies(settings) == []


def test_a_name_that_is_taken_keeps_the_folder_and_says_so(
    workspace: tuple[Settings, Path], mode: str
) -> None:
    """``documents`` is a link now, and the backup brings a folder of that name."""
    settings, archive = workspace
    root = settings.local_data_dir
    elsewhere = root.parent / "my documents"
    shutil.move(root / "documents", elsewhere)
    (root / "documents").symlink_to(elsewhere)
    result = restore_into_running_app(settings, archive)
    aside = Path(result["previous_data"])
    assert (aside / "documents").is_symlink() and (elsewhere / "kept.txt").is_file()
    assert (root / "documents" / "kept.txt").read_text() == "a document"
    assert "documents" in result["note"] and str(aside) in result["note"]
    with _app(settings) as c:
        (listed,) = c.get("/api/backup").json()["previous_copies"]
    assert listed["own_files"] == ["documents"]


def test_what_is_written_after_the_safety_backup_is_not_lost(
    workspace: tuple[Settings, Path], mode: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings, archive = workspace
    root = settings.local_data_dir

    def late(step: str) -> None:
        if step == "staged":
            (root / "documents" / "late.bin").write_text("late")
            (root / "documents" / "kept.txt").write_text("changed")

    monkeypatch.setattr(backup, "_checkpoint", late)
    result = restore_into_running_app(settings, archive)
    assert (root / "documents" / "late.bin").read_text() == "late"
    aside = Path(result["previous_data"])  # the change has no place to go: its folder stays
    assert (aside / "documents" / "kept.txt").read_text() == "changed"


def mounts_below(folder: Path) -> list[str]:
    lines = Path("/proc/self/mounts").read_text().splitlines()
    points = [line.split()[1].replace("\\040", " ") for line in lines]
    return [p for p in points if p.startswith(f"{folder.resolve()}/")]


def bound(binds: list[tuple[Path, Path]], body: str) -> str:
    """Run ``body`` in a process that alone sees these bind mounts (of the same disk); they end
    with it. Returns what it printed."""
    mounts = "".join(
        f"mount --bind {shlex.quote(str(a))} {shlex.quote(str(b))} && " for a, b in binds
    )
    probe = subprocess.run(["unshare", "-m", "true"], check=False, capture_output=True)
    if probe.returncode:
        pytest.skip("mounting is not allowed here")
    run = f"{mounts}exec {shlex.quote(sys.executable)} -c {shlex.quote(textwrap.dedent(body))}"
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(sys.path), "PYTHONDONTWRITEBYTECODE": "1"}
    done = subprocess.run(
        ["unshare", "-m", "--propagation", "private", "sh", "-c", run],
        cwd=REPO_ROOT, env=env, check=False, capture_output=True, text=True,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr
    return done.stdout


@pytest.mark.parametrize("where", ["documents/share", "cache/share", "cache"])
def test_a_disk_mounted_inside_is_never_emptied(
    workspace: tuple[Settings, Path], tmp_path: Path, where: str
) -> None:
    settings, archive = workspace
    inside = settings.local_data_dir / where
    theirs = tmp_path / "their share"
    (theirs / "deeper").mkdir(parents=True)
    (theirs / "deeper" / "file.txt").write_text("on the share")
    inside.mkdir(exist_ok=True)
    out = bound(
        [(theirs, inside)],
        f"""
        from pathlib import Path
        from fastapi.testclient import TestClient
        from ppos.infrastructure import backup
        from ppos.infrastructure.config import Settings
        from ppos_api.main import create_app
        settings = Settings(local_data_dir=Path({str(settings.local_data_dir)!r}))
        result = backup.restore_into_running_app(settings, Path({str(archive)!r}))
        aside = Path(result["previous_data"])
        app = create_app(settings)
        auth = {{"Authorization": "Bearer " + app.state.api_token}}
        with TestClient(app, base_url="http://127.0.0.1", headers=auth) as client:
            answer = client.delete("/api/backup/previous/" + aside.name)
        print(answer.status_code, "mounted" in answer.text, "mounted" in result.get("note", ""))
        """,
    )
    assert (theirs / "deeper" / "file.txt").read_text() == "on the share"
    assert out.split()[-3:-1] == ["400", "True"], out
    assert mounts_below(tmp_path) == []


RESTORE = """
    import os, signal, sys
    from pathlib import Path
    from ppos.infrastructure import backup
    from ppos.infrastructure.config import Settings
    if {mount!r}:
        backup.os.path.ismount = lambda p: Path(p).name == "data"
    settings = Settings(local_data_dir=Path({root!r}))
    seen = [0]
    changes = ("os.rename", "os.remove", "os.rmdir", "shutil.rmtree")
    def hook(event, args):
        if event in changes and {top!r} in str(args):
            seen[0] += 1
            if seen[0] == {n}:
                os.kill(os.getpid(), signal.SIGKILL)
    sys.addaudithook(hook)
    {work}
"""


@pytest.mark.parametrize("work", ["restore", "put back"])
def test_a_restore_killed_at_any_step_loses_none_of_them(
    workspace: tuple[Settings, Path],
    mode: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    work: str,
) -> None:
    settings, archive = workspace
    root = settings.local_data_dir
    kept = ""
    if work == "put back":
        with monkeypatch.context() as patch:
            patch.setattr(backup, "_safety_is_good", lambda *a, **k: False)  # keep the folder
            restore_into_running_app(settings, archive)
        kept = previous_copies(settings)[0][0].name
        close_connections(settings.db_path)
    own_files(root)
    shutil.copytree(tmp_path, tmp_path.parent / f"{tmp_path.name}-start", symlinks=True,
                    ignore=shutil.ignore_patterns("pipe"))  # fmt: skip
    archive = archive.rename(tmp_path.parent / f"{tmp_path.name}.tar.gz")
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(sys.path), "PYTHONDONTWRITEBYTECODE": "1"}
    call = f"backup.restore_into_running_app(settings, Path({str(archive)!r}))"
    if work == "put back":
        call = f"backup.put_back_previous_copy(settings, {kept!r})"
    for n in range(1, 300):
        script = textwrap.dedent(RESTORE).format(
            mount=mode == "mount", root=str(root), top=str(tmp_path), n=n, work=call
        )
        done = subprocess.run([sys.executable, "-c", script], cwd=REPO_ROOT, env=env, check=False)
        if done.returncode != 0:
            assert done.returncode == -9, n
        places = [root, *(p for p, _ in previous_copies(settings))]
        for rel in [*FILES, *EMPTY, *LINKS, "documents/pipe"]:
            assert any(os.path.lexists(p / rel) for p in places), (n, rel, "after the kill")
        recover_at_start(settings)
        places = [root, *(p for p, _ in previous_copies(settings))]
        for rel in [*FILES, *EMPTY, *LINKS, "documents/pipe"]:
            assert any(os.path.lexists(p / rel) for p in places), (n, rel)
        if done.returncode == 0:
            break
        close_connections(settings.db_path)
        for _ in range(50):  # as it was, for the next step
            for folder in tmp_path.iterdir():
                shutil.rmtree(folder, ignore_errors=True)  # a thread of the app may still end in it
            if not any(tmp_path.iterdir()):
                break
            time.sleep(0.1)
        shutil.copytree(tmp_path.parent / f"{tmp_path.name}-start", tmp_path, symlinks=True,
                        dirs_exist_ok=True)  # fmt: skip
        os.mkfifo(root / "documents" / "pipe")
    else:
        pytest.fail("the restore never finished")
    assert n > 8
    all_there(root)


def test_the_record_of_imports_goes_with_the_old_data(workspace: tuple[Settings, Path]) -> None:
    """``import/ledger.json`` says what was imported already. It belongs to the data it was made
    with: after going back to before an import, the same import must bring everything again."""
    settings, archive = workspace
    ledger = settings.local_data_dir / "import" / "ledger.json"
    ledger.parent.mkdir()
    ledger.write_text('{"agent": {"tasks": {"1": "x"}}}')
    (ledger.parent / "my list.csv").write_text("the owner's")
    restore_into_running_app(settings, archive)
    assert not ledger.exists()
    assert (ledger.parent / "my list.csv").read_text() == "the owner's"
    assert not previous_copies(settings)


def test_put_back_keeps_a_browser_out_that_was_removed(
    workspace: tuple[Settings, Path], mode: str
) -> None:
    settings, archive = workspace
    config = settings.local_data_dir / "config"
    (config / "devices.json").write_text('[{"id": "old browser"}]')
    (config / "api_token").write_text("old token")
    restore_backup(settings, archive, force=True)
    (config / "devices.json").write_text("[]")  # the owner removes the browser
    (config / "api_token").write_text("new token")
    (kept, _), *_ = previous_copies(settings)
    assert "old browser" in (kept / "config" / "devices.json").read_text()
    put_back_previous_copy(settings, kept.name)
    assert (config / "devices.json").read_text() == "[]"
    assert (config / "api_token").read_text() == "new token"


def _listed(settings: Settings) -> list[dict[str, object]]:
    with _app(settings) as c:
        return list(c.get("/api/backup").json()["previous_copies"])


def test_settings_names_later_why_a_folder_was_kept(
    workspace: tuple[Settings, Path], mode: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Also a file of the app that changed between the safety backup and the swap, next to a
    name of the owner's that is taken."""
    settings, archive = workspace
    root = settings.local_data_dir
    (root / "boards" / "a board file").write_text("x")
    archive = create_backup(settings, label="with-boards").path
    with tarfile.open(archive) as tar:  # it brings a folder "boards", so that name is taken
        assert any(n.startswith("boards/") for n in tar.getnames())
    elsewhere = root.parent / "my boards"
    shutil.move(root / "boards", elsewhere)
    (root / "boards").symlink_to(elsewhere)
    (root / "documents" / "kept.txt").write_text("a document")

    def late(step: str) -> None:
        if step == "staged":
            (root / "documents" / "kept.txt").write_text("changed")

    monkeypatch.setattr(backup, "_checkpoint", late)
    result = restore_into_running_app(settings, archive)
    assert "documents/kept.txt" in result["note"] and "boards" in result["note"]
    assert result["note"].count("stays at") == 1
    (listed,) = _listed(settings)
    assert set(listed["own_files"]) == {"boards", "documents/kept.txt"}


def test_a_copy_that_is_a_link_is_listed_and_not_deleted_through(
    workspace: tuple[Settings, Path],
) -> None:
    """The data folder became a link while the app ran (at a start the link is resolved)."""
    settings, archive = workspace
    root = settings.local_data_dir
    real = root.parent / "on my other disk"
    root.rename(real)
    root.symlink_to(real)
    result = restore_into_running_app(settings, archive)
    aside = Path(result["previous_data"])
    assert aside.is_symlink() and not root.is_symlink()
    assert [p for p, _ in previous_copies(settings)] == [aside]
    with pytest.raises(backup.BackupError, match=str(real)):
        backup.delete_previous_copy(settings, aside.name)
    assert (real / backup.DB_REL).is_file() and aside.is_symlink()
    put_back_previous_copy(settings, aside.name)
    assert root.is_symlink() and root.resolve() == real


def test_a_damaged_marker_does_not_break_the_backup_page(workspace: tuple[Settings, Path]) -> None:
    settings, archive = workspace
    restore_backup(settings, archive, force=True)
    (kept, _), *_ = previous_copies(settings)
    with _app(settings) as c:
        for text in ("[" * 200_000, "{", '{"kept_for": 7, "safety_backup": []}', "\x00"):
            (kept / backup.PREVIOUS_MARKER).write_text(text)
            r = c.get("/api/backup")
            assert r.status_code == 200, r.text
            assert kept.name in r.text
            assert backup.checked_backup_for(settings, kept.name) is None
