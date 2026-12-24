"""The app stays fast as the data grows (B-082): the work the main reads do on five years of data.

Counted, not timed, so a busy machine never makes it fail: SQL statements, rows handed to Python,
and SQLite's own steps (in thousands; about 100 a millisecond). The limits are about one and a half
times what each read needs today, and three times for the steps, because another SQLite version may
choose another way to run the same query. A limit that is passed means that something reads
everything, or asks once per row: look at the query first, and raise the limit only for a reason.

For times on this machine: ``python scripts/bench_api.py``.
"""

from __future__ import annotations

import importlib.util
import sqlite3
import threading
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure import sqlite_repos
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock
from ppos_api.main import create_app

_spec = importlib.util.spec_from_file_location(
    "synthetic_data", Path(__file__).parents[2] / "scripts" / "synthetic_data.py"
)
assert _spec and _spec.loader
big = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(big)
HUB_NOTE, COMMON_NOTE, PLAIN_NOTE = big.HUB_NOTE, big.COMMON_NOTE, big.PLAIN_NOTE

STEP = 1000


@dataclass
class Work:
    statements: int = 0
    rows: int = 0
    ksteps: int = 0


class Counter:
    """Counts what every connection of the app does for a request. The app's own background work
    (reading pictures, copies) may run at any moment, more so on a busy machine: not counted."""

    def __init__(self) -> None:
        self._work = Work()

    @property
    def work(self) -> Work:
        mine = threading.current_thread().name.startswith(("AnyIO", "MainThread", "asyncio"))
        return self._work if mine else Work()

    @work.setter
    def work(self, work: Work) -> None:
        self._work = work

    def connect(self, path: Path | str) -> sqlite3.Connection:
        conn = connect(path)

        def row(cursor: sqlite3.Cursor, values: tuple[Any, ...]) -> sqlite3.Row:
            self.work.rows += 1
            return sqlite3.Row(cursor, values)

        def step() -> int:
            self.work.ksteps += 1
            return 0

        def statement(sql: str) -> None:
            if not sql.startswith("--"):  # the full-text index's own statements inside one of ours
                self.work.statements += 1

        conn.row_factory = row
        conn.set_trace_callback(statement)
        conn.set_progress_handler(step, STEP)
        return conn


@pytest.fixture(scope="module")
def counted(tmp_path_factory: pytest.TempPathFactory) -> Iterator[tuple[TestClient, Counter]]:
    settings = big.build(tmp_path_factory.mktemp("big") / "data")
    counter = Counter()
    with pytest.MonkeyPatch.context() as patch:
        app = create_app(settings, FixedClock(big.NOW))
        patch.setattr(sqlite_repos, "connect", counter.connect)
        headers = {"Authorization": f"Bearer {app.state.api_token}"}
        with TestClient(app, base_url="http://127.0.0.1", headers=headers) as client:
            client.get("/api/notes")  # one-off work of the first read
            yield client, counter


# path: (statements, rows, thousands of steps)
LIMITS: dict[str, tuple[int, int, int]] = {
    "/api/today": (33, 1600, 2400),
    "/api/weeks/2026-11-24": (54, 1700, 2400),
    "/api/calendar/month/2026-11": (27, 3700, 1440),
    "/api/days/2026-11-24/timeline": (14, 140, 40),
    "/api/tasks?limit=200": (6, 300, 1120),
    "/api/tasks?limit=200&q=plan": (6, 300, 1280),
    "/api/tasks/count": (6, 20, 174),
    "/api/tasks/blocked-ids": (6, 130, 380),
    "/api/tasks/without-estimate": (6, 2300, 740),
    "/api/tasks/trash": (14, 78, 196),
    "/api/tasks/roadmap": (6, 2400, 680),
    "/api/tasks/rollups": (6, 3800, 940),
    "/api/tasks/trails": (6, 2400, 580),
    "/api/notes": (12, 160, 148),
    "/api/notes/tags": (6, 5800, 106),
    "/api/notes/titles": (6, 7500, 240),
    "/api/notes/graph": (9, 20000, 500),
    f"/api/notes/{HUB_NOTE}": (6, 20, 40),
    f"/api/notes/{HUB_NOTE}/connections": (12, 1100, 66),
    f"/api/notes/{COMMON_NOTE}/connections": (12, 6600, 660),
    f"/api/notes/{PLAIN_NOTE}/connections": (12, 20, 40),
    # rows: the kinds the best 20 left out get 3 places each, and a note among them its home
    "/api/search?q=planning": (11, 45, 1140),
    "/api/projects": (6, 20, 40),
    "/api/projects/stats": (6, 20, 1900),
    # the page of one project: about 800 of the 10,000 tasks are its own
    "/api/projects/p1/page": (28, 160, 390),
    "/api/projects/side-by-side": (8, 220, 1100),
    "/api/goals": (12, 1500, 1160),
    "/api/people": (6, 90, 40),
    "/api/people-overview": (110, 16000, 960),
    "/api/people-overview/h1": (23, 23000, 1200),
    "/api/sprints": (6, 75, 40),
    "/api/prepare?person=h1": (33, 13000, 1000),
    "/api/prepare?meeting=m7": (40, 12000, 900),
    "/api/sprints/s1/summary": (9, 71, 192),
    # one of them says which meetings have a note (B-119)
    "/api/meetings?start=2026-11-01&end=2026-11-30": (22, 440, 40),
    "/api/insights/trends": (30, 4200, 1940),
}


@pytest.mark.parametrize("path", LIMITS)
def test_the_work_of_a_read_stays_small(counted: tuple[TestClient, Counter], path: str) -> None:
    client, counter = counted
    counter.work = Work()
    assert client.get(path).status_code == 200
    work = counter.work
    statements, rows, ksteps = LIMITS[path]
    assert 0 < work.statements <= statements, work  # 0: nothing was counted at all
    assert work.rows <= rows, work
    assert work.ksteps <= ksteps, work


# what: (thousands of steps). None may read the whole search index for one row (B-094).
WRITE_LIMITS = {"note": 40, "task": 40, "rename": 1500}
# statements: what a save runs today. Nothing may come into the path of a save on the side (B-093)
# (rename: one more since it asks, by index, for a name links still have from an earlier rename)
WRITE_STATEMENTS = {"note": 20, "task": 17, "rename": 3608}


@pytest.mark.parametrize("what", WRITE_LIMITS)
def test_the_work_of_a_save_stays_small(counted: tuple[TestClient, Counter], what: str) -> None:
    client, counter = counted
    task_id = client.get("/api/tasks?limit=1").json()[0]["id"]
    path, body = {
        "note": (f"/api/notes/{PLAIN_NOTE}", {"body": "a few new words"}),
        "task": (f"/api/tasks/{task_id}", {"title": "a new title"}),
        # the links to it in more than 200 other notes are rewritten
        "rename": (f"/api/notes/{HUB_NOTE}", {"title": "Atlas start"}),
    }[what]
    counter.work = Work()
    assert client.patch(path, json=body).status_code == 200
    assert 0 < counter.work.statements <= WRITE_STATEMENTS[what], counter.work
    assert counter.work.ksteps <= WRITE_LIMITS[what], counter.work
