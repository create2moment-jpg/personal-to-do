"""Maintenance mode for an in-app restore.

A restore swaps the whole data folder, so while it runs nothing else may write: write
requests get 503 "Restoring — try again in a moment", reads wait for the swap to finish,
and the restore itself waits for writes already in flight, so the safety backup it takes
first contains every acknowledged write. Each successful restore bumps ``epoch`` (kept in
the data folder, so it survives a restart); other open tabs compare it to the one they
loaded with and ask for a reload.

``ppos restore`` in a terminal does not wait for this app. A write that it overtakes is refused by
the unit of work, which compares the number once the database is open (``restore_count``).

Whoever first sees another number or another folder id (a request, or work in the background) makes
the app forget what it kept about the old data, as after a restore in the app: once no write is
running and the swap is over. Until then nothing else writes, and if forgetting fails nothing is
served until it has worked.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

from ppos.infrastructure.restore_count import raise_restore_epoch, read_restore_epoch
from ppos.shared.errors import ConflictError

RESTORING_MESSAGE = "Restoring — try again in a moment"
STOP_MESSAGE = "Stop Personal OS and start it again"
STUCK_AFTER = 10.0  # seconds without the restore that swaps being at work
SWAP_WAIT = 30.0  # for a restore at work, before the request that waits is answered
DRAIN_WAIT = 30.0  # for running writes
log = logging.getLogger("ppos.maintenance")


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


def _read_id(data_dir: Path) -> str:
    try:
        return (data_dir / "config" / "install_id").read_text(encoding="utf-8").strip()
    except (OSError, ValueError):
        return ""


class Maintenance:
    def __init__(
        self,
        data_dir: Path,
        folder: str = "",
        forget: Callable[[], None] = lambda: None,
        swap: Callable[[], str | None] = lambda: None,
    ) -> None:
        """``folder``: the random id of the data folder. Two folders can have the same number.
        ``forget``: drop what is kept in memory about the data. ``swap``: what the journal of a
        command-line restore says (``backup.swap_state``)."""
        self._dir = data_dir
        self._folder = folder
        self._id_kept = bool(folder) and bool(_read_id(data_dir))  # not in a read-only folder
        self._forget = forget
        self._swap = swap
        self._had_data = (data_dir / "db").is_dir()
        self._forgetting = False
        self._failed = False
        self._stuck_since: float | None = None
        self._cond = threading.Condition()
        self._writers = 0
        self._readers = 0
        self._restoring = False
        self._wrote = 0.0
        self._unwritten = 0  # restores that could not be counted on the disk
        self._epoch = read_restore_epoch(self._dir)
        self._seen = self.state  # what the memory of this process is about

    @property
    def restoring(self) -> bool:
        return self._restoring

    @property
    def busy(self) -> bool:
        """Is the data being replaced, or what was known about the old one being forgotten?"""
        return self._restoring or self._forgetting

    @property
    def forgetting(self) -> bool:
        return self._forgetting

    @property
    def folder(self) -> str:
        if self._id_kept and self._dir.is_dir():  # else as it was: nothing to compare with
            self._folder = _read_id(self._dir)
        return self._folder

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
        folder = self.folder
        return f"{self.epoch}-{folder}" if folder else str(self.epoch)

    def being_replaced(self, state: str) -> bool:
        """Has a command-line restore swapped the data since ``state``, or is it at it now?"""
        return state != self.state or not (self._dir / "db").is_dir()

    # -- a restore from outside -------------------------------------------------------
    def swapping(self) -> bool:
        """Is the data folder in the middle of being swapped from outside (or was left so)?"""
        if self._had_data and not (self._dir / "db").is_dir():
            return True
        owner = self._swap()
        return owner is not None and (owner != "gone" or self.state != self._seen)

    def _stale(self) -> bool:
        return self._failed or self.state != self._seen or self.swapping()

    def catch_up(self) -> bool:
        """Forget, on a thread of its own, if that is due and nobody is at it; True when this call
        started it. Never waits."""
        with self._cond:
            if self.busy or not self._stale():
                return False
            self._forgetting = True
        threading.Thread(target=self._catch_up, name="ppos-forget", daemon=True).start()
        return True

    def _catch_up(self) -> None:
        try:
            deadline = time.monotonic() + SWAP_WAIT
            while self.swapping():
                if self._swap() in (None, "gone") or time.monotonic() > deadline:
                    return  # the next request looks again
                time.sleep(0.05)
            with self._cond:
                if not self._cond.wait_for(lambda: self._writers == 0, DRAIN_WAIT):
                    return
            state = self.state
            try:
                self._forget()
            except Exception:
                log.exception("the data was replaced, and the old one could not be forgotten")
                self._failed = True
            else:
                self._seen, self._failed = state, False
        finally:
            with self._cond:
                self._forgetting = False
                self._cond.notify_all()

    def refusal(self) -> str | None:
        """Why nothing can be served now; None when it can. Not for a restore in the app."""
        if self._failed:
            return STOP_MESSAGE
        if self.swapping():
            if self._swap() == "working":
                self._stuck_since = None
                return RESTORING_MESSAGE
            now = time.monotonic()
            self._stuck_since = self._stuck_since or now
            return STOP_MESSAGE if now - self._stuck_since >= STUCK_AFTER else RESTORING_MESSAGE
        self._stuck_since = None
        return None if self.state == self._seen else RESTORING_MESSAGE

    def _wait_until_current(self) -> None:
        """For work in the background: it may wait on its thread."""
        self.catch_up()
        with self._cond:
            self._cond.wait_for(lambda: not self.busy, 30)

    # -- requests ---------------------------------------------------------------------
    def begin_write(self) -> bool:
        """Count a write request in; False while a restore is running (answer 503)."""
        with self._cond:
            if self.busy:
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
        while True:
            self._wait_until_current()
            if not self.busy:
                refused = self.refusal()
                if refused == STOP_MESSAGE:
                    raise ConflictError(refused)
                if refused is None and self.begin_write():
                    break
                time.sleep(0.05)
        try:
            write()
        finally:
            self.end_write(request=False)

    def try_begin_read(self) -> bool:
        """Count a read in, unless the data is being replaced. A restore in turn waits for reads
        in flight, so no connection is open during the swap. Who is refused waits without a
        thread (``main``)."""
        with self._cond:
            if self.busy:
                return False
            self._readers += 1
            return True

    def end_read(self) -> None:
        with self._cond:
            self._readers -= 1
            self._cond.notify_all()

    @contextmanager
    def reading(self) -> Iterator[None]:
        """For work outside a request: a restore waits for it, and it waits for a restore."""
        self._wait_until_current()
        if self.refusal() or not self.try_begin_read():
            raise ConflictError("a restore is running; trying again later")
        try:
            yield
        finally:
            self.end_read()

    # -- the restore ------------------------------------------------------------------
    @contextmanager
    def exclusive(self, drain_timeout: float = 30.0) -> Iterator[None]:
        """Stop new writes, wait for those in flight, and hold until the swap is done."""
        with self._cond:
            self._cond.wait_for(lambda: not self._forgetting, DRAIN_WAIT + SWAP_WAIT)
            if self.busy:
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
                if ok:  # the restore has forgotten the old data itself
                    self._seen, self._failed = self.state, False
                    self._had_data = (self._dir / "db").is_dir()
                self._restoring = False
                self._cond.notify_all()
