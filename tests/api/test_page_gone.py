"""B-166: a page that goes away before its answer is not an error in the log."""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI

from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock
from ppos_api.main import create_app


@pytest.fixture
def app(tmp_path: Path, clock: FixedClock) -> FastAPI:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>the app</html>" * 200)
    (dist / "assets" / "a.js").write_text("// code\n" * 400)
    return create_app(Settings(local_data_dir=tmp_path / "data", web_dist_dir=dist), clock)


def ask(app: FastAPI, path: str, *, gone: bool) -> list[dict[str, Any]]:
    """One request as uvicorn hands it over; ``gone``: the browser has hung up already."""
    sent: list[dict[str, Any]] = []
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},  # what uvicorn says
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [(b"host", b"127.0.0.1:8765"), (b"accept-encoding", b"gzip")],
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 8765),
    }
    asked = False

    async def receive() -> dict[str, Any]:
        nonlocal asked
        if not asked:
            asked = True
            return {"type": "http.request", "body": b"", "more_body": False}
        if not gone:
            await asyncio.Event().wait()
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        if not gone:
            sent.append(message)

    asyncio.run(app(scope, receive, send))
    return sent


@pytest.mark.parametrize("path", ["/", "/assets/a.js"])
def test_a_page_that_goes_away_is_one_short_line(
    app: FastAPI, path: str, caplog: pytest.LogCaptureFixture
) -> None:
    assert ask(app, path, gone=False)[0]["status"] == 200
    with caplog.at_level(logging.INFO):
        assert ask(app, path, gone=True) == []
    ours = [r for r in caplog.records if r.name == "ppos.api"]
    assert [r.getMessage() for r in ours] == ["a page went away before its answer"]
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]


@pytest.mark.parametrize("gone", [True, False])
def test_other_errors_still_come_out(app: FastAPI, gone: bool) -> None:
    async def broken() -> None:
        raise RuntimeError("something else")

    app.router.add_api_route("/broken", broken)
    app.router.routes.insert(0, app.router.routes.pop())  # before the page's catch-all
    with pytest.raises(RuntimeError, match="something else"):
        ask(app, "/broken", gone=gone)
