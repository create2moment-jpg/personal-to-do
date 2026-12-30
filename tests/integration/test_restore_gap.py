"""A page left open over a restore: its writes are refused, however soon after they come."""

from __future__ import annotations

import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import threading
import time
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure import backup as backup_mod
from ppos.infrastructure import sqlite_repos
from ppos.infrastructure.backup import (
    BackupError,
    create_backup,
    read_restore_epoch,
    recover_interrupted_restore,
    restore_backup,
    restore_into_running_app,
)
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_connections
from ppos_api.main import create_app

MARK = "X-PPOS-Data"


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    return TestClient(create_app(Settings(local_data_dir=tmp_path / "data", auth=False)))


def _restore(client: TestClient) -> None:
    name = client.post("/api/backup", json={}).json()["created"]
    r = client.post("/api/backup/restore", json={"name": name, "confirm": True})
    assert r.status_code == 200, r.text


def test_a_write_from_before_the_restore_is_refused_and_nothing_is_written(
    client: TestClient,
) -> None:
    note = client.post("/api/notes", json={"title": "N", "body": "old"}).json()
    seen = client.get(f"/api/notes/{note['id']}").headers[MARK]
    page = {MARK: seen}
    ok = client.patch(f"/api/notes/{note['id']}", json={"body": "two"}, headers=page)
    assert ok.status_code == 200 and ok.headers[MARK] == seen
    _restore(client)
    for method, path, body in (
        ("PATCH", f"/api/notes/{note['id']}", {"body": "from the old page"}),
        ("POST", "/api/tasks", {"title": "from the old page"}),
        ("DELETE", f"/api/notes/{note['id']}", None),
        ("POST", "/api/boards/none/changes", {"upserts": [], "deletes": []}),
        ("POST", "/api/notes/attachments", None),
    ):
        r = client.request(method, path, json=body, headers=page)
        assert r.status_code == 412 and r.json()["error"] == "Restored", (method, path, r.text)
        assert "X-PPOS-Restored" in r.headers
    now = client.get(f"/api/notes/{note['id']}", headers=page)  # reading goes on
    assert now.json()["body"] == "two" and now.headers[MARK] != seen
    assert "from the old page" not in client.get("/api/tasks").text
    fresh = {MARK: now.headers[MARK]}  # the page after its reload
    assert client.post("/api/tasks", json={"title": "t"}, headers=fresh).status_code == 201


def test_without_the_mark_it_is_as_before(client: TestClient) -> None:
    _restore(client)
    assert client.post("/api/tasks", json={"title": "a script"}).status_code == 201


def test_what_writes_nothing_of_the_old_page_still_works(client: TestClient) -> None:
    page = {MARK: client.get("/api/tasks").headers[MARK]}
    client.post("/api/lock/setup", json={"password": "office secret 42"})
    _restore(client)
    assert client.post("/api/backup", json={}, headers=page).status_code == 201
    assert client.post("/api/lock/lock", headers=page).status_code < 300
    # the vault is not replaced by a restore, so its pages are not from before one
    vault = client.post("/api/secrets-vault/lock", json={}, headers=page)
    assert vault.json().get("error") != "Restored"
    assert client.post("/api/speech/text", content=b"x", headers=page).status_code != 412


def test_a_write_that_meets_the_restore_is_in_the_old_data_or_refused(client: TestClient) -> None:
    """Never "saved" and then in the restored data."""
    page = {MARK: client.get("/api/tasks").headers[MARK]}
    name = client.post("/api/backup", json={}).json()["created"]
    answers: list[tuple[str, int]] = []
    stop = threading.Event()

    def write(n: int) -> None:
        for i in range(10_000):
            if stop.is_set():
                return
            title = f"w{n}-{i}"
            r = client.post("/api/tasks", json={"title": title}, headers=page)
            answers.append((title, r.status_code))

    threads = [threading.Thread(target=write, args=(n,)) for n in range(4)]
    for t in threads:
        t.start()
    while len(answers) < 12:
        stop.wait(0.01)
    r = client.post("/api/backup/restore", json={"name": name, "confirm": True})
    stop.wait(0.3)
    stop.set()
    for t in threads:
        t.join()
    assert r.status_code == 200, r.text
    codes = {code for _, code in answers}
    assert 412 in codes and codes <= {201, 503, 412}
    live = client.get("/api/tasks", params={"limit": 5000}).text
    assert not [t for t, _ in answers if f'"{t}"' in live]


class Crash(BaseException):
    pass


