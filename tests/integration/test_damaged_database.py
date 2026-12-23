"""A damaged, missing or empty database: no backup made by itself says it is fine, none of the older
ones is deleted for it, and a restore still works. All data is made up."""

from __future__ import annotations

import os
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos import cli
from ppos.application.ports import NoteQuery
from ppos.bootstrap import build_container
from ppos.infrastructure import backup
from ppos.infrastructure.backup import (
    AutoBackup,
    BackupError,
    auto_backup_if_due,
    create_backup,
    list_backups,
    set_auto_settings,
    staging,
)
from ppos.infrastructure.config import REPO_ROOT, Settings
from ppos.infrastructure.db import close_connections, connect
from ppos_api.main import create_app


def damage(db: Path, how: str) -> None:
    conn = connect(db)
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    size = conn.execute("PRAGMA page_size").fetchone()[0]
    page = conn.execute("SELECT rootpage FROM sqlite_master WHERE name = 'notes'").fetchone()[0]
    conn.close()
    if how == "pages":
        with db.open("r+b") as fh:
            fh.seek((page - 1) * size)
            fh.write(b"\xde" * size)
        return
    for name in ("-wal", "-shm"):
        db.with_name(db.name + name).unlink(missing_ok=True)
    if how == "missing":
        db.unlink()
    else:
        db.write_bytes({"header": b"\xde" * size * 4, "empty": b""}[how])


HOW = ("pages", "header", "missing", "empty")


@pytest.mark.parametrize("how", HOW)
def test_the_daily_backup_of_a_damaged_database_keeps_the_older_ones(
    client: TestClient, settings: Settings, how: str
) -> None:
    client.post("/api/notes", json={"title": "Giraffe"})
    set_auto_settings(settings, True, 2)
    for age in (3, 2):
        made = create_backup(settings, label="auto").path
        then = time.time() - age * 86400
        os.utime(made, (then, then))
    before = [b.name for b in list_backups(settings)]
    damage(settings.db_path, how)
    said = client.get("/api/backup").json()["auto_error"]["message"]
    assert "database on this computer is damaged" in said and "Older backups were kept" in said
    assert client.get("/api/health").json()["backup_problem"] == said  # at the top of every page
    assert [b.name for b in list_backups(settings)] == before
    assert not list(settings.backups_dir.glob("*.partial"))


@pytest.mark.parametrize("how", HOW)
@pytest.mark.parametrize("passphrase", [None, "a long enough passphrase"])
def test_back_up_now_says_that_the_database_is_damaged(
    client: TestClient, settings: Settings, how: str, passphrase: str | None
) -> None:
    client.post("/api/notes", json={"title": "Giraffe"})
    good = client.post("/api/backup", json={}).json()["created"]
    damage(settings.db_path, how)
    r = client.post("/api/backup", json={"passphrase": passphrase})
    assert r.status_code == 400 and "database on this computer is damaged" in r.json()["detail"]
    assert [b.name for b in list_backups(settings)] == [good]
    assert [p.name for p in settings.backups_dir.iterdir()] == [good]


