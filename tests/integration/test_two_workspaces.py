"""Two workspaces in one process never mix (B-089, ADR-0007).

Two data folders are open side by side, like two profiles would be. Whatever one of them does, the
other must not notice: rows, search, settings, the lock's key, undo, retry memory, background jobs,
backups, a restore, tokens and paired browsers.
"""

from __future__ import annotations

import ast
import re
import threading
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import TaskQuery
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import connect
from ppos.infrastructure.pairing import new_pairing_code
from ppos_api.main import create_app
from ppos_api.workspace import Workspace, open_workspace
from tests.pdfgen import make_pdf

ROOT = Path(__file__).parents[2]


def _settings(folder: Path) -> Settings:
    # the same folder name in two places: nothing may tell them apart by name only
    return Settings(local_data_dir=folder / "data", web_dist_dir=folder / "no-web")


def _client(settings: Settings) -> TestClient:
    app = create_app(settings)
    return TestClient(
        app,
        base_url="http://127.0.0.1",
        headers={"Authorization": f"Bearer {app.state.api_token}"},
    )


def _workspace(client: TestClient) -> Workspace:
    found: Workspace = client.app.state.workspace  # type: ignore[attr-defined]
    return found


@pytest.fixture
def two(tmp_path: Path) -> Iterator[tuple[TestClient, TestClient]]:
    with _client(_settings(tmp_path / "a")) as a, _client(_settings(tmp_path / "b")) as b:
        yield a, b


def _titles(client: TestClient) -> list[str]:
    return [t["title"] for t in client.get("/api/tasks").json()]


def test_rows_search_and_settings_stay_apart(two: tuple[TestClient, TestClient]) -> None:
    a, b = two
    a.post("/api/tasks", json={"title": "Water the giraffe"})
    note = a.post("/api/notes", json={"title": "Giraffe", "body": "tall #zoo"}).json()
    assert a.get("/api/search?q=giraffe").json() and not b.get("/api/search?q=giraffe").json()
    assert _titles(b) == [] and b.get("/api/notes").json() == []
    assert b.get(f"/api/notes/{note['id']}").status_code == 404
    assert a.get("/api/notes/tags").json() and not b.get("/api/notes/tags").json()

    before = b.get("/api/settings").json()
    assert a.patch("/api/settings", json={"default_task_minutes": 55}).status_code == 200
    assert a.get("/api/settings").json()["default_task_minutes"] == 55
    assert b.get("/api/settings").json() == before


def test_the_lock_opens_one_workspace_only(two: tuple[TestClient, TestClient]) -> None:
    a, b = two
    for client in two:
        r = client.post("/api/lock/setup", json={"password": "the same words twice"})
        assert r.status_code == 201
        client.post("/api/lock/lock")
    assert a.post("/api/lock/unlock", json={"password": "the same words twice"}).status_code == 200
    assert a.get("/api/lock").json()["unlocked"] is True
    assert b.get("/api/lock").json()["unlocked"] is False
    b.post("/api/lock/unlock", json={"password": "the same words twice"})
    keys = [_workspace(c).container.locks.key() for c in two]
    assert keys[0] != keys[1]
    b.post("/api/lock/lock")
    assert a.get("/api/lock").json()["unlocked"] is True


def test_undo_and_retry_memory_stay_apart(two: tuple[TestClient, TestClient]) -> None:
    a, b = two
    goal = a.post("/api/goals", json={"title": "Run", "horizon": "year"}).json()
    token = a.delete(f"/api/goals/{goal['id']}").json()["undo"]
    assert b.post(f"/api/goals/undo-delete/{token}").status_code == 404
    assert a.post(f"/api/goals/undo-delete/{token}").status_code == 200

    # the same retry key in both: B makes its own note instead of being told about A's
    copy = {"title": "Copy", "body": "x", "client_key": "same-key-in-both"}
    first, second = (c.post("/api/notes", json=copy).json()["id"] for c in two)
    assert first != second
    assert b.get(f"/api/notes/{second}").status_code == 200


def test_background_jobs_stay_apart(two: tuple[TestClient, TestClient]) -> None:
    a, b = two
    jobs = [_workspace(c).container.documents.jobs for c in two]
    assert jobs[0] is not jobs[1]
    waiting, started = threading.Event(), threading.Event()
    jobs[0].submit("slow", lambda: (started.set(), waiting.wait(20), None)[2])
    assert started.wait(10)
    try:  # A's queue is busy; B's own queue still works, on B's data
        pdf = make_pdf([["Reviewed the giraffe enclosure and wrote it down."]])
        r = b.post("/api/documents?filename=b.pdf&kind=performance_report", content=pdf)
        doc = r.json()["document"]["id"]
        jobs[1].wait_idle()  # type: ignore[attr-defined]
        assert b.get(f"/api/documents/{doc}").json()["status"] == "ready"
        assert a.get(f"/api/documents/{doc}").status_code == 404
    finally:
        waiting.set()


