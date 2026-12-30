"""One lock per data folder: an OS lock (``flock``) on ``config/server.lock``.

The server holds it for as long as it runs; ``migrate``, ``restore`` and ``demo`` while they work.
It goes by itself when the process ends, also by a crash. The file says who holds it.

Where locks do not work (some network and synced folders, Windows) nothing is held and nothing is
refused: ``config/server.json`` then has to do, as it does for a server of an earlier version.
"""

from __future__ import annotations

import json
import os
import time
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import Any

from ppos.shared.errors import PposError

LOCK_FILE = "config/server.lock"
_TRIES = 20  # a look (``holder``) takes the lock for an instant
# the locks this process holds, by the file itself: a restore moves it into the new data folder
_OURS: dict[tuple[int, int], int] = {}


class DataBusyError(PposError):
    """Another process holds the data folder."""


def _key(path: Path) -> tuple[int, int] | None:
    try:
        found = path.stat()
    except OSError:
        return None
    return found.st_dev, found.st_ino


def _take(path: Path) -> tuple[tuple[int, int], int] | None:
    """The lock, now ours. None: locks do not work here (or this process holds it already)."""
    if os.name != "posix" or _key(path) in _OURS:
        return None
    import fcntl

    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    except OSError:
        return None
    for left in range(_TRIES, -1, -1):
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            if not left:
                os.close(fd)
                raise DataBusyError(f"another process is at work in {path.parent.parent}") from None
            time.sleep(0.05)
        except OSError:
            os.close(fd)
            return None
    found = os.fstat(fd)
    _OURS[(found.st_dev, found.st_ino)] = fd
    return (found.st_dev, found.st_ino), fd


def _write(fd: int, info: dict[str, Any]) -> None:
    with suppress(OSError):
        data = json.dumps(info).encode()
        os.pwrite(fd, data, 0)
        os.ftruncate(fd, len(data))


@contextmanager
def holding(root: Path, what: str) -> Iterator[None]:
    """Hold the data folder ``root`` while ``what`` goes on. ``DataBusyError``: another process
    holds it."""
    taken = _take(root / LOCK_FILE)
    if taken is None:
        yield
        return
    key, fd = taken
    _write(fd, {"what": what, "pid": os.getpid()})
    try:
        yield
    finally:
        _OURS.pop(key, None)
        os.close(fd)


def record(root: Path, info: dict[str, Any]) -> None:
    """Say more about the holder (the server's port, version and checkout)."""
    if (fd := _OURS.get(_key(root / LOCK_FILE) or (0, 0))) is not None:
        _write(fd, info)


def holder(root: Path) -> dict[str, Any] | None:
    """Who holds ``root``, when it is ANOTHER process: what it wrote ({} if unreadable)."""
    path = root / LOCK_FILE
    if os.name != "posix" or (key := _key(path)) is None or key in _OURS:
        return None
    import fcntl

    try:
        fd = os.open(path, os.O_RDONLY)
    except OSError:
        return None
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
            return None
        except BlockingIOError:
            pass
        except OSError:
            return None
        try:
            info = json.loads(os.pread(fd, 4096, 0))
        except (OSError, ValueError):
            return {}
        return info if isinstance(info, dict) else {}
    finally:
        os.close(fd)


def carry(root: Path, into: Path) -> None:
    """Give the folder that becomes the data folder the SAME lock file (a second name for it), so
    that who holds it still does after the swap."""
    there = into / LOCK_FILE
    with suppress(OSError):
        there.unlink(missing_ok=True)
        if (root / LOCK_FILE).is_file():
            there.parent.mkdir(parents=True, exist_ok=True)
            there.hardlink_to(root / LOCK_FILE)  # a disk without them: server.json has to do


def drop_second_name(root: Path, aside: Path) -> None:
    """The folder moved aside is not held: take its name for the live lock away."""
    with suppress(OSError):
        if (aside / LOCK_FILE).samefile(root / LOCK_FILE):
            (aside / LOCK_FILE).unlink()
