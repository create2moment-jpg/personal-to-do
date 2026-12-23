"""A reader that leaves stops the work behind a streamed answer. Spoken to as a server speaks to the
app (ASGI), because a test client cannot leave half way."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Iterator

from fastapi.testclient import TestClient

from ppos.domain.book import NodeKind

PIECES = 200


def _read_and_leave(client: TestClient, path: str, body: dict[str, object], after: int) -> int:
    """Read ``after`` lines, then leave. Returns how many lines the app wrote in all."""
    app = client.app
    payload = json.dumps(body).encode()
    headers = {
        "host": "127.0.0.1",
        "authorization": f"Bearer {app.state.api_token}",  # type: ignore[attr-defined]
        "content-type": "application/json",
        "content-length": str(len(payload)),
    }
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": [(k.encode(), v.encode()) for k, v in headers.items()],
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 80),
    }

    async def run() -> int:
        gone = asyncio.Event()
        asked = False
        lines: list[bytes] = []

        async def receive() -> dict[str, object]:
            nonlocal asked
            if not asked:
                asked = True
                return {"type": "http.request", "body": payload, "more_body": False}
            await gone.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict[str, object]) -> None:
            if message["type"] == "http.response.start":
                assert message["status"] == 200
            elif message.get("body"):
                lines.append(message["body"])  # type: ignore[arg-type]
                if len(lines) >= after:
                    gone.set()  # like a server, what is sent from now on is dropped silently

        await asyncio.wait_for(app(scope, receive, send), 30)  # type: ignore[arg-type]
        return len(lines)

    return asyncio.run(run())


def test_the_improver_stops_when_the_reader_left(client: TestClient) -> None:
    c = client.app.state.container  # type: ignore[attr-defined]
    made: list[int] = []
    closed: list[bool] = []

    def pieces() -> Iterator[str]:
        try:
            for i in range(PIECES):
                time.sleep(0.01)
                made.append(i)
                yield "word "
        finally:
            closed.append(True)

    c.book._improver_stream = lambda original, style: (pieces(), "stand-in", "t@v1")
    book = c.book.create_book("Prompts")
    page = c.book.create_node(book.id, NodeKind.PAGE, "Refactor", body="refactor the parser").id

    _read_and_leave(client, f"/api/book-nodes/{page}/improve/stream", {}, after=3)

    assert closed == [True]  # the model server is let go
    assert len(made) < 20  # and was not read to the end
    assert [v.body for v in c.book.versions(page)] == ["refactor the parser"]  # nothing of the model's
