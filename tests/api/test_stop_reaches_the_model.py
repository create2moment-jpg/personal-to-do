"""Who stops reading, leaves the page or closes the tab also stops the model: the connection to it
is closed within seconds, whatever the model is doing. A real server on both sides."""

from __future__ import annotations

import contextlib
import json
import select
import socket
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest
import uvicorn
from fastapi import FastAPI

from ppos.ai.runtime import LLMConfig
from ppos.application.assistant import REWRITE_STYLES
from ppos.application.book import IMPROVE_STYLES
from ppos.domain.book import NodeKind
from ppos.domain.tasks import TaskStatus
from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock
from ppos_api.main import create_app

WAIT = 3.0  # the promise is about 2 seconds


class FakeModel:
    """Accepts a chat call and never finishes it. ``does``: what it sends meanwhile."""

    def __init__(self) -> None:
        self.does = "nothing"  # nothing (not even the headers) | ping | reasoning | silent
        self.asked = threading.Event()
        self.closed = threading.Event()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: object) -> None:
                pass

            def do_GET(self) -> None:
                body = json.dumps({"data": [{"id": "m"}]}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self) -> None:
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                fake.asked.set()
                said = {
                    "ping": b": ping\n\n",
                    "reasoning": b'data: {"choices":[{"delta":{"reasoning":"hm"}}]}\n\n',
                }.get(fake.does)
                if fake.does != "nothing":
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.flush()
                until = time.monotonic() + 20
                with contextlib.suppress(OSError):
                    while time.monotonic() < until:
                        readable = select.select([self.connection], [], [], 0.2)[0]
                        if readable and not self.connection.recv(1, socket.MSG_PEEK):
                            break
                        if said:
                            self.wfile.write(said)
                            self.wfile.flush()
                    else:
                        return  # never closed
                fake.closed.set()

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}/v1"


@pytest.fixture
def model() -> Iterator[FakeModel]:
    fake = FakeModel()
    yield fake
    fake.server.shutdown()


@pytest.fixture
def served(
    settings: Settings, clock: FixedClock, model: FakeModel
) -> Iterator[tuple[FastAPI, int]]:
    app = create_app(settings, clock)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.05)
    app.state.container.ai.apply(LLMConfig(enabled=True, base_url=model.url, timeout_seconds=60))
    yield app, server.servers[0].sockets[0].getsockname()[1]
    server.should_exit = True
    thread.join(timeout=30)


def _ask_and_leave(
    served: tuple[FastAPI, int], model: FakeModel, path: str, body: dict[str, Any] | None
) -> None:
    app, port = served
    payload = b"" if body is None else json.dumps(body).encode()
    head = (
        f"POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
        f"Authorization: Bearer {app.state.api_token}\r\n"
        f"Content-Type: application/json\r\nContent-Length: {len(payload)}\r\n\r\n"
    ).encode()
    browser = socket.create_connection(("127.0.0.1", port), timeout=10)
    browser.sendall(head + payload)
    heard = model.asked.wait(8)
    if not heard:
        browser.settimeout(2)
        raise AssertionError(browser.recv(2000))
    time.sleep(1)
    assert not model.closed.is_set()
    browser.close()
    assert model.closed.wait(WAIT), "the model is still being waited for"


def _page(app: FastAPI) -> str:
    book = app.state.container.book
    b = book.create_book("Prompts")
    return book.create_node(b.id, NodeKind.PAGE, "Refactor", body="tidy the parser").id


@pytest.mark.parametrize("does", ["ping", "reasoning", "silent", "nothing"])
def test_leaving_a_stream_closes_the_connection_to_the_model(
    served: tuple[FastAPI, int], model: FakeModel, does: str
) -> None:
    model.does = does
    pid = _page(served[0])
    before = len(served[0].state.container.book.versions(pid))
    style = next(iter(IMPROVE_STYLES))
    _ask_and_leave(served, model, f"/api/book-nodes/{pid}/improve/stream", {"style": style})
    time.sleep(0.5)
    assert len(served[0].state.container.book.versions(pid)) == before  # nothing was stored


def test_leaving_an_answer_that_does_not_stream_closes_it_too(
    served: tuple[FastAPI, int], model: FakeModel
) -> None:
    body = {"text": "some words to rewrite", "style": next(iter(REWRITE_STYLES))}
    _ask_and_leave(served, model, "/api/assistant/rewrite", body)


def test_leaving_a_question_closes_it_too(served: tuple[FastAPI, int], model: FakeModel) -> None:
    _ask_and_leave(served, model, "/api/ask/question", {"question": "what is late?"})


def test_leaving_a_call_without_a_body_closes_it_too(
    served: tuple[FastAPI, int], model: FakeModel
) -> None:
    c = served[0].state.container
    today = c.clock.now().date()
    t = c.tasks.create("Send the plan", scheduled_date=today)
    c.tasks.move(t.id, status=TaskStatus.DONE)
    monday = today.fromordinal(today.toordinal() - today.weekday())
    _ask_and_leave(served, model, f"/api/reviews/week/{monday.isoformat()}/draft", None)