@pytest.mark.parametrize("way", ["app", "command line"])
def test_the_count_goes_up_with_the_swap_itself(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, way: str
) -> None:
    """The app killed right after the swap: a page from before it is still known as one."""
    settings = Settings(local_data_dir=tmp_path / "data", auth=False)
    with TestClient(create_app(settings)) as c:
        c.post("/api/tasks", json={"title": "seed"})
        page = {MARK: c.get("/api/tasks").headers[MARK]}
    archive = create_backup(settings, label="base").path
    close_connections(settings.db_path)

    def checkpoint(step: str) -> None:
        if step == "live":
            raise Crash

    monkeypatch.setattr(backup_mod, "_checkpoint", checkpoint)
    with pytest.raises(Crash):
        if way == "app":
            restore_into_running_app(settings, archive)
        else:
            restore_backup(settings, archive, force=True)
    monkeypatch.undo()
    recover_interrupted_restore(settings)
    assert read_restore_epoch(settings.local_data_dir) == 1
    with TestClient(create_app(settings)) as c:
        assert c.post("/api/tasks", json={"title": "x"}, headers=page).status_code == 412


def _cli_restore(settings: Settings, archive: Path) -> subprocess.CompletedProcess[str]:
    where = ["--data-dir", str(settings.local_data_dir)]
    return subprocess.run(
        [sys.executable, "-m", "ppos.cli", *where, "restore", str(archive), "--force"],
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )


def _titles(db: Path) -> set[str]:
    with closing(sqlite3.connect(db)) as conn:
        return {r[0] for r in conn.execute("SELECT title FROM tasks")}


@pytest.mark.parametrize("rounds", [int(os.environ.get("PPOS_RESTORE_ROUNDS", "2"))])
def test_no_write_gets_into_data_restored_on_the_command_line(tmp_path: Path, rounds: int) -> None:
    """The app does not know that the folder is about to be swapped, so a write can be in the
    middle of anything. The pages reload as soon as they are told."""
    settings = Settings(local_data_dir=tmp_path / "data", auth=False)
    client = TestClient(create_app(settings), raise_server_exceptions=False)
    archive = create_backup(settings, label="base").path
    archive = archive.rename(tmp_path / archive.name)
    marks: dict[str, str] = {}  # title -> the state it was sent for
    codes: dict[str, int] = {}
    stop = threading.Event()

    def write(n: int) -> None:
        for i in range(1_000_000):
            if stop.is_set():
                return
            if i % 20 == 0:  # a reload
                page = client.get("/api/tasks/count").headers.get(MARK, "")
            title = f"w{n}-{i}"
            marks[title] = page
            headers = {MARK: page} if n else {}  # the first one is a script
            r = client.post("/api/tasks", json={"title": title}, headers=headers)
            codes[title] = r.status_code

    threads = [threading.Thread(target=write, args=(n,)) for n in range(4)]
    for t in threads:
        t.start()
    try:
        for _ in range(rounds):
            stop.wait(0.3)
            _cli_restore(settings, archive)
    finally:
        stop.wait(0.3)
        stop.set()
        for t in threads:
            t.join()
    now = client.get("/api/tasks/count").headers[MARK]
    close_connections(settings.db_path)
    live = _titles(settings.db_path)
    assert set(codes.values()) <= {201, 412, 503}
    assert {201, 412} <= set(codes.values())
    # in the live data are the accepted writes of the pages loaded from it, and no other
    pages = {t for t in codes if not t.startswith("w0-")}
    assert live & pages == {t for t in pages if codes[t] == 201 and marks[t] == now}
    assert all(codes[t] == 201 for t in live - pages)
    print(f"accepted {[*codes.values()].count(201)} of {len(codes)}")


def _overtaken(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, at: str, marked: bool
) -> tuple[int, Path]:
    """A write that a command-line restore overtakes ``at`` its opening or its commit."""
    settings: Settings = client.app.state.container.settings  # type: ignore[attr-defined]
    archive = Path(create_backup(settings, label="base").path)
    page = {MARK: client.get("/api/tasks").headers[MARK]} if marked else {}
    todo = [archive]

    def swap() -> None:
        if todo:
            restore_backup(settings, todo.pop(), force=True)

    if at == "opening":
        real = sqlite_repos.connect

        def connect(path: Path | str) -> sqlite3.Connection:
            if not threading.current_thread().name.startswith("ppos-"):  # the request, not the app
                swap()
            return real(path)

        monkeypatch.setattr(sqlite_repos, "connect", connect)
    else:
        commit = sqlite_repos.SqliteUnitOfWork.commit

        def committed(self: sqlite_repos.SqliteUnitOfWork) -> None:
            commit(self)
            monkeypatch.setattr(backup_mod, "close_connections", lambda _p: 0)  # another process
            swap()

        monkeypatch.setattr(sqlite_repos.SqliteUnitOfWork, "commit", committed)
    r = client.post("/api/tasks", json={"title": "overtaken"}, headers=page)
    return r.status_code, settings.db_path


@pytest.mark.parametrize("marked", [True, False])
@pytest.mark.parametrize("at", ["opening", "commit"])
def test_a_write_overtaken_by_a_restore_is_not_told_saved(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, at: str, marked: bool
) -> None:
    code, db = _overtaken(client, monkeypatch, at, marked)
    assert code == (412 if marked else 503)  # a script can send it again
    assert "overtaken" not in _titles(db)


