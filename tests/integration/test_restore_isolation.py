"""N-3/N-7/N-8: an in-app restore refuses writes, loses none, and cleans up after itself."""

import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure.backup import create_backup
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import connect
from ppos_api.main import create_app


@pytest.fixture
def app_and_settings(tmp_path: Path) -> tuple[TestClient, Settings]:
    settings = Settings(local_data_dir=tmp_path / "data", auth=False)
    app = create_app(settings)
    return TestClient(app), settings


def _titles(client: TestClient) -> set[str]:
    rows = client.get("/api/tasks", params={"limit": 5000}).json()
    return {t["title"] for t in (rows if isinstance(rows, list) else rows.get("items", rows))}


def test_restore_under_concurrent_writes_loses_no_acknowledged_write(
    app_and_settings: tuple[TestClient, Settings],
) -> None:
    client, settings = app_and_settings
    client.post("/api/tasks", json={"title": "seed"})
    base = create_backup(settings, label="base")  # the backup that will be restored
    stop = threading.Event()
    acked: list[str] = []
    errors: list[int] = []
    lock = threading.Lock()

    def writer(n: int) -> None:
        i = 0
        while not stop.is_set():
            title = f"w{n}-{i}"
            i += 1
            r = client.post("/api/tasks", json={"title": title})
            with lock:
                if r.status_code == 201:
                    acked.append(title)
                elif r.status_code != 503:
                    errors.append(r.status_code)

    threads = [threading.Thread(target=writer, args=(n,)) for n in range(4)]
    for t in threads:
        t.start()
    while len(acked) < 15:
        stop.wait(0.01)
    r = client.post("/api/backup/restore", json={"name": base.path.name, "confirm": True})
    assert r.status_code == 200, r.text
    stop.wait(0.3)
    stop.set()
    for t in threads:
        t.join()
    assert errors == []  # no 500s: a write is either acknowledged or told to retry (503)
    safety = settings.backups_dir / r.json()["safety_backup"]
    # every acknowledged write is in the safety backup or in the live data afterwards
    live = _titles(client)
    import sqlite3
    import tarfile
    import tempfile

    with tempfile.TemporaryDirectory() as tmp, tarfile.open(safety) as tar:
        tar.extract("db/ppos.sqlite3", tmp, filter="data")
        snap = sqlite3.connect(Path(tmp) / "db" / "ppos.sqlite3")
        try:  # closed before the folder is removed: Windows cannot delete an open file
            in_safety = {row[0] for row in snap.execute("select title from tasks")}
        finally:
            snap.close()
    lost = [t for t in acked if t not in in_safety and t not in live]
    assert lost == []
    # the pre-restore plaintext copy is gone once the safety backup is verified
    assert r.json()["previous_data"] is None
    assert not list(settings.local_data_dir.parent.glob("data.pre-restore-*"))


def test_writes_get_503_while_restoring_and_epoch_is_bumped(
    app_and_settings: tuple[TestClient, Settings],
) -> None:
    client, settings = app_and_settings
    maintenance = client.app.state.maintenance  # type: ignore[attr-defined]
    before = client.get("/api/health").json()["restore_epoch"]
    with maintenance.exclusive():
        r = client.post("/api/tasks", json={"title": "x"})
        assert r.status_code == 503 and "Restoring" in r.json()["detail"]
        h = client.get("/api/health").json()
        assert h["restoring"] is True
    assert client.post("/api/tasks", json={"title": "x"}).status_code == 201
    assert client.get("/api/health").json()["restore_epoch"] == before + 1
    # a failed restore does not claim the data changed
    with pytest.raises(RuntimeError), maintenance.exclusive():
        raise RuntimeError("boom")
    assert client.get("/api/health").json()["restore_epoch"] == before + 1
    assert settings.local_data_dir.exists()


def test_restore_closes_every_open_connection_before_the_swap(
    app_and_settings: tuple[TestClient, Settings],
) -> None:
    """Windows cannot rename a folder holding an open SQLite file (WinError 32)."""
    import sqlite3

    from ppos.infrastructure.db import connect

    client, settings = app_and_settings
    client.post("/api/tasks", json={"title": "seed"})
    base = create_backup(settings, label="base")
    straggler = connect(settings.db_path)  # e.g. a reader or a job thread that never closed
    straggler.execute("select count(*) from tasks").fetchone()
    r = client.post("/api/backup/restore", json={"name": base.path.name, "confirm": True})
    assert r.status_code == 200, r.text
    with pytest.raises(sqlite3.ProgrammingError):  # closed by the restore
        straggler.execute("select 1")
    assert not list(settings.local_data_dir.glob("db/*-wal"))  # checkpointed, nothing left open


def test_restoring_an_old_backup_fills_in_the_links_and_tags_of_its_notes(
    app_and_settings: tuple[TestClient, Settings],
) -> None:
    client, settings = app_and_settings
    target = client.post("/api/notes", json={"title": "Target"}).json()["id"]
    client.post("/api/notes", json={"title": "Old", "body": "see [[Target]] #garden"})
    conn = connect(settings.db_path)  # as a version before links and #tags were kept left it
    conn.execute("UPDATE notes SET inline_tags = NULL")
    conn.execute("DELETE FROM note_links")
    conn.close()
    name = client.post("/api/backup", json={}).json()["created"]
    assert "garden" in client.get("/api/notes/tags").text  # filled in once for the running app
    r = client.post("/api/backup/restore", json={"name": name, "confirm": True})
    assert r.status_code == 200, r.text
    assert "garden" in client.get("/api/notes/tags").text
    assert "Old" in client.get(f"/api/notes/{target}/connections").text
