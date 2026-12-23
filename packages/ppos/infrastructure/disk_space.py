"""A full disk, said in plain words, and a quiet word before it comes to that.

SQLite needs a little room even for reading (the ``-shm`` file beside the database), so on a disk
without one free byte the app can do nothing at all. Nothing is lost by that: a save is written
whole or not at all. Nothing here deletes anything or offers to.
"""

from __future__ import annotations

import os
import shutil
import tempfile
import time
from collections.abc import Callable, Iterable
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path

from ppos.infrastructure.backup import (
    list_backups,
    previous_copies,
    space_for_backup,
)
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import NO_ROOM, free_space, out_of_room
from ppos.shared.errors import PposError

MB = 1000 * 1000
LOW = 300 * MB
# A save that needed more than there is may fail although the disk is not quite full. It is said for
# this long after such a failure, or until space was freed.
AFTER_A_FAILURE = 60.0
MEASURE_AGAIN = 600.0  # seconds between two looks at how big the app's own folders are


@dataclass(frozen=True)
class DiskMessage:
    message: str  # what is wrong
    help: str  # what helps: empty when there is nothing of the app's own to name

    def __str__(self) -> str:
        return f"{self.message} {self.help}".strip()


def shown_size(size: int) -> str:
    if size >= 1000 * MB:
        return f"{size / (1000 * MB):.1f} GB"
    return f"{size // MB} MB"


def _size(folder: Path) -> int:
    total = 0
    for at, _, names in os.walk(folder):  # links are not followed
        for name in names:
            with suppress(OSError):  # it may be gone by now
                total += (Path(at) / name).lstat().st_size
    return total


def _device(path: Path) -> int | None:
    with suppress(OSError):
        return path.stat().st_dev
    return None


class DiskSpace:
    """The room on the disk of one data folder."""

    def __init__(self, settings: Settings, now: Callable[[], float] = time.monotonic) -> None:
        self._settings = settings
        self._now = now
        self._failure: tuple[float, int, DiskMessage] | None = None  # when, free then, what to say
        self._own: tuple[float, str] | None = None
        self._need: tuple[float, int] | None = None

    @property
    def _data(self) -> Path:
        return self._settings.local_data_dir

    def free(self) -> int | None:
        return free_space(self._data)

    # ------------------------------------------------------------------------------- full
    def failed(self, exc: BaseException) -> DiskMessage | None:
        """What to say about this error, if a full disk is its cause; None for all others."""
        folder = self._full_folder(exc)
        if folder is False:
            return None
        told = self._full(folder)
        self._failure = (self._now(), self.free() or 0, told)
        return told

    def full(self) -> DiskMessage | None:
        """Is it full now, or was it too full for a save a moment ago?"""
        free = self.free()
        if free is not None and free < NO_ROOM:
            return self._full(self._data)
        if self._failure is None:
            return None
        at, was_free, told = self._failure
        if self._now() - at > AFTER_A_FAILURE or (free or 0) > was_free + NO_ROOM:
            self._failure = None
            return None
        return told

    def _full_folder(self, exc: BaseException) -> Path | bool | None:
        """The folder on the full disk; None when only the fact is known; False: not full."""
        folders = [self._data, self._settings.backups_dir, Path(tempfile.gettempdir())]
        if not out_of_room(exc, folders):
            return False
        for folder in folders:
            free = free_space(folder)
            if free is not None and free < NO_ROOM:
                return folder
        if isinstance(exc, OSError):
            if exc.filename:
                path = Path(os.fsdecode(exc.filename))
                return path if path.is_dir() else path.parent
            if (self.free() or 0) >= LOW:  # another disk: an export to a stick, for example
                return None
        return self._data

    def _full(self, folder: Path | bool | None) -> DiskMessage:
        which = f" (the one with “{folder}”)" if isinstance(folder, Path) else ""
        return DiskMessage(
            f"The disk is full{which}. Nothing that was saved is lost.",
            "Free some space on it, for example by emptying the computer's trash. "
            + self._own_things(),
        )

    # -------------------------------------------------------------------------------- low
    def low(self) -> DiskMessage | None:
        """Little is left: less than ``LOW`` (a tenth of a small disk), or than what the next daily
        backup may need."""
        try:
            usage = shutil.disk_usage(self._data)
        except OSError:
            return None
        if usage.free >= max(min(LOW, usage.total // 10), self._for_a_backup()):
            return None
        return DiskMessage(
            f"Only {shown_size(usage.free)} are free on the disk with your data (“{self._data}”). "
            "Free some space soon: without it nothing can be saved, and no backup made.",
            self._own_things(),
        )

    def _for_a_backup(self) -> int:
        if self._need is None or self._now() - self._need[0] > MEASURE_AGAIN:
            need = 0
            with suppress(OSError, PposError):
                need = space_for_backup(self._settings)
            self._need = (self._now(), need)
        return self._need[1]

    # --------------------------------------------------------------------- the app's own
    def _own_things(self) -> str:
        if self._own is None or self._now() - self._own[0] > MEASURE_AGAIN:
            self._own = (self._now(), self._measure())
        return self._own[1]

    def _measure(self) -> str:
        """The biggest things of the app on this disk, and which of them can go elsewhere."""
        root, disk = self._data, _device(self._data)
        found: list[tuple[int, str, bool]] = []  # size, what, can be moved away

        def add(size: int, what: str, where: Path, movable: bool = False) -> None:
            if size >= MB:
                found.append((size, f"{what}, {shown_size(size)} (“{where}”)", movable))

        with suppress(OSError):
            backups = list_backups(self._settings)
            if _device(self._settings.backups_dir) == disk:
                many = f"{len(backups)} backup{'s' if len(backups) != 1 else ''}"
                add(sum(b.size for b in backups), many, self._settings.backups_dir, True)
        with suppress(OSError):
            for path, size in previous_copies(self._settings):
                add(size, "the data from before a restore", path)
        for name, what, movable in _FOLDERS:
            add(_size(root / name), what, root / name, movable)
        found.sort(reverse=True)
        if not found:
            return ""
        text = f"The biggest things of Personal OS there: {'; '.join(w for _, w, _ in found[:3])}."
        if any(movable for _, _, movable in found[:3]):
            text += " Old backups and exports can be moved to another disk."
        return text


_FOLDERS: Iterable[tuple[str, str, bool]] = (
    ("db", "the database", False),
    ("documents", "your documents", False),
    ("note-files", "the pictures in notes", False),
    ("boards", "the pictures on boards", False),
    ("exports", "exports", True),
)
