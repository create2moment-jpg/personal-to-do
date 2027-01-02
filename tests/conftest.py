from __future__ import annotations

import json
import os
import socketserver
import sqlite3
import tempfile
import threading
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos import bootstrap
from ppos.bootstrap import Container, build_container
from ppos.infrastructure import kdf, migrations
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.desktop_notify import NotifySend
from ppos.shared.clock import FixedClock
from ppos_api import unused_look
from ppos_api.main import create_app

# Unix permission bits; Windows protects the user profile with ACLs instead.
POSIX_MODES = os.name == "posix"

# Tuesday 2026-11-24 09:00 UTC
NOW = datetime(2026, 11, 24, 9, 0, tzinfo=timezone.utc)

# ------------------------------------------------------------------ what makes the suite quick
# Nothing here is a setting of the app: each of the three replaces something from outside, in the
# test process only. tests/integration/test_quick_tests.py checks that they change nothing else.

# These files prove something about the cost or the format of real keys, so they pay the real price.
REAL_KEY_COST = {
    "test_backup_copy.py",
    "test_encrypted_backup.py",
    "test_kdf.py",
    "test_lock.py",
    "test_lock_upgrade.py",
    "test_quick_tests.py",
    "test_secrets_vault.py",
    "test_secrets_vault_domain.py",
    "test_secrets_vault_review.py",
}
CHEAP_MEMORY_KIB = 1024  # instead of 128 and 256 MiB


@pytest.fixture(scope="session", autouse=True)
def id_of_this_computer() -> Iterator[None]:
    """Made in a folder of the tests, not in the home of whoever runs them."""
    with tempfile.TemporaryDirectory(prefix="ppos-tests-state-") as folder:
        before = {k: os.environ.get(k) for k in ("XDG_STATE_HOME", "LOCALAPPDATA")}
        os.environ.update(dict.fromkeys(before, folder))
        yield
        for key, value in before.items():
            if value is None:
                del os.environ[key]
            else:
                os.environ[key] = value


@pytest.fixture(autouse=True)
def _cheap_keys(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """A password becomes a key with the same code and format, but without the waiting time."""
    if request.path.name not in REAL_KEY_COST:
        for cost in (kdf.LOCK_KDF, kdf.BACKUP_KDF):
            monkeypatch.setitem(cost, "memory_kib", CHEAP_MEMORY_KIB)


real_prepare_database = migrations.prepare_database
_finished: sqlite3.Connection | None = None
_finished_lock = threading.Lock()


def prepare_database(
    conn: sqlite3.Connection, migrations_dir: Path, auto_migrate: bool
) -> list[int]:
    """A new, empty database gets a copy of one that was really migrated once in this run."""
    global _finished
    if (
        migrations_dir != DEFAULT_MIGRATIONS_DIR
        or conn.execute("SELECT 1 FROM sqlite_master").fetchone()
    ):
        return real_prepare_database(conn, migrations_dir, auto_migrate)
    with _finished_lock:
        if _finished is None:
            made = sqlite3.connect(":memory:", isolation_level=None, check_same_thread=False)
            made.execute("PRAGMA foreign_keys = ON")
            real_prepare_database(made, migrations_dir, auto_migrate)
            _finished = made
        _finished.backup(conn)
        return sorted(migrations.applied(_finished))


bootstrap.prepare_database = prepare_database

# An app of an earlier test lives on until the run ends, and after five minutes it made its daily
# backup in the middle of another test, in that one's PPOS_STAGING_DIR. Tests call step().
unused_look.PAUSE_S = threading.TIMEOUT_MAX

# A local test server looks every half second whether it should stop: every one cost that much.
socketserver.BaseServer.serve_forever.__defaults__ = (0.01,)


# ------------------------------------------------------------- one part of the suite per process
# scripts/run_tests.py starts these processes and checks that together they ran every test once.


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption("--part", metavar="I/N", help="run only part I of N (whole files)")
    parser.addoption("--part-report", metavar="FILE", help="write what was collected and run")


def parts(files: list[str], n: int) -> dict[str, int]:
    """Which part each file belongs to, given the file of every test: about as much work each.
    Measured: a test with real keys takes about ten times as long as one that needs no database."""

    def weight(file: str) -> int:
        return 1 if "unit" in Path(file).parts else 10 if Path(file).name in REAL_KEY_COST else 3

    counts = {f: files.count(f) * weight(f) for f in set(files)}
    load, where = [0] * n, {}
    for f in sorted(counts, key=lambda f: (-counts[f], f)):
        where[f] = load.index(min(load))
        load[where[f]] += counts[f]
    return where


class PartReport:
    def __init__(self, target: str) -> None:
        self.target, self.collected, self.ran = target, [], []  # type: ignore[var-annotated]

    def pytest_runtest_logfinish(self, nodeid: str) -> None:
        self.ran.append(nodeid)

    def pytest_sessionfinish(self) -> None:
        text = json.dumps({"collected": self.collected, "ran": self.ran})
        Path(self.target).write_text(text, encoding="utf-8")


def pytest_configure(config: pytest.Config) -> None:
    if target := config.getoption("--part-report"):
        config.pluginmanager.register(PartReport(target), "part-report")


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    if report := config.pluginmanager.get_plugin("part-report"):
        report.collected = [i.nodeid for i in items]
    if part := config.getoption("--part"):
        i, n = (int(x) for x in part.split("/"))
        if not 1 <= i <= n:
            raise pytest.UsageError("--part: use I/N with I from 1 to N")
        where = parts([str(item.path) for item in items], n)
        mine = [item for item in items if where[str(item.path)] == i - 1]
        config.hook.pytest_deselected(items=[x for x in items if where[str(x.path)] != i - 1])
        items[:] = mine


@pytest.fixture
def clock() -> FixedClock:
    return FixedClock(NOW)


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web")


@pytest.fixture(autouse=True)
def no_desktop(monkeypatch: pytest.MonkeyPatch) -> None:
    """No test shows a notification on the desktop of whoever runs it."""
    monkeypatch.setattr(NotifySend, "problem", lambda self: "no desktop in tests")
    monkeypatch.setattr(NotifySend, "show", lambda self, title, text: False)


@pytest.fixture
def container(settings: Settings, clock: FixedClock) -> Container:
    return build_container(settings, clock)


@pytest.fixture
def client(settings: Settings, clock: FixedClock) -> Iterator[TestClient]:
    app = create_app(settings, clock)
    with TestClient(
        app,
        base_url="http://127.0.0.1",
        headers={"Authorization": f"Bearer {app.state.api_token}"},
    ) as c:
        yield c


def latest_schema_version() -> int:
    from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR
    from ppos.infrastructure.migrations import discover

    return len(discover(DEFAULT_MIGRATIONS_DIR))
