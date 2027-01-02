"""Reads take no write lock (B-080): ``uow.read()`` is a deferred, query-only transaction."""

from __future__ import annotations

import re
import sqlite3
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import TaskQuery
from ppos.bootstrap import Container, build_container
from ppos.demo import seed_demo
from ppos.infrastructure.config import Settings
from ppos.infrastructure.sqlite_repos import ReadOnlyUnitOfWorkError
from ppos.shared.clock import FixedClock


@contextmanager
def holding_write_lock(db_path: Path) -> Iterator[None]:
    """Another connection with an open write transaction (what a slow save looks like)."""
    other = sqlite3.connect(str(db_path), isolation_level=None, timeout=1)
    other.execute("BEGIN IMMEDIATE")
    try:
        yield
    finally:
        other.execute("ROLLBACK")
        other.close()


def test_a_read_finishes_while_another_connection_holds_the_write_lock(
    container: Container, settings: Settings
) -> None:
    container.tasks.create("Visible to readers")
    with holding_write_lock(settings.db_path):
        start = time.monotonic()
        with container.uow.read() as uow:
            titles = [t.title for t in uow.tasks.find(TaskQuery())]
        assert time.monotonic() - start < 2  # the busy timeout is 10 s: it never waited
    assert "Visible to readers" in titles


def test_a_write_unit_still_waits_for_the_write_lock(
    container: Container, settings: Settings
) -> None:
    done = threading.Event()

    def writer() -> None:
        container.tasks.create("Waits its turn")
        done.set()

    with holding_write_lock(settings.db_path):
        t = threading.Thread(target=writer)
        t.start()
        assert not done.wait(0.5)  # queued behind the other writer
    t.join(15)
    assert done.is_set()


def test_a_write_inside_a_read_unit_raises_and_changes_nothing(container: Container) -> None:
    task = container.tasks.create("Original")
    with pytest.raises(sqlite3.OperationalError, match="readonly"), container.uow.read() as uow:
        uow.conn.execute("UPDATE tasks SET title = 'Changed' WHERE id = ?", (task.id,))
    with pytest.raises(sqlite3.OperationalError, match="readonly"), container.uow.read() as uow:
        uow.audit.record("task", task.id, "sneaky")
    assert container.tasks.get(task.id).title == "Original"


def test_commit_inside_a_read_unit_raises(container: Container) -> None:
    with pytest.raises(ReadOnlyUnitOfWorkError), container.uow.read() as uow:
        uow.commit()


def test_a_read_sees_one_snapshot_even_while_others_commit(container: Container) -> None:
    container.tasks.create("First")
    with container.uow.read() as uow:
        before = len(uow.tasks.find(TaskQuery()))
        container.tasks.create("Second")  # committed by a different connection mid-read
        after = len(uow.tasks.find(TaskQuery()))
    assert before == after == 1
    with container.uow.read() as uow:
        assert len(uow.tasks.find(TaskQuery())) == 2


def test_parallel_reads_do_not_queue_behind_a_writer_or_each_other(
    container: Container, settings: Settings
) -> None:
    for i in range(30):
        container.tasks.create(f"Task {i}")
    errors: list[BaseException] = []

    def read() -> None:
        try:
            with container.uow.read() as uow:
                assert len(uow.tasks.find(TaskQuery())) == 30
        except BaseException as exc:
            errors.append(exc)

    with holding_write_lock(settings.db_path):
        threads = [threading.Thread(target=read) for _ in range(8)]
        start = time.monotonic()
        for t in threads:
            t.start()
        for t in threads:
            t.join(8)
        elapsed = time.monotonic() - start
    assert not errors
    assert elapsed < 4  # every one would wait out the 10 s busy timeout if reads took the lock


def test_a_read_closes_its_connection_even_when_it_fails(container: Container) -> None:
    seen: list[sqlite3.Connection] = []
    with container.uow.read() as uow:
        seen.append(uow.conn)
    with pytest.raises(ValueError), container.uow.read() as uow:
        seen.append(uow.conn)
        raise ValueError("boom")
    for conn in seen:
        with pytest.raises(sqlite3.ProgrammingError):  # closed, so a restore can swap the folder
            conn.execute("SELECT 1")


# --- every GET endpoint, on demo data, while the write lock is held elsewhere -----------------

# GET endpoints that cannot succeed in this test, each with the reason. Everything else must
# answer 2xx without waiting for the write lock.
EXCEPTIONS: dict[str, str] = {
    "/api/health": "answers from its own plain connection (no unit of work); checked elsewhere",
    "/api/backup/previous/{name}/check": "needs the plaintext copy a restore leaves behind",
    **{
        f"/api/update/{name}": "this computer only; checked with the update tests"
        for name in ("job", "status")
    },
    **{
        f"/api/secrets-vault/{name}": "refuses the API token; checked in test_secrets_vault_api.py"
        for name in (
            "status",
            "versions",
            "entries",
            "entries/deleted",
            "recovery",
            "recovery/questions",
        )
    },
}