def test_a_restore_touches_one_workspace_only(two: tuple[TestClient, TestClient]) -> None:
    a, b = two
    a.post("/api/tasks", json={"title": "in the backup"})
    backup = a.post("/api/backup", json={}).json()["created"]
    a.post("/api/tasks", json={"title": "made later"})
    b.post("/api/tasks", json={"title": "of B"})
    goal = b.post("/api/goals", json={"title": "Run", "horizon": "year"}).json()
    undo = b.delete(f"/api/goals/{goal['id']}").json()["undo"]
    b.post("/api/lock/setup", json={"password": "a few words here"})
    epoch = b.get("/api/health").json()["restore_epoch"]
    held = connect(_workspace(b).settings.db_path)  # a unit of work of B in the middle of its job
    try:
        r = a.post("/api/backup/restore", json={"name": backup, "confirm": True})
        assert r.status_code == 200, r.text
        assert held.execute("SELECT title FROM tasks").fetchone()[0] == "of B"  # still open
    finally:
        held.close()
    assert _titles(a) == ["in the backup"] and _titles(b) == ["of B"]
    assert a.get("/api/health").json()["restore_epoch"] > 0
    assert b.get("/api/health").json()["restore_epoch"] == epoch
    assert b.get("/api/lock").json()["unlocked"] is True
    assert b.post(f"/api/goals/undo-delete/{undo}").status_code == 200

    with _workspace(a).maintenance.exclusive():  # while A restores, B works
        assert a.post("/api/tasks", json={"title": "x"}).status_code == 503
        assert b.post("/api/tasks", json={"title": "meanwhile"}).status_code == 201


def test_backups_and_their_problems_stay_apart(two: tuple[TestClient, TestClient]) -> None:
    a, b = two
    _workspace(a).auto_backup.problem = {
        "message": "Automatic backup failed: disk full",
        "at": "2999-01-01T00:00:00+00:00",
    }
    assert a.get("/api/health").json()["backup_problem"]
    assert b.get("/api/health").json()["backup_problem"] is None
    assert b.get("/api/backup").json()["auto_error"] is None
    assert b.post("/api/backup", json={}).status_code == 201  # B's backup says nothing about A's
    assert a.get("/api/backup").json()["auto_error"] is not None
    assert a.get("/api/backup").json()["count"] == 0


def test_copies_in_a_second_place_stay_apart(
    two: tuple[TestClient, TestClient], tmp_path: Path
) -> None:
    a, b = two
    (tmp_path / "usb").mkdir()
    words = {"folder": str(tmp_path / "usb"), "passphrase": "synthetic copy phrase"}
    assert a.post("/api/backup/copy", json=words).status_code == 201
    assert a.get("/api/backup/copy").json()["configured"] is True
    assert b.get("/api/backup/copy").json()["configured"] is False
    with _workspace(b).maintenance.exclusive(), _workspace(a).copier._hold():
        pass  # a restore of B does not hold up a copy of A


def test_tokens_and_paired_browsers_open_one_workspace_only(
    two: tuple[TestClient, TestClient],
) -> None:
    a, b = two
    ws_a, ws_b = _workspace(a), _workspace(b)
    assert ws_a.api_token != ws_b.api_token and ws_a.install_id != ws_b.install_id
    stolen = {"Authorization": f"Bearer {ws_a.api_token}"}
    assert b.get("/api/tasks", headers=stolen).status_code == 401

    code = new_pairing_code(ws_a.settings)
    del a.headers["Authorization"], b.headers["Authorization"]
    assert b.get(f"/?pair={code}", follow_redirects=False).status_code == 403
    r = a.get(f"/?pair={code}", follow_redirects=False)
    assert r.status_code == 303
    bind = {"X-PPOS-Bind": r.headers["location"].split("=")[-1]}
    assert a.get("/api/tasks", headers=bind).status_code == 200
    for name, value in a.cookies.items():
        b.cookies.set(name, value)
        b.cookies.set(name.replace(ws_a.install_id, ws_b.install_id), value)
    assert b.get("/api/tasks", headers=bind).status_code == 401


