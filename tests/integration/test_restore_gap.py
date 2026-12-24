"""A page left open over a restore: its writes are refused, however soon after they come."""

from __future__ import annotations

import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure import backup as backup_mod
from ppos.infrastructure.backup import (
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