PARAMS = {  # path parameter -> a valid value (filled in by ``_values`` from the demo data)
    "day": "2026-11-24",
    "monday": "2026-11-23",
    "week_start": "2026-11-23",
    "any_day": "2026-11-24",
    "month": "2026-11",
    "year": "2026",
    "d": "2026-11-24",
    "version": "1",
}
TABLES = {  # path parameter -> table whose first row is a valid value
    "task_id": "tasks",
    "note_id": "notes",
    "pad_id": "scratch_pads",
    "project_id": "projects",
    "person_id": "people",
    "meeting_id": "meetings",
    "sprint_id": "sprints",
    "goal_id": "goals",
    "skill_id": "skills",
    "fact_id": "facts",
    "doc_id": "documents",
    "node_id": "book_nodes",
    "book_id": "books",
    "expectation_id": "career_expectations",
    "topic_id": "topics",
    "link_id": "links",
}
QUERY = {  # endpoints with required query parameters -> the query to send
    "/api/search": "q=planning",
    "/api/search/find": "q=planning",
    "/api/boards/search": "q=planning",
    "/api/assistant/search": "q=planning",
    "/api/documents/search": "q=planning",
    "/api/links": "entity_type=task&entity_id={task_id}",
    "/api/tasks/refs": "ids={task_id}",
    "/api/meetings": "start=2026-11-23&end=2026-11-30",
    "/api/book-trash": "book_id={book_id}",
    "/api/prepare": "person={person_id}",
    "/api/reminders/here": "page=page-for-read-test&can=no",
    "/api/reminders/quiet": "page=page-for-read-test",
    "/api/prepare/lines": "key=person:{person_id}",
    "/api/dialogues/{ident}/holds/all": "goal=x",
    "/api/dialogues/{ident}/field": "name=ask",
}
PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000d49444154789c6360f8cfc0f01f0005000201a5f645400000000049454e44ae426082"
)


def _values(client: TestClient, settings: Settings, container: Container) -> dict[str, str]:
    """A real id for every path parameter, made on top of the demo data where it has none."""
    conn = sqlite3.connect(str(settings.db_path))
    out = dict(PARAMS)
    for param, table in TABLES.items():
        row = conn.execute(f'SELECT id FROM "{table}" LIMIT 1').fetchone()
        if row:
            out[param] = str(row[0])
    conn.close()
    out["board_id"] = container.boards.create("Bench board").id
    out["chart_id"] = container.mandalas.add("Topic").id
    # one thing on the board, so that there is a version to ask for
    item = {"id": "s1", "kind": "sticky", "x": 0, "y": 0, "w": 160, "h": 100}
    client.post(f"/api/boards/{out['board_id']}/changes", json={"upserts": [item]})
    kept = client.post(f"/api/boards/{out['board_id']}/versions", json={"name": "Bench"})
    out["number"] = str(kept.json()["number"])
    out["run_id"] = container.workflows.run("week_review").id
    out["review_id"] = client.post(
        "/api/reviews", json={"kind": "month", "period": "2026-11"}
    ).json()["id"]
    out["name"] = client.post("/api/notes/attachments", content=PNG).json()["name"]
    out["board_image"] = client.post(f"/api/boards/{out['board_id']}/images", content=PNG).json()[
        "name"
    ]
    body = {"id": "dialogue-for-read", "title": "R", "day": "2026-11-24"}
    prop = {"name": "Bench", "type": "text"}
    out["property_id"] = client.post("/api/notes/properties", json=prop).json()["id"]
    out["ident"] = client.post("/api/dialogues", json=body).json()["id"]
    return out


def _fill(path: str, values: dict[str, str]) -> str:
    def sub(m: re.Match[str]) -> str:
        name = m.group(1)
        if name == "name" and path.startswith("/api/boards/files"):
            return values["board_image"]
        if name == "name" and path.startswith("/api/backup"):
            return values["backup"]
        return values[name]

    url = re.sub(r"\{([^}:]+)(?::[^}]*)?\}", sub, path)
    if path in QUERY:
        url += "?" + QUERY[path].format(**values)
    return url


def test_every_get_endpoint_answers_2xx_while_the_write_lock_is_held(
    settings: Settings, clock: FixedClock
) -> None:
    from ppos.infrastructure.backup import create_backup
    from ppos_api.main import create_app

    app = create_app(settings, clock)
    with TestClient(
        app,
        base_url="http://127.0.0.1",
        headers={"Authorization": f"Bearer {app.state.api_token}"},
    ) as client:
        container = app.state.container
        seed_demo(container)
        client.post("/api/scratch", json={"id": "pad-for-read-test", "body": "x"})
        values = _values(client, settings, container)
        values["backup"] = create_backup(settings, label="manual").path.name
        container.career.sync()
        gets = [p for p, ops in client.get("/openapi.json").json()["paths"].items() if "get" in ops]
        assert len(gets) > 50  # discovery works
        assert set(EXCEPTIONS) <= set(gets)  # the list does not keep names that are gone
        failed: list[str] = []
        with holding_write_lock(settings.db_path):
            for path in gets:
                if path in EXCEPTIONS:
                    continue
                url = _fill(path, values)
                start = time.monotonic()
                r = client.get(url)
                took = time.monotonic() - start
                if took > 3:
                    failed.append(f"{path} waited {took:.1f}s for the write lock")
                elif not 200 <= r.status_code < 300:
                    failed.append(f"{path} -> {r.status_code} {r.text[:100]}  ({url})")
        assert not failed, "GET endpoints that did not answer 2xx quickly:\n" + "\n".join(failed)


def test_build_container_still_works_on_a_fresh_folder(tmp_path: Path, clock: FixedClock) -> None:
    c = build_container(Settings(local_data_dir=tmp_path / "d", web_dist_dir=tmp_path / "w"), clock)
    with c.uow.read() as uow:
        assert uow.tasks.find(TaskQuery()) == []
