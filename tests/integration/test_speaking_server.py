"""Speaking with a real server (B-141): given up, refused, ended. The program is a stand-in."""

from __future__ import annotations

import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from ppos.infrastructure import speech

from .speech_kit import alive, model_files, stand_in

pytestmark = pytest.mark.skipif(os.name != "posix", reason="the stand-in is a script")

BEARER = "-".join(["not", "for", "tools"])  # what the program must never see
WAV = speech.silence(0.5)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class Server:
    def __init__(self, tmp: Path, stand_in_engine: bool = False) -> None:
        self.pids = tmp / "pids"
        self.env = tmp / "env"
        program = tmp / "whisper-cli"
        # hangs, ignores a polite end, and has a child of its own
        program.write_text(
            f"#!/bin/sh\nenv > {self.env}\ntrap '' TERM INT\nsleep 120 &\n"
            f"echo $$ $! >> {self.pids}\nwait\n"
        )
        program.chmod(0o755)
        (tmp / "ggml-small.bin").write_bytes(b"model")
        self.port = free_port()
        env = {
            **os.environ,
            "PYTHONPATH": os.pathsep.join(sys.path),
            "PPOS_LOCAL_DATA_DIR": str(tmp / "data"),
            "PPOS_API_TOKEN": BEARER,
            "PPOS_AUTO_MIGRATE": "true",
            "HOME": str(tmp),  # never the model of whoever runs the tests
            "PPOS_SPEECH_PROGRAM": str(program),
            "PPOS_SPEECH_MODEL": str(tmp / "ggml-small.bin"),
        }
        code = "import uvicorn.main; uvicorn.main.main()"
        if stand_in_engine:  # start.py beside the data replaces the worker by a stand-in
            code = f"exec(open({str(tmp / 'start.py')!r}).read()); {code}"
        self.proc = subprocess.Popen(
            [sys.executable, "-c", code, "--factory", "ppos_api.main:create_app",
             "--host", "127.0.0.1", "--port", str(self.port), "--log-level", "warning"],
            env=env,
        )  # fmt: skip
        end = time.monotonic() + 30
        while True:
            try:
                self.call("GET", "/api/speech")
                break
            except (urllib.error.URLError, ConnectionError):
                assert time.monotonic() < end and self.proc.poll() is None, "no server"
                time.sleep(0.1)
        self.call("PATCH", "/api/settings", {"speaking": True})

    def headers(self) -> dict[str, str]:
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/healthz", timeout=10) as r:
            return dict(r.headers)

    def call(self, method: str, path: str, body: Any = None) -> Any:
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}",
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={"Authorization": f"Bearer {BEARER}", "Content-Type": "application/json"},
        )
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.loads(response.read())

    def record(self, query: str = "") -> socket.socket:
        """Send a recording and do not wait: the socket is the browser still listening."""
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=10)
        head = (
            f"POST /api/speech/text{query} HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\n"
            f"Authorization: Bearer {BEARER}\r\nContent-Type: audio/wav\r\n"
            f"Content-Length: {len(WAV)}\r\n\r\n"
        )
        sock.sendall(head.encode() + WAV)
        return sock

    def programs(self) -> list[int]:
        return [int(p) for p in self.pids.read_text().split()] if self.pids.exists() else []

    def wait(self, what: Any, seconds: float = 10) -> None:
        end = time.monotonic() + seconds
        while not what():
            assert time.monotonic() < end, "it did not happen"
            time.sleep(0.05)


@pytest.fixture
def server(tmp_path: Path) -> Iterator[Server]:
    s = Server(tmp_path)
    try:
        yield s
    finally:
        s.proc.kill()
        s.proc.wait(10)
        for pid in s.programs():
            if alive(pid):
                os.kill(pid, signal.SIGKILL)


def test_given_up_recordings_stop_the_program_and_hold_nothing(server: Server) -> None:
    policy = {k.lower(): v for k, v in server.headers().items()}["permissions-policy"]
    assert policy == "microphone=(self), camera=(), geolocation=()"
    first = server.record()
    server.wait(server.programs)
    second = server.record()  # while the first one runs: refused at once, not queued
    begun = time.monotonic()
    answer = second.recv(4096).decode()
    assert " 409 " in answer and time.monotonic() - begun < 2
    second.close()
    first.close()  # Cancel, Esc, another page, the tab closed
    server.wait(lambda: not any(map(alive, server.programs())), 3)

    for _ in range(60):
        server.record().close()
    begun = time.monotonic()
    server.call("GET", "/api/notes")
    assert time.monotonic() - begun < 2
    server.wait(lambda: not any(map(alive, server.programs())), 5)
    assert server.call("GET", "/api/speech")["available"]


def test_the_server_ends_at_once_and_leaves_no_program(server: Server) -> None:
    sock = server.record()
    server.wait(server.programs)
    seen = server.env.read_text()
    assert BEARER not in seen and "PPOS_" not in seen and "PATH=" in seen
    begun = time.monotonic()
    server.proc.send_signal(signal.SIGTERM)
    server.proc.wait(10)
    assert time.monotonic() - begun < 2.5
    server.wait(lambda: not any(map(alive, server.programs())), 2)
    sock.close()


def test_a_stream_given_up_after_a_piece_ends_the_engine(tmp_path: Path) -> None:
    """With the real server and its middleware: the page leaves while pieces are coming."""
    model_files(tmp_path)
    command = stand_in(tmp_path)
    (tmp_path / "mode").write_text("half-hang")
    start = tmp_path / "start.py"
    start.write_text(
        "from ppos.infrastructure.speech import parakeet\n"
        "init = parakeet.ParakeetEngine.__init__\n"
        f"parakeet.ParakeetEngine.__init__ = lambda self: init(self, {command!r})\n"
        "from ppos.infrastructure.speech import engine_package\n"
        "engine_package.present = lambda: True\n"
    )
    server = Server(tmp_path, stand_in_engine=True)
    try:
        server.call("PATCH", "/api/settings", {"speaking_engine": "parakeet"})
        pids = tmp_path / "mode.pids"
        sock = server.record("?stream=true")
        heard = b""
        while b'"part"' not in heard:
            heard += sock.recv(4096)
        assert b" 200 " in heard
        sock.close()
        server.wait(lambda: not any(alive(int(p)) for p in pids.read_text().split()), 3)
        assert server.call("GET", "/api/speech")["engine"] == "parakeet"
        (tmp_path / "mode").write_text("")
        sock = server.record("?stream=true")
        heard = b""
        while b'"text"' not in heard:
            heard += sock.recv(4096)
        sock.close()
        child = int(pids.read_text().split()[-1])
        assert alive(child)  # kept loaded for the next one
        server.proc.send_signal(signal.SIGTERM)
        server.proc.wait(10)
        server.wait(lambda: not alive(child), 3)
    finally:
        server.proc.kill()
        server.proc.wait(10)