@pytest.mark.parametrize("passphrase", [None, "a long enough passphrase"])
def test_back_up_now_reads_the_file_back(
    client: TestClient, settings: Settings, passphrase: str | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A disk that did not keep what was written: the file never counts as a backup."""
    client.post("/api/notes", json={"title": "Giraffe"})
    good = client.post("/api/backup", json={}).json()["created"]
    sync = backup._sync
    ending = ".enc.partial" if passphrase else ".tar.gz.partial"

    def loses_a_byte(path: Path) -> None:
        sync(path)
        if path.name.endswith(ending):
            with path.open("r+b") as fh:
                fh.seek(path.stat().st_size // 2)
                was = fh.read(1)
                fh.seek(-1, 1)
                fh.write(bytes([was[0] ^ 0xFF]))

    monkeypatch.setattr(backup, "_sync", loses_a_byte)
    r = client.post("/api/backup", json={"passphrase": passphrase})
    assert r.status_code == 400 and "not the same when it was read back" in r.json()["detail"]
    assert [p.name for p in settings.backups_dir.iterdir()] == [good]
    monkeypatch.undo()
    made = client.post("/api/backup", json={"passphrase": passphrase}).json()["created"]
    body = {"name": made, "confirm": True, "passphrase": passphrase}
    assert client.post("/api/backup/restore", json=body).status_code == 200


@pytest.mark.parametrize("how", HOW)
def test_a_restore_works_when_the_database_is_damaged(
    client: TestClient, settings: Settings, how: str
) -> None:
    client.post("/api/notes", json={"title": "Giraffe"})
    good = client.post("/api/backup", json={}).json()["created"]
    damage(settings.db_path, how)
    broken = settings.db_path.read_bytes() if how != "missing" else None
    r = client.post("/api/backup/restore", json={"name": good, "confirm": True})
    assert r.status_code == 200, r.text
    assert [n["title"] for n in client.get("/api/notes").json()] == ["Giraffe"]
    conn = sqlite3.connect(settings.db_path)
    assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    conn.close()
    # the damaged file is still there, byte for byte, for whoever can repair it
    if how in ("pages", "header"):
        with tarfile.open(settings.backups_dir / r.json()["safety_backup"]) as tar:
            fh = tar.extractfile("db/ppos.sqlite3")
            assert fh is not None and broken is not None and fh.read()[4096:] == broken[4096:]
    if how == "header":
        kept = Path(r.json()["previous_data"])
        assert (kept / "db" / "ppos.sqlite3").read_bytes() == broken


def test_a_database_that_cannot_be_read_is_not_put_back(
    client: TestClient, settings: Settings
) -> None:
    client.post("/api/notes", json={"title": "Giraffe"})
    good = client.post("/api/backup", json={}).json()["created"]
    damage(settings.db_path, "header")
    r = client.post("/api/backup/restore", json={"name": good, "confirm": True}).json()
    previous = Path(r["previous_data"])
    url = f"/api/backup/previous/{previous.name}/put-back"
    r = client.post(url, json={"confirm": True})
    assert r.status_code == 400 and "cannot be put back" in r.json()["detail"]
    assert [n["title"] for n in client.get("/api/notes").json()] == ["Giraffe"]
    assert (previous / "db" / "ppos.sqlite3").is_file()


def aged(settings: Settings, days: float) -> str:
    made = create_backup(settings, label="auto").path
    then = time.time() - days * 86400
    os.utime(made, (then, then))
    return made.name


def names(settings: Settings) -> set[str]:
    return {b.name for b in list_backups(settings)}


# ------------------------------------------------------------------ the database is gone
def lose(settings: Settings, how: str) -> None:
    damage(settings.db_path, "empty" if how == "no tables" else how)
    if how == "no tables":  # what opening a missing file leaves behind
        connect(settings.db_path).close()


@pytest.mark.parametrize("how", ["missing", "empty", "no tables"])
@pytest.mark.parametrize("sign", ["backup", "second place"])
def test_a_lost_database_is_not_replaced_by_an_empty_one(
    settings: Settings, capsys: pytest.CaptureFixture[str], how: str, sign: str
) -> None:
    build_container(settings).notes.create(title="Giraffe")
    good = create_backup(settings).path
    if sign == "second place":  # no backup in the usual folder, but this computer made copies
        good = good.rename(settings.local_data_dir.parent / good.name)
        (settings.local_data_dir / "config" / "backup-copy.json").write_text("{}")
    lose(settings, how)
    size = settings.db_path.stat().st_size if settings.db_path.exists() else None

    with pytest.raises(BackupError, match="ppos restore <file>"):
        create_app(settings)
    data = ["--data-dir", str(settings.local_data_dir)]
    for command in (["migrate", "status"], ["migrate", "up"], ["serve", "--no-open"], ["demo"]):
        assert cli.main([*data, *command, *(["--port", "8898"] if "serve" in command else [])]) == 1
        said = capsys.readouterr().err
        assert "ppos restore <file>" in said and "start empty" in said and "Traceback" not in said
    assert cli.main([*data, "doctor"]) == 0
    assert "ppos restore <file>" in capsys.readouterr().out
    assert (settings.db_path.stat().st_size if settings.db_path.exists() else None) == size

    assert cli.main([*data, "restore", str(good), "--force"]) == 0
    found = create_app(settings).state.container.notes.find(NoteQuery())
    assert [n.title for n in found] == ["Giraffe"]


def test_starting_empty_on_purpose_and_a_new_folder(settings: Settings) -> None:
    build_container(settings)  # new
    build_container(settings)  # normal
    create_backup(settings)
    lose(settings, "missing")
    # what the message says: the old folder gets another name, a new one is made
    settings.local_data_dir.rename(settings.local_data_dir.with_name("old-data"))
    build_container(settings)
    assert settings.db_path.stat().st_size > 0


@pytest.mark.skipif(os.name != "posix", reason="shell scripts")
def test_the_shell_command_says_it_too(settings: Settings, tmp_path: Path) -> None:
    build_container(settings)
    create_backup(settings)
    lose(settings, "missing")
    here = tmp_path / "app"
    shutil.copytree(REPO_ROOT / "commands", here / "commands")
    for path, text in {
        ".venv/bin/ppos": f'#!/bin/sh\nexec "{sys.executable}" -m ppos.cli "$@"\n',
        ".venv/bin/python": "#!/bin/sh\n",
        ".venv/.ppos-deps-stamp": "",
        "apps/web/dist/index.html": "x",
    }.items():
        (here / path).parent.mkdir(parents=True, exist_ok=True)
        (here / path).write_text(text)
        (here / path).chmod(0o755)
    env = {**os.environ, "PYTHONPATH": f"{REPO_ROOT}/packages:{REPO_ROOT}/apps/api"}
    for command in ("serve", "migrate", "doctor"):
        extra = ["--port", "8898", "--no-open"] if command == "serve" else []
        done = subprocess.run(
            [here / "commands" / "ppos.sh", command, "--data-dir", settings.local_data_dir, *extra],
            env=env, capture_output=True, text=True, timeout=60,
        )  # fmt: skip
        said = done.stdout + done.stderr
        assert "ppos restore <file>" in said and "Traceback" not in said, said
        assert (done.returncode == 0) is (command == "doctor")
    assert not settings.db_path.exists()


# ------------------------------------------------------------------ the daily backup
def test_many_requests_at_once_make_one_daily_backup(settings: Settings) -> None:
    app = create_app(settings)
    headers = {"Authorization": f"Bearer {app.state.api_token}"}
    client = TestClient(app, base_url="http://127.0.0.1", headers=headers)
    set_auto_settings(settings, True, 7)
    old = {aged(settings, d) for d in range(1, 8)}
    go = threading.Barrier(8)

    def ask() -> None:
        go.wait()
        assert client.get("/api/backup").status_code == 200

    threads = [threading.Thread(target=ask) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(names(settings) - old) == 1 and len(old - names(settings)) == 1


@pytest.mark.skipif(os.name != "posix", reason="flock")
def test_a_second_process_does_not_make_the_same_daily_backup(settings: Settings) -> None:
    build_container(settings)
    old = {aged(settings, d) for d in range(1, 8)}
    child = (
        "import sys; from ppos.infrastructure.backup import AutoBackup; "
        "from ppos.infrastructure.config import Settings; a = AutoBackup(Settings()); "
        "print('ready', flush=True); input(); assert a.run_if_due() is None"
    )
    env = {
        **os.environ,
        "PPOS_LOCAL_DATA_DIR": str(settings.local_data_dir),
        "PYTHONPATH": str(REPO_ROOT / "packages"),
    }
    several = [
        subprocess.Popen([sys.executable, "-c", child], env=env, stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE)
        for _ in range(3)
    ]  # fmt: skip
    for p in several:
        assert p.stdout is not None
        p.stdout.readline()
    for p in several:
        assert p.stdin is not None
        p.stdin.write(b"\n")
        p.stdin.flush()
    assert AutoBackup(settings).run_if_due() is None
    for p in several:
        p.communicate()
        assert p.returncode == 0
    assert len(names(settings) - old) == 1 and len(old - names(settings)) == 1


def test_one_daily_backup_removes_at_most_the_oldest_one(settings: Settings) -> None:
    build_container(settings)
    days = {d: aged(settings, d) for d in range(1, 8)}
    set_auto_settings(settings, True, 2)  # a lower limit in the file, not through the page
    assert auto_backup_if_due(settings) is not None
    assert set(days.values()) - names(settings) == {days[7]}


def test_a_daily_backup_from_the_future_does_not_stop_the_later_ones(settings: Settings) -> None:
    build_container(settings)
    set_auto_settings(settings, True, 3)
    future = {aged(settings, -1200), aged(settings, -1201)}
    now = datetime.now(timezone.utc)
    for day in range(5):
        made = auto_backup_if_due(settings, now + timedelta(days=day))
        assert made is not None
        then = (now + timedelta(days=day)).timestamp()
        os.utime(made.path, (then, then))
    assert auto_backup_if_due(settings, now + timedelta(days=4, hours=2)) is None  # not again
    left = names(settings)
    assert future <= left and len(left - future) == 3  # they take no place of a real one


# ------------------------------------------------------------------ restore
def test_a_restore_says_why_the_current_database_cannot_be_opened(
    client: TestClient, settings: Settings
) -> None:
    good = client.post("/api/backup", json={}).json()["created"]
    damage(settings.db_path, "missing")
    settings.db_path.mkdir()
    before = names(settings)
    r = client.post("/api/backup/restore", json={"name": good, "confirm": True})
    assert r.status_code == 400, r.text
    said = r.json()["detail"]
    assert (
        "permissions" in said and "restore <file> --force" in said and "nothing was changed" in said
    )
    assert settings.db_path.is_dir() and names(settings) == before
    data = ["--data-dir", str(settings.local_data_dir)]
    assert cli.main([*data, "doctor"]) == 1  # a sentence, no traceback
    assert cli.main([*data, "restore", str(settings.backups_dir / good), "--force"]) == 0
    assert settings.db_path.is_file()


@pytest.mark.skipif(os.name != "posix", reason="process numbers")
def test_a_command_leaves_the_unpacking_of_another_command_alone(settings: Settings) -> None:
    build_container(settings)
    child = (
        "from ppos.infrastructure.backup import staging; "
        "from ppos.infrastructure.config import Settings\n"
        "with staging(Settings(), 'restore-new') as p: print(p, flush=True); input()"
    )
    env = {
        **os.environ,
        "PPOS_LOCAL_DATA_DIR": str(settings.local_data_dir),
        "PYTHONPATH": str(REPO_ROOT / "packages"),
    }
    p = subprocess.Popen(
        [sys.executable, "-c", child], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        text=True,
    )  # fmt: skip
    assert p.stdout is not None
    scratch = Path(p.stdout.readline().strip())
    partial = settings.backups_dir / "ppos-20261124T090000000000Z-app.tar.gz.partial"
    partial.write_bytes(b"half")
    assert cli.main(["--data-dir", str(settings.local_data_dir), "doctor"]) == 0
    assert scratch.is_dir() and partial.exists()
    p.kill()
    p.communicate()
    # its number is used again by another program: that one started later
    pid = str(p.pid)
    twin = scratch.with_name(scratch.name.replace(f"-{pid}-", f"-{os.getppid()}-"))
    shutil.copytree(scratch, twin)
    with staging(settings, "copy") as own:
        assert str(os.getpid()) in own.name
    assert cli.main(["--data-dir", str(settings.local_data_dir), "doctor"]) == 0
    assert not scratch.exists() and not twin.exists() and not partial.exists()


def test_a_database_lost_while_the_app_runs_is_not_replaced_at_the_next_start(
    settings: Settings, client: TestClient
) -> None:
    assert client.get("/api/health").status_code == 200
    create_backup(settings)
    close_connections(settings.db_path)
    for tail in ("", "-wal", "-shm"):
        Path(f"{settings.db_path}{tail}").unlink(missing_ok=True)
    for _ in range(2):  # an open page keeps asking, which makes a new file with one table
        assert client.get("/api/health").status_code == 200
    close_connections(settings.db_path)
    assert settings.db_path.stat().st_size > 0
    with pytest.raises(BackupError, match="ppos restore <file>"):
        create_app(settings)
