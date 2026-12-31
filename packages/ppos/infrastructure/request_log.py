"""Where `ppos serve` writes the pages and data it was asked for, so the terminal stays readable.

The terminal shows only requests that failed. Every request goes to a file in the data folder's
cache, which no backup holds; `ppos logs` shows it. The file never holds more than an address, a
path and a status: the filters set in the CLI remove codes, vault entries and what was searched for.
"""

from __future__ import annotations

import contextlib
import logging
import os
import threading
import time
from collections.abc import Iterator
from pathlib import Path

MAX_BYTES = 2_000_000  # then it becomes requests.log.1, in place of the one before


def request_log(data_dir: Path) -> Path:
    return data_dir / "cache" / "log" / "requests.log"


def older(path: Path) -> Path:
    return path.with_name(path.name + ".1")


class FailedOnly(logging.Filter):
    """Lets an access log line through when the request failed (status 400 and up)."""

    def filter(self, record: logging.LogRecord) -> bool:
        status = record.args[-1] if isinstance(record.args, tuple) and record.args else None
        return not isinstance(status, int) or status >= 400


class RequestFile(logging.Handler):
    """Opens the file for each line and never makes its folder again, so that a restore can move
    the data folder at any moment. What cannot be written is left out: a log stops nothing."""

    def __init__(self, path: str, max_bytes: int = MAX_BYTES) -> None:
        super().__init__()
        self.path = Path(path)
        self.max_bytes = max_bytes
        with contextlib.suppress(OSError):
            self.path.parent.mkdir(parents=True, exist_ok=True)

    def emit(self, record: logging.LogRecord) -> None:
        try:
            line = (self.format(record) + "\n").encode("utf-8", "replace")
            fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            try:
                os.write(fd, line)
                full = os.fstat(fd).st_size > self.max_bytes
            finally:
                os.close(fd)
            if full:
                self.path.replace(older(self.path))
        except OSError:
            pass
        except Exception:
            self.handleError(record)


def last_lines(path: Path, count: int) -> list[str]:
    """The newest lines, from the file before too when this one is short."""
    lines: list[str] = []
    for part in (older(path), path):
        with contextlib.suppress(OSError):
            lines += part.read_text(encoding="utf-8", errors="replace").splitlines()
    return lines[-count:] if count > 0 else []


def follow(path: Path, stop: threading.Event, wait: float = 0.5) -> Iterator[str]:
    """Lines as they are written, from now on; goes on after the file was replaced."""
    try:
        start = path.stat()
        inode, at = start.st_ino, start.st_size
    except OSError:
        inode, at = 0, 0
    while not stop.is_set():
        try:
            now = path.stat()
            if now.st_ino != inode or now.st_size < at:
                inode, at = now.st_ino, 0
            if now.st_size > at:
                with path.open("rb") as f:
                    f.seek(at)
                    new = f.read()
                whole = new[: new.rfind(b"\n") + 1]
                at += len(whole)
                yield from whole.decode("utf-8", "replace").splitlines()
        except OSError:
            pass
        time.sleep(wait)
