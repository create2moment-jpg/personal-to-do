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

# GET endpoints that are allowed to need the write lock. Each one needs a reason.
WRITES_ON_GET: dict[str, str] = {}

# GET endpoints that cannot be called in this test at all, with the reason.
SKIPPED: dict[str, str] = {
    "/api/health": "answers before any database access (nothing to check)",
}

PARAM_VALUES = {
    "day": "2026-11-24",
    "week_start": "2026-11-23",
    "any_day": "2026-11-24",
    "year": "2026",
    "month": "2026-11",
    "d": "2026-11-24",
}


def _ids(db_path: Path) -> dict[str, str]:
    """One real id per table, so path parameters resolve to demo rows."""
    conn = sqlite3.connect(str(db_path))
    out: dict[str, str] = {}
    for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall():
        try:
            row = conn.execute(f'SELECT id FROM "{name}" LIMIT 1').fetchone()
        except sqlite3.Error:
            continue
        if row:
            out[name] = str(row[0])
    conn.close()
    return out


def _fill(path: str, ids: dict[str, str]) -> str:
    def sub(m: re.Match[str]) -> str:
        name = m.group(1)
        if name in PARAM_VALUES:
            return PARAM_VALUES[name]
        base = re.sub(r"_id$", "", name)
        for table in (base + "s", base, base + "es", base.rstrip("y") + "ies", "tasks"):
            if table in ids:
                return ids[table]
        return "demo"

    return re.sub(r"\{([^}:]+)(?::[^}]*)?\}", sub, path)


def test_every_get_endpoint_answers_while_the_write_lock_is_held(
    settings: Settings, clock: FixedClock
) -> None:
    from ppos_api.main import create_app

    app = create_app(settings, clock)
    with TestClient(
        app,
        base_url="http://127.0.0.1",
        headers={"Authorization": f"Bearer {app.state.api_token}"},
    ) as client:
        seed_demo(app.state.container)
        gets = [
            p
            for p, ops in client.get("/openapi.json").json()["paths"].items()
            if "get" in ops and p not in SKIPPED
        ]
        assert len(gets) > 50  # discovery works
        ids = _ids(settings.db_path)
        slow: list[str] = []
        broken: list[str] = []
        with holding_write_lock(settings.db_path):
            for path in gets:
                url = _fill(path, ids)
                start = time.monotonic()
                try:
                    r = client.get(url)
                except Exception as exc:
                    broken.append(f"{path}: {type(exc).__name__}: {exc}")
                    continue
                took = time.monotonic() - start
                if path in WRITES_ON_GET:
                    continue
                if took > 3:
                    slow.append(f"{path} took {took:.1f}s (status {r.status_code})")
                elif r.status_code >= 500:
                    broken.append(f"{path} -> {r.status_code} {r.text[:120]}")
        assert not slow, "GET endpoints that waited for the write lock:\n" + "\n".join(slow)
        assert not broken, "GET endpoints that failed:\n" + "\n".join(broken)
    assert set(WRITES_ON_GET) <= set(gets)


def test_build_container_still_works_on_a_fresh_folder(tmp_path: Path, clock: FixedClock) -> None:
    c = build_container(Settings(local_data_dir=tmp_path / "d", web_dist_dir=tmp_path / "w"), clock)
    with c.uow.read() as uow:
        assert uow.tasks.find(TaskQuery()) == []
