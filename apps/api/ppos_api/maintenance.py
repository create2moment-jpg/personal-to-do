"""Maintenance mode for an in-app restore.

A restore swaps the whole data folder, so while it runs nothing else may write: write
requests get 503 "Restoring — try again in a moment", reads wait for the swap to finish,
and the restore itself waits for writes already in flight, so the safety backup it takes
first contains every acknowledged write. Each successful restore bumps ``epoch`` (kept in
the data folder, so it survives a restart); other open tabs compare it to the one they
loaded with and ask for a reload.

``ppos restore`` in a terminal does not wait for this app. A write that it overtakes is refused by
the unit of work, which compares the number once the database is open (``restore_count``).
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

from ppos.infrastructure.restore_count import raise_restore_epoch, read_restore_epoch
from ppos.shared.errors import ConflictError

RESTORING_MESSAGE = "Restoring — try again in a moment"


DATA_HEADER = "X-PPOS-Data"  # which data: the number of restores so far, and the folder
RESTORED_HEADER = "X-PPOS-Restored"  # on a refused write: the page is from before a restore
RESTORED_MESSAGE = "Data was restored — reload this page before saving anything"
# What a page from before a restore may still do: nothing it shows goes into the data. The vault
# is not replaced by a restore; locking must always work, and speech only makes words of sound.
_NOT_FROM_THE_PAGE = (
    "/api/backup",
    "/api/secrets-vault",
    "/api/pair",
    "/api/lock/lock",
    "/api/lock/unlock",
    "/api/lock/use",
    "/api/speech",
    "/api/export-all",
    "/api/board-export",
)


class Maintenance:
    def __init__(self, data_dir: Path, folder: str = "") -> None:
        """``folder``: the random id of the data folder. Two folders can have the same number."""
        self._dir = data_dir
        self._folder = folder
        self._cond = threading.Condition()
        self._writers = 0
        self._readers = 0
        self._restoring = False
        self._wrote = 0.0
        self._unwritten = 0  # restores that could not be counted on the disk
        self._epoch = read_restore_epoch(self._dir)

    @property
    def restoring(self) -> bool:
        return self._restoring

    @property
    def epoch(self) -> int:
        """Read from the file each time: a command-line restore changes it under a running app,
        and takes it back when it is undone."""
        if self._dir.is_dir():  # else between the two renames of a swap: as it was
            self._epoch = read_restore_epoch(self._dir) + self._unwritten
        return self._epoch

    @property
    def on_disk(self) -> int:
        """The number as the unit of work reads it."""
        return self.epoch - self._unwritten

    @property
    def state(self) -> str:
        """Names the data for ``X-PPOS-Data``."""
        return f"{self.epoch}-{self._folder}" if self._folder else str(self.epoch)

    def being_replaced(self, state: str) -> bool:
        """Has a command-line restore swapped the data since ``state``, or is it at it now?"""
        return state != self.state or not (self._dir / "db").is_dir()

    # -- requests ---------------------------------------------------------------------
    def begin_write(self) -> bool:
        """Count a write request in; False while a restore is running (answer 503)."""
        with self._cond:
            if self._restoring:
                return False
            self._writers += 1
            return True

    @staticmethod
    def concerns(path: str) -> bool:
        """Does a write there put something of the page into the data?"""
        return not any(path == p or path.startswith(p + "/") for p in _NOT_FROM_THE_PAGE)

    def quiet_for(self) -> float:
        """Seconds since something was last written; 0 while it is."""
        return 0.0 if self._writers else time.monotonic() - self._wrote

    def end_write(self, request: bool = True) -> None:
        with self._cond:
            if request:
                self._wrote = time.monotonic()
            self._writers -= 1
            self._cond.notify_all()

    def write_later(self, write: Callable[[], None]) -> None:
        """For a background thread: a write that belongs to no request waits for the restore."""
        while not self.begin_write():
            with self._cond:
                self._cond.wait_for(lambda: not self._restoring, 30)
        try:
            write()
        finally:
            self.end_write(request=False)

    def begin_read(self, timeout: float = 30.0) -> None:
        """Reads wait for a running restore instead of touching a half-swapped folder; the
        restore in turn waits for reads in flight, so no connection is open during the swap."""
        with self._cond:
            self._cond.wait_for(lambda: not self._restoring, timeout)
            self._readers += 1

    def end_read(self) -> None:
        with self._cond:
            self._readers -= 1
            self._cond.notify_all()

    @contextmanager
    def reading(self) -> Iterator[None]:
        """For work outside a request: a restore waits for it, and it waits for a restore."""
        self.begin_read()
        try:
            if self._restoring:
                raise ConflictError("a restore is running; trying again later")
            yield
        finally:
            self.end_read()

    # -- the restore ------------------------------------------------------------------
    @contextmanager
    def exclusive(self, drain_timeout: float = 30.0) -> Iterator[None]:
        """Stop new writes, wait for those in flight, and hold until the swap is done."""
        with self._cond:
            if self._restoring:
                raise ConflictError("another restore is already running")
            self._restoring = True  # from now on begin_write() refuses
            drained = self._cond.wait_for(
                lambda: self._writers == 0 and self._readers == 0, drain_timeout
            )
            if not drained:
                self._restoring = False
                self._cond.notify_all()
                raise ConflictError("the app is busy saving — try the restore again in a moment")
        ok = False
        before = self.epoch
        try:
            yield
            ok = True
        finally:
            with self._cond:
                if ok and self.epoch <= before:  # the swap has counted itself, if it could
                    raise_restore_epoch(self._dir, before + 1)
                    self._unwritten += self.epoch <= before
                self._restoring = False
                self._cond.notify_all()