def test_every_part_of_the_app_asks_for_the_current_workspace(tmp_path: Path) -> None:
    """One app, and the answer of the one place changes: everything must follow it. A closure or a
    module that remembered the first workspace would still answer for that one."""
    with _client(_settings(tmp_path / "a")) as client:
        first = _workspace(client)
        client.post("/api/tasks", json={"title": "of the first"})
        second = open_workspace(_settings(tmp_path / "b"))
        client.app.state.workspace = second  # type: ignore[attr-defined]

        assert client.get("/api/tasks").status_code == 401  # the first one's token
        client.headers["Authorization"] = f"Bearer {second.api_token}"
        assert _titles(client) == []
        assert client.get("/api/health").json()["data_dir"] == str(second.settings.local_data_dir)
        assert client.get("/api/backup").json()["folder"] == str(second.settings.backups_dir)
        with first.maintenance.exclusive():
            assert client.post("/api/tasks", json={"title": "second"}).status_code == 201
        with second.maintenance.exclusive():
            assert client.post("/api/tasks", json={"title": "no"}).status_code == 503
            assert client.get("/api/health").json()["restoring"] is True
        code = new_pairing_code(second.settings)
        del client.headers["Authorization"]
        client.get(f"/?pair={code}", follow_redirects=False)
        assert [n for n in client.cookies if n.endswith(second.install_id)]
        assert [t.title for t in first.container.tasks.find(TaskQuery())] == ["of the first"]


# Shared by the whole process on purpose; none of them says anything about a workspace.
SHARED_ON_PURPOSE = {
    # the locks this process holds on data folders, each by its own lock file (device and number)
    "packages/ppos/infrastructure/data_lock.py:_OURS",
    "packages/ppos/domain/settings.py:_ZONES",  # the names of the world's time zones
    "packages/ppos/infrastructure/db.py:_open",  # open connections, each with its own file
    "packages/ppos/infrastructure/db.py:_open_lock",
    # the databases whose folder is being swapped, each by its own file: every connection asks here
    "packages/ppos/infrastructure/db.py:_swaps",
    # one password check at a time: it limits the memory of the whole computer, not of one workspace
    "packages/ppos/infrastructure/kdf.py:_one_at_a_time",
    "packages/ppos/infrastructure/pairing.py:_FILE_LOCK",  # one writer at a time, of any file
    "packages/ppos/infrastructure/piped.py:_live",  # the tools running now: ended with the process
    # the scratch folders in PPOS_STAGING_DIR this process works in now, each by its own full path
    # and removed when the work ends; nothing is read from them for another
    "packages/ppos/infrastructure/scratch.py:_ACTIVE",
    # questions to folders that may hang, by the full path: one waiting thread for a place
    "packages/ppos/infrastructure/synced_folders.py:_open",
    "packages/ppos/infrastructure/synced_folders.py:_open_lock",
}


def _empty_store(value: ast.expr | None) -> bool:
    """`{}`, `[]`, `None`, `set()`, `Lock()`, ...: a module name that is filled in later."""
    if isinstance(value, ast.Constant):
        return value.value is None
    if isinstance(value, ast.Dict):
        return not value.keys
    if isinstance(value, ast.List):
        return not value.elts
    if isinstance(value, ast.Call):
        name = ast.unparse(value.func).rsplit(".", 1)[-1]
        stores = r"set|dict|list|defaultdict|OrderedDict|deque|local|ContextVar|Weak\w+|R?Lock"
        return bool(re.fullmatch(stores, name)) and not value.args
    return False


def _kept_in_modules(path: Path) -> Iterator[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    scopes: list[list[ast.stmt]] = [tree.body]
    scopes += [n.body for n in ast.walk(tree) if isinstance(n, ast.ClassDef)]
    for body in scopes:
        for node in body:
            if isinstance(node, ast.Assign) and _empty_store(node.value):
                yield from (ast.unparse(t) for t in node.targets)
            elif isinstance(node, ast.AnnAssign) and _empty_store(node.value):
                in_class = body is not tree.body
                if not in_class or "ClassVar" in ast.unparse(node.annotation):
                    yield ast.unparse(node.target)
    for node in ast.walk(tree):
        if isinstance(node, ast.Global):
            yield from node.names
        elif isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
            for d in node.decorator_list:
                if re.search(r"\b(lru_cache|cache)\b", ast.unparse(d)):
                    yield node.name


def test_no_module_keeps_anything_of_a_workspace() -> None:
    """A new cache or lock in a module belongs in the container or in ``Workspace``; what really is
    for the whole process is listed above, with the reason."""
    files = [f for d in ("packages/ppos", "apps/api") for f in (ROOT / d).rglob("*.py")]
    assert len(files) > 100
    found = {f"{f.relative_to(ROOT).as_posix()}:{n}" for f in files for n in _kept_in_modules(f)}
    assert found == SHARED_ON_PURPOSE


def test_only_one_place_reads_the_workspace_of_the_app() -> None:
    readers = {
        f.name
        for f in (ROOT / "apps" / "api").rglob("*.py")
        if re.search(r"\bapp\.state\b", f.read_text(encoding="utf-8"))
    }
    assert readers == {"deps.py", "main.py"}  # main sets it, deps answers
