"""How often the data of this folder was replaced by a restore.

The number stands at the root of the data folder and changes together with the data: whoever read
the same number before and after opening the database has opened the data the number belongs to.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from contextvars import ContextVar
from pathlib import Path

from ppos.shared.errors import PposError

RESTORE_EPOCH_FILE = "restore-epoch"


class DataRestoredError(PposError):
    """The data was replaced by a restore since this request was let in: nothing was written."""


def read_restore_epoch(root: Path) -> int:
    try:
        return int((root / RESTORE_EPOCH_FILE).read_text(encoding="utf-8").strip() or 0)
    except (OSError, ValueError):
        return 0


def set_restore_epoch(root: Path, n: int) -> None:
    """In one step: a reader sees the old number or the new one, never an empty file."""
    tmp = root / f"{RESTORE_EPOCH_FILE}.{os.getpid()}.tmp"
    try:
        root.mkdir(parents=True, exist_ok=True)
        tmp.write_text(str(n), encoding="utf-8")
        tmp.replace(root / RESTORE_EPOCH_FILE)
    except OSError:  # the app counts in memory then (``Maintenance``)
        with suppress(OSError):
            tmp.unlink(missing_ok=True)


def raise_restore_epoch(root: Path, n: int) -> None:
    """Count one more restore (``n``: how many there were with it). Open browsers compare this
    number to tell "the server went back to an older backup" from "deleted for good", so every
    route that restores raises it."""
    if read_restore_epoch(root) < n:
        set_restore_epoch(root, n)


_let_in: ContextVar[int | None] = ContextVar("ppos_restores_when_let_in", default=None)


@contextmanager
def only_into(epoch: int) -> Iterator[None]:
    """What is written in here goes into the data with this number, or is refused."""
    token = _let_in.set(epoch)
    try:
        yield
    finally:
        _let_in.reset(token)


def let_in_at() -> int | None:
    return _let_in.get()
