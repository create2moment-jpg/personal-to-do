"""Real processes for the tests of how `ppos` picks its port."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import ppos

SOURCE = Path(ppos.__file__).resolve().parents[2]
PPOS = [sys.executable, "-m", "ppos.cli"]

# another program: it even answers /healthz the way the app does
FOREIGN = """
import http.server, sys
class A(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.end_headers(); self.wfile.write(b'{"status":"ok"}')
    def log_message(self, *a): pass
http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), A).serve_forever()
"""


def _bindable(port: int) -> bool:
    with socket.socket() as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


# Each test process has a block of ports to itself, so that runs side by side never meet
BLOCKS = (9980, 9985, 9990, 9995)
BLOCK = 5
# not the temp folder of TMPDIR: runs that do not share it must still see each other
LOCKS = Path("/tmp" if os.name == "posix" else tempfile.gettempdir())
_mine: list[tuple[int, int]] = []  # (first port, the open lock file): held until the process ends


def _reserve() -> int:
    """The first port of this process's block; waits while every block is taken."""
    if _mine:
        return _mine[0][0]
    if os.name != "posix":
        return BLOCKS[0]
    import fcntl

    end = time.monotonic() + 600
    while time.monotonic() < end:
        for first in BLOCKS:
            fd = os.open(LOCKS / f"ppos-test-ports-{first}.lock", os.O_RDWR | os.O_CREAT, 0o666)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                os.close(fd)
                continue
            _mine.append((first, fd))
            return first
        time.sleep(1)
    raise AssertionError("every block of test ports stayed taken")


def free_ports(count: int = 1) -> int:
    """The first of ``count`` free ports in a row, in the block this process holds."""
    block = _reserve()
    for first in range(block, block + BLOCK - count + 1):
        if all(_bindable(p) for p in range(first, first + count)):
            return first
    raise AssertionError("no free ports for the test")


def answers(port: int) -> bool:
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
            f"http://127.0.0.1:{port}/healthz", timeout=1
        ) as res:
            return bool(res.status == 200)
    except OSError:
        return False


def _wait(until: object, process: subprocess.Popen[bytes] | None = None) -> bool:
    end = time.monotonic() + 30
    while time.monotonic() < end:
        if until():  # type: ignore[operator]
            return True
        if process and process.poll() is not None:
            return False
        time.sleep(0.05)
    return False


@contextmanager
def foreign(port: int) -> Iterator[subprocess.Popen[bytes]]:
    other = subprocess.Popen([sys.executable, "-c", FOREIGN, str(port)])
    try:
        assert _wait(lambda: answers(port), other)
        yield other
    finally:
        other.kill()
        other.wait()


class App:
    """A real `ppos serve`."""

    def __init__(self, data: Path, port: int) -> None:
        self.data = data
        self.port = port
        self.address = f"http://127.0.0.1:{port}/"
        self.log = data.parent / f"{data.name}-{port}.log"
        self.process: subprocess.Popen[bytes] | None = None

    def start(self, port: int | None = None, on: int | None = None) -> None:
        """Ask for ``port``; it is expected to listen ``on``."""
        asked = port or self.port
        self.port = on or asked
        self.address = f"http://127.0.0.1:{self.port}/"
        with self.log.open("ab") as out:
            self.process = subprocess.Popen(
                [*PPOS, "--data-dir", str(self.data), "serve", "--port", str(asked), "--no-open"],
                stdout=out,
                stderr=out,
                env={**os.environ, "PPOS_LOCAL_DATA_DIR": str(self.data)},
            )
        info = self.data / "config" / "server.json"
        assert _wait(
            lambda: answers(self.port) and f'"pid": {self.process.pid},' in _read(info),
            self.process,
        ), self.said()

    def said(self) -> str:
        return _read(self.log)

    def ended(self) -> bool:
        assert self.process is not None
        return _wait(lambda: self.process.poll() is not None)  # type: ignore[union-attr]

    def end(self) -> None:
        if self.process and self.process.poll() is None:
            self.process.kill()
            self.process.wait()


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
