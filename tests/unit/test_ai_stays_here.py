"""What is meant for the local model reaches the local model only: no proxy, no other address."""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from ppos.ai.provider import AIUnavailableError, OllamaProvider, OpenAICompatibleProvider


class _Server:
    def __init__(self, status: int = 200, location: str = "") -> None:
        self.seen: list[tuple[str, str, str]] = []  # path, authorization, body
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def _answer(self) -> None:
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
                outer.seen.append((self.path, self.headers.get("Authorization") or "", body))
                self.send_response(status)
                if location:
                    self.send_header("Location", location)
                self.end_headers()
                if self.headers.get("Accept") == "text/event-stream" or '"stream": true' in body:
                    self.wfile.write(b'data: {"choices": [{"delta": {"content": "ok"}}]}\n\n')
                else:
                    text = {
                        "message": {"content": "ok"},
                        "choices": [{"message": {"content": "ok"}}],
                    }
                    self.wfile.write(json.dumps(text).encode())

            do_GET = do_POST = _answer  # noqa: N815

            def log_message(self, *_: object) -> None: ...

        self.http = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.http.server_port}"
        threading.Thread(target=self.http.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.http.shutdown()
        self.http.server_close()


@pytest.fixture
def servers() -> Iterator[list[_Server]]:
    made: list[_Server] = []
    yield made
    for s in made:
        s.close()


@pytest.mark.parametrize("kind", ["ollama", "openai", "stream"])
def test_a_proxy_never_sees_what_goes_to_the_local_model(
    kind: str, servers: list[_Server], monkeypatch: pytest.MonkeyPatch
) -> None:
    model, proxy = _Server(), _Server()
    servers += [model, proxy]
    for name in ("http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.setenv(name, proxy.url)
        monkeypatch.setenv(name.upper(), proxy.url)
    monkeypatch.delenv("no_proxy", raising=False)
    monkeypatch.delenv("NO_PROXY", raising=False)
    if kind == "ollama":
        text = OllamaProvider(model.url, "m", 5).generate(
            "s", "private", temperature=0, max_tokens=5
        )
        assert text.text == "ok"
    else:
        ai = OpenAICompatibleProvider(model.url, "m", 5)
        if kind == "stream":
            assert "".join(ai.stream("s", "private", temperature=0, max_tokens=5)) == "ok"
        else:
            assert ai.generate("s", "private", temperature=0, max_tokens=5).text == "ok"
    assert proxy.seen == []
    assert len(model.seen) == 1 and "private" in model.seen[0][2]


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
def test_another_address_is_not_followed(status: int, servers: list[_Server]) -> None:
    other = _Server()
    model = _Server(status, other.url + "/v1/chat/completions")
    servers += [model, other]
    ai = OpenAICompatibleProvider(model.url, "m", 5, api_key="key")
    with pytest.raises(AIUnavailableError, match="another address"):
        ai.generate("s", "private", temperature=0, max_tokens=5)
    with pytest.raises(AIUnavailableError, match="another address"):
        list(ai.stream("s", "private", temperature=0, max_tokens=5))
    assert other.seen == []


@pytest.mark.parametrize(
    "url",
    [
        "http://evil.example\\@127.0.0.1/v1",
        "http://127.0.0.1@evil.example/v1",
        "http://a:b@127.0.0.1/v1",
        "http://127.0.0.1.evil.example/v1",
    ],
)
def test_an_address_that_only_looks_local_is_refused(url: str) -> None:
    with pytest.raises(AIUnavailableError, match="non-local"):
        OpenAICompatibleProvider(url, "m", 5)
