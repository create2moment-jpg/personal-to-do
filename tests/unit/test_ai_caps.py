"""What is read from a model server has an end: a too long answer is said, never waited out."""

from __future__ import annotations

import contextlib
import json
import threading
import time
from collections.abc import Callable, Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from ppos.ai.provider import (
    AIOutputError,
    AIUnavailableError,
    OllamaProvider,
    OpenAICompatibleProvider,
)

Send = Callable[[BaseHTTPRequestHandler], None]


@pytest.fixture
def serve() -> Iterator[Callable[[Send], str]]:
    servers: list[ThreadingHTTPServer] = []

    def start(send: Send) -> str:
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: object) -> None:
                pass

            def do_POST(self) -> None:
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                self.do_GET()

            def do_GET(self) -> None:
                self.send_response(200)
                self.end_headers()
                with contextlib.suppress(OSError):  # the reader had enough
                    send(self)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return f"http://127.0.0.1:{server.server_port}/v1"

    yield start
    for server in servers:
        server.shutdown()


def _json(value: object) -> Send:
    return lambda h: h.wfile.write(json.dumps(value).encode())


def _chat(text: str) -> Send:
    return _json({"choices": [{"message": {"content": text}}]})


def _ask(url: str, timeout: float = 5) -> str:
    provider = OpenAICompatibleProvider(url, "m", timeout)
    return provider.generate("s", "p", temperature=0, max_tokens=10).text


def test_an_answer_of_the_usual_size_is_read(serve: Callable[[Send], str]) -> None:
    assert _ask(serve(_chat("x" * 30_000))) == "x" * 30_000


@pytest.mark.parametrize("size", [40_000, 3_000_000])
def test_a_too_long_answer_is_said(serve: Callable[[Send], str], size: int) -> None:
    with pytest.raises((AIOutputError, AIUnavailableError), match="longer"):
        _ask(serve(_chat("x" * size)))


def test_an_ollama_answer_has_the_same_end(serve: Callable[[Send], str]) -> None:
    url = serve(_json({"message": {"content": "x" * 40_000}})).removesuffix("/v1")
    with pytest.raises(AIOutputError, match="longer"):
        OllamaProvider(url, "m", 5).generate("s", "p", temperature=0, max_tokens=10)


def test_embeddings_may_be_larger_than_an_answer(serve: Callable[[Send], str]) -> None:
    vectors = [{"index": i, "embedding": [0.123456789] * 4096} for i in range(32)]
    provider = OpenAICompatibleProvider(serve(_json({"data": vectors})), "m", 5)
    assert len(provider.embed(["a"] * 32, "m")) == 32


def test_a_model_list_without_end_is_stopped(serve: Callable[[Send], str]) -> None:
    provider = OpenAICompatibleProvider(serve(_json({"data": [{"id": "m" * 1000}] * 5000})), "", 5)
    with pytest.raises(AIUnavailableError, match="longer"):
        provider.list_models()


def test_an_answer_that_only_trickles_does_not_hang(serve: Callable[[Send], str]) -> None:
    def trickle(h: BaseHTTPRequestHandler) -> None:
        for _ in range(100):
            h.wfile.write(b" ")
            h.wfile.flush()
            time.sleep(0.1)

    start = time.monotonic()
    with pytest.raises(AIUnavailableError):
        _ask(serve(trickle), timeout=1)
    assert time.monotonic() - start < 3


def _pieces(piece: str, count: int, end: bytes = b"\n\n") -> Send:
    line = b"data: " + json.dumps({"choices": [{"delta": {"content": piece}}]}).encode() + end

    def send(h: BaseHTTPRequestHandler) -> None:
        for _ in range(count):
            h.wfile.write(line)

    return send


@pytest.mark.parametrize(
    "send",
    [
        _pieces("x" * 100, 100_000),
        lambda h: [h.wfile.write(b"data: " + b"x" * 100_000) for _ in range(200)],
        lambda h: [h.wfile.write(b": still here\n\n" * 1000) for _ in range(2000)],
    ],
)
def test_a_stream_without_end_is_stopped(serve: Callable[[Send], str], send: Send) -> None:
    provider = OpenAICompatibleProvider(serve(send), "m", 5)
    got: list[str] = []
    start = time.monotonic()
    with pytest.raises(AIOutputError, match="longer"):
        got.extend(provider.stream("s", "p", temperature=0, max_tokens=10))
    assert sum(map(len, got)) <= 33_000 and time.monotonic() - start < 5


def _sse(text: str) -> bytes:
    return f"data: {json.dumps({'choices': [{'delta': {'content': text}}]})}\n\n".encode()


def test_at_the_time_limit_it_says_it_took_too_long(serve: Callable[[Send], str]) -> None:
    url = serve(lambda h: time.sleep(1.5))
    provider = OpenAICompatibleProvider(url, "m", 0.3, False, "")
    with pytest.raises(AIUnavailableError, match="took too long"):
        provider.generate("s", "p", temperature=0, max_tokens=10)


def test_a_stream_is_limited_by_its_silence_not_its_length(serve: Callable[[Send], str]) -> None:
    def steady(h: BaseHTTPRequestHandler) -> None:
        for _ in range(8):  # longer in all than the time limit, never silent that long
            h.wfile.write(_sse("a"))
            h.wfile.flush()
            time.sleep(0.15)
        h.wfile.write(b"data: [DONE]\n\n")

    provider = OpenAICompatibleProvider(serve(steady), "m", 0.6, False, "")
    assert "".join(provider.stream("s", "p", temperature=0, max_tokens=10)) == "a" * 8

    def thinking(h: BaseHTTPRequestHandler) -> None:
        for piece in [b": ping", b'data: {"choices":[{"delta":{"reasoning":"hm"}}]}'] * 4:
            h.wfile.write(piece + b"\n\n")
            h.wfile.flush()
            time.sleep(0.15)
        h.wfile.write(_sse("done") + b"data: [DONE]\n\n")

    provider = OpenAICompatibleProvider(serve(thinking), "m", 0.6, False, "")
    assert "".join(provider.stream("s", "p", temperature=0, max_tokens=10)) == "done"

    def silent(h: BaseHTTPRequestHandler) -> None:
        h.wfile.write(_sse("a"))
        h.wfile.flush()
        time.sleep(2)

    provider = OpenAICompatibleProvider(serve(silent), "m", 0.6, False, "")
    with pytest.raises(AIUnavailableError, match="took too long"):
        list(provider.stream("s", "p", temperature=0, max_tokens=10))