def test_work_of_the_app_itself_overtaken_while_opening_goes_into_the_restored_data(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings: Settings = client.app.state.container.settings  # type: ignore[attr-defined]
    archives = [create_backup(settings, label="base").path]
    real = sqlite_repos.connect

    def connect(path: Path | str) -> sqlite3.Connection:
        conn = real(path)
        if archives:  # opened, and then the folder is swapped
            monkeypatch.setattr(backup_mod, "close_connections", lambda _p: 0)
            restore_backup(settings, archives.pop(), force=True)
        return conn

    monkeypatch.setattr(sqlite_repos, "connect", connect)
    client.app.state.container.tasks.create("the app")  # type: ignore[attr-defined]
    assert "the app" in _titles(settings.db_path)


def test_another_folder_with_the_same_number_is_another_state(tmp_path: Path) -> None:
    def app(name: str) -> TestClient:
        return TestClient(create_app(Settings(local_data_dir=tmp_path / name, auth=False)))

    page = {MARK: app("one").get("/api/tasks").headers[MARK]}
    assert app("two").post("/api/tasks", json={"title": "t"}, headers=page).status_code == 412
    again = app("one")  # started again: the same folder
    assert again.post("/api/tasks", json={"title": "t"}, headers=page).status_code == 201
    assert again.get("/api/health").headers[MARK] == page[MARK]
    shutil.copytree(tmp_path / "one", tmp_path / "copy")
    assert app("copy").get("/api/tasks").headers[MARK] == page[MARK]


def test_two_processes_that_start_at_once_agree_on_the_id(tmp_path: Path) -> None:
    code = (
        "import sys,time;from pathlib import Path;from ppos.infrastructure.config import Settings;"
        "from ppos.infrastructure.pairing import install_id;"
        "s=Settings(local_data_dir=Path(sys.argv[1]));time.sleep(max(0,float(sys.argv[2])-time.time()));"
        "print(install_id(s))"
    )
    start = str(time.time() + 1.5)
    ps = [
        subprocess.Popen(
            [sys.executable, "-c", code, str(tmp_path / "data"), start],
            stdout=subprocess.PIPE,
            text=True,
        )
        for _ in range(6)
    ]
    assert len({p.communicate(timeout=60)[0] for p in ps}) == 1
    assert [p.name for p in (tmp_path / "data" / "config").iterdir()] == ["install_id"]


@pytest.mark.parametrize("step", ["staged", "aside", "live"])
@pytest.mark.parametrize("contents", [True, False])
@pytest.mark.parametrize("how", ["fails", "crash"])
def test_the_number_goes_back_when_the_swap_is_undone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, step: str, contents: bool, how: str
) -> None:
    settings = Settings(local_data_dir=tmp_path / "data", auth=False)
    client = TestClient(create_app(settings))
    archive = create_backup(settings, label="base").path
    page = {MARK: client.get("/api/tasks").headers[MARK]}
    assert client.post("/api/tasks", json={"title": "newer"}, headers=page).status_code == 201
    during: list[int] = []
    monkeypatch.setattr(backup_mod, "swaps_contents", lambda _s: contents)

    def checkpoint(now: str) -> None:
        if now == step:
            during.append(read_restore_epoch(settings.local_data_dir))
            raise OSError("no") if how == "fails" else Crash

    monkeypatch.setattr(backup_mod, "_checkpoint", checkpoint)
    if how == "fails" and step == "live":  # swapped already: finished, not reported as failed
        restore_backup(settings, archive, force=True)
    else:
        with pytest.raises(BackupError if how == "fails" else Crash):
            restore_backup(settings, archive, force=True)
    monkeypatch.setattr(backup_mod, "_checkpoint", lambda _s: None)
    recover_interrupted_restore(settings)
    done = "newer" not in _titles(settings.db_path)
    assert done == (step == "live")
    assert read_restore_epoch(settings.local_data_dir) == int(done)
    if contents and step == "aside":
        assert during == [1]  # before the new data can be opened
    r = client.post("/api/tasks", json={"title": "after"}, headers=page)
    assert r.status_code == (412 if done else 201)


def test_the_command_line_refuses_while_the_app_is_running(tmp_path: Path) -> None:
    settings = Settings(local_data_dir=tmp_path / "data", auth=False)
    create_app(settings)
    archive = create_backup(settings, label="base").path
    archive = archive.rename(tmp_path / archive.name)
    close_connections(settings.db_path)
    assert "running" not in _cli_restore(settings, archive).stdout
    with socket.create_server(("127.0.0.1", 0)) as port:
        info = {"pid": os.getpid(), "host": "127.0.0.1", "port": port.getsockname()[1]}
        path = settings.local_data_dir / "config" / "server.json"
        path.write_text(json.dumps(info), encoding="utf-8")
        with pytest.raises(subprocess.CalledProcessError) as refused:
            _cli_restore(settings, archive)
    assert "Personal OS is running" in refused.value.stderr
