"""A restore inside the app and the work that runs in the background: closing a connection that
another thread is using can end the whole program, so the restore waits, or changes nothing."""

import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure import db as db_mod
from ppos.infrastructure.backup import (
    BackupError,
    create_backup,
    previous_copies,
    restore_into_running_app,
)
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_connections
from ppos_api.main import create_app


@pytest.fixture
def seeded(tmp_path: Path) -> Iterator[tuple[TestClient, Settings, Path]]:
    settings = Settings(
        local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web", auth=False
    )
    client = TestClient(create_app(settings), base_url="http://127.0.0.1")
    assert client.post("/api/tasks", json={"title": "in the backup"}).status_code == 201
    archive = create_backup(settings, label="base").path
    assert client.post("/api/tasks", json={"title": "made after"}).status_code == 201
    yield client, settings, archive
    close_connections(settings.db_path)


def _busy(client: TestClient) -> tuple[threading.Event, list[object]]:
    """A background job (like reading a document) that holds a database connection."""
    container = client.app.state.container  # type: ignore[attr-defined]
    inside, go = threading.Event(), threading.Event()
    seen: list[object] = []

    def job() -> None:
        try:
            with container.uow.read() as uow:
                inside.set()
                go.wait(20)
                seen.append(uow.conn.execute("SELECT count(*) FROM tasks").fetchone()[0])
        except BaseException as exc:
            seen.append(exc)

    container.documents.jobs.submit("test", job)
    assert inside.wait(10)
    return go, seen


def _jobs_done(client: TestClient) -> None:
    client.app.state.container.documents.jobs.wait_idle()  # type: ignore[attr-defined]


def test_a_restore_waits_for_a_job_that_uses_the_database(
    seeded: tuple[TestClient, Settings, Path],
) -> None:
    client, settings, archive = seeded
    go, seen = _busy(client)
    done: list[object] = []
    restore = threading.Thread(
        target=lambda: done.append(restore_into_running_app(settings, archive))
    )
    restore.start()
    try:
        time.sleep(1.5)
        assert not done and restore.is_alive()  # it waits
    finally:
        go.set()
        restore.join(30)
    _jobs_done(client)
    assert done and seen == [2]  # the job finished on the data it began with
    assert client.get("/api/tasks/count").status_code == 200


def test_work_that_starts_during_the_swap_waits_for_the_restored_data(
    seeded: tuple[TestClient, Settings, Path],
) -> None:
    client, settings, _ = seeded
    container = client.app.state.container  # type: ignore[attr-defined]
    seen: list[object] = []

    def job() -> None:
        with container.uow.read() as uow:
            seen.append(uow.conn.execute("SELECT count(*) FROM tasks").fetchone()[0])

    with db_mod.swapping(settings.db_path):
        container.documents.jobs.submit("test", job)
        time.sleep(0.5)
        assert not seen
    _jobs_done(client)
    assert seen == [2]


def test_a_restore_gives_up_on_a_job_that_does_not_end(
    seeded: tuple[TestClient, Settings, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, settings, archive = seeded
    monkeypatch.setattr(db_mod, "SWAP_WAIT", 0.3)
    go, seen = _busy(client)
    try:
        with pytest.raises(BackupError, match="nothing was changed"):
            restore_into_running_app(settings, archive)
    finally:
        go.set()
    _jobs_done(client)
    assert seen == [2] and not previous_copies(settings)
    assert client.get("/api/tasks/count").json()["total"] == 2


def test_closing_the_connections_waits_for_a_job_too(
    seeded: tuple[TestClient, Settings, Path],
) -> None:
    client, settings, _ = seeded
    go, seen = _busy(client)
    closing = threading.Thread(target=close_connections, args=(settings.db_path,))
    closing.start()
    try:
        time.sleep(0.5)
        assert closing.is_alive()  # it waits
    finally:
        go.set()
        closing.join(30)
    _jobs_done(client)
    assert seen == [2]
