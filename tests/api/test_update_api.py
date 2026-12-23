"""The update routes (B-111): only the app's own page on this computer, and outdated pages."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos_api.main import create_app

ORIGIN = "http://127.0.0.1:8765"


class FakeUpdater:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def status(self) -> dict[str, Any]:
        self.calls.append("status")
        return {
            "running_build": "a", "running_date": "", "folder_build": "a", "stale": False,
            "folder": "/x", "changed_files": [], "new_count": 0, "changes": [], "notes": [],
        }  # fmt: skip

    def check(self) -> dict[str, Any]:
        self.calls.append("check")
        return self.status()

    def job(self) -> dict[str, Any]:
        return {"status": "idle"}

    def start(self, **where: object) -> dict[str, Any]:
        self.calls.append(f"start {where['port']}")
        return {"status": "running", "id": "1"}


def _settings(tmp_path: Path, **more: Any) -> Settings:
    return Settings(
        local_data_dir=tmp_path / "data",
        migrations_dir=DEFAULT_MIGRATIONS_DIR,
        web_dist_dir=tmp_path / "no-web",
        auth=False,
        **more,
    )


def _client(app: Any, peer: str = "127.0.0.1") -> TestClient:
    return TestClient(app, base_url=ORIGIN, client=(peer, 50000))


@pytest.fixture
def app(tmp_path: Path) -> Iterator[Any]:
    made = create_app(_settings(tmp_path))
    made.state.updater = FakeUpdater()
    made.state.served_by_cli = True
    yield made


def test_the_page_of_this_server_may_look_and_start(app: Any) -> None:
    with _client(app) as c:
        assert c.get("/api/update/status").status_code == 200
        assert app.state.updater.calls == ["status"]  # reading never looks on the network
        assert c.post("/api/update/check", json={}, headers={"Origin": ORIGIN}).status_code == 200
        started = c.post("/api/update/run", json={"confirm": True}, headers={"Origin": ORIGIN})
        assert started.status_code == 200 and "start 8765" in app.state.updater.calls


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Origin": "http://127.0.0.1:9999"},
        {"Origin": "https://example.invalid"},
        {"Origin": ORIGIN, "Sec-Fetch-Site": "same-site"},
        {"Origin": ORIGIN, "Content-Type": "text/plain"},
    ],
)
def test_other_pages_cannot_start_anything(app: Any, headers: dict[str, str]) -> None:
    with _client(app) as c:
        for path, body in (("/api/update/run", '{"confirm": true}'), ("/api/update/check", "{}")):
            sent = {"Content-Type": "application/json", **headers}
            assert c.post(path, content=body, headers=sent).status_code in (403, 422)
    assert app.state.updater.calls == []


def test_only_this_computer(app: Any, tmp_path: Path) -> None:
    with _client(app, peer="192.0.2.7") as c:
        assert c.get("/api/update/status").status_code == 403
        assert (
            c.post(
                "/api/update/run", json={"confirm": True}, headers={"Origin": ORIGIN}
            ).status_code
            == 403
        )
    app.state.workspace.settings.host = "0.0.0.0"  # as a network start sets it
    with _client(app) as c:
        assert c.get("/api/update/status").status_code == 403
    assert app.state.updater.calls == []


def test_a_server_not_started_with_ppos_is_not_restarted(app: Any) -> None:
    app.state.served_by_cli = False
    with _client(app) as c:
        r = c.post("/api/update/run", json={"confirm": True}, headers={"Origin": ORIGIN})
        assert r.status_code == 409 and "ppos" in r.json()["detail"]


def test_a_page_from_before_an_update_cannot_save(app: Any) -> None:
    with _client(app) as c:
        build = c.get("/api/health").json()["build"]
        assert build
        ok = c.post("/api/tasks", json={"title": "now"}, headers={"X-PPOS-Build": build})
        assert ok.status_code == 201
        old = c.post("/api/tasks", json={"title": "old"}, headers={"X-PPOS-Build": "0000000000"})
        assert old.status_code == 503 and old.headers["x-ppos-updated"] == build
        assert old.json()["error"] == "Updated"
        # reading still works, so the page can show that it has to be reloaded
        assert c.get("/api/tasks", headers={"X-PPOS-Build": "0000000000"}).status_code == 200
        assert [t["title"] for t in c.get("/api/tasks").json()] == ["now"]
