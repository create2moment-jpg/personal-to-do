"""Free up space (B-093): pictures and files that nothing uses any more, removed only when a person
says so.

"Used" is meant widely. A file is used when its name stands anywhere in the database (every table,
so those of later versions too; earlier versions and the trash), in the words of a locked note or
board, or inside an earlier version of a board; or when it was uploaded within the last hour. What
cannot be looked into is not listed: with something locked and the lock closed there is no list.
Only files named as the app names them, where it puts them, are listed or touched.

A file is offered, and removed, only when two looks at least a day apart both found it unused: an
editor still open, or a second window with older text, can bring a link back. A clock that jumps
ahead is no day: the second look must also be hours later as the running app counts them, or be in
another run of it. Looks that are far apart prove little: when the last one was more than two days
ago (the app was off, the lock closed), every file starts anew. The first look that finds a file
unused writes that down (``UnusedSince``), a look that finds it used strikes it. No save knows about
any of this. A gap stays: unused at both looks, used in between and taken out again just before the
removal.

While something locked cannot be read, nothing is listed: a file it uses could be among them."""

from __future__ import annotations

import logging
import re
import threading
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Protocol

from ppos.application.locking import LockService
from ppos.application.pictures import LockedPictures
from ppos.application.ports import Stamp, UnitOfWork, UnitOfWorkFactory
from ppos.domain.pictures import FOLDERS, Picture, Seen, is_stored_name
from ppos.shared.clock import new_id
from ppos.shared.errors import ConflictError, LockedError, ValidationError

_NAMED = 20  # how many of those that stayed are told what uses them
_PORTION = 200  # removed at a time, so that no save waits for the whole removal
_LOOKS = 3  # looks without the write lock before one is taken with it
_GAP = 0.11  # seconds between portions
_HIDDEN = re.compile("[0-9a-f]{64}")
UNUSED_FOR = 24 * 3600  # between the first look that found a file unused and its removal
RUN_FOR = 4 * 3600  # of it, at least this long as the app counts, when it is the same run
_LOOK_EVERY = 24 * 3600  # by itself
_APART = 2 * 24 * 3600  # looks further apart than this do not count together
log = logging.getLogger("ppos.storage")

Asked = tuple[str, str, bool]  # folder, name, sealed


class UnusedSince(Protocol):
    def read(self) -> tuple[float, dict[str, Seen]]: ...
    def write(self, looked: float, seen: dict[str, Seen]) -> None: ...


def _entry(folder: str, name: str, sealed: bool) -> str:
    return f"{folder}/locked/{name}" if sealed else f"{folder}/{name}"


class UnreadableError(ConflictError):
    """Something locked cannot be read, so it is not known what it uses."""

    def __init__(self) -> None:
        super().__init__("something locked cannot be read, so nothing can be said to be unused")


@dataclass(frozen=True)
class Unused:
    folder: str  # note-files or boards
    name: str  # the file's name; for an encrypted one that nothing names, its hidden name
    sealed: bool  # only there encrypted: no preview, no name
    size: int
    added: float  # when it was last added


@dataclass(frozen=True)
class Look:
    closed: bool  # something is locked and so is the lock: nothing can be said
    unused: list[Unused]
    waiting: int = 0  # unused, but not for a day yet (or uploaded within the hour)
    unknown: int = 0  # encrypted files that need the lock open to be looked at
    unreadable: bool = False  # something locked cannot be read: nothing can be said


@dataclass(frozen=True)
class Kept:
    folder: str
    name: str
    why: list[str]


@dataclass(frozen=True)
class _Uses:
    names: set[str]  # stored names that stand anywhere
    hidden: set[str]  # and the hidden names of those, in either folder

    def of(self, name: str, hidden: str | None, sealed: bool) -> bool:
        if sealed:
            return name in self.hidden or f"{name}.png" in self.names
        return name in self.names or f"{hidden}.png" in self.names


class FreeSpace:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        locks: LockService,
        pictures: LockedPictures,
        since: UnusedSince,
    ) -> None:
        self._since = since
        self._run = new_id()  # this run of the app
        self._failed = 0.0  # when the look by itself last could not read something
        self._looking = threading.Lock()  # one look at a time reads and writes the record
        self._uow = uow
        self._locks = locks
        self._pictures = pictures

    def _uses(self, key: bytes | None) -> _Uses:
        """Every text is read once, not once for each file."""
        try:
            with self._uow.read() as uow:
                names = self._pictures.mentioned(uow, key)
        except (LockedError, ValueError, KeyError, TypeError) as exc:  # damaged, not closed
            raise UnreadableError() from exc
        hidden: set[str] = set()
        if key is not None:
            hidden = {
                self._pictures.hidden(key, Picture(folder, name))
                for name in names
                for folder in FOLDERS.values()
            }
        return _Uses(names, hidden)

    def _closed(self, uow: UnitOfWork, key: bytes | None) -> bool:
        return key is None and uow.pictures.anything_locked()

    def _long_unused(self, seen: Seen | None, written: float) -> bool:
        """A file written after it was seen unused is another one, and a time ahead of the clock
        proves nothing."""
        if seen is None:
            return False
        now = time.time()
        if not (written <= seen.since <= now and now - seen.since >= UNUSED_FOR):
            return False
        return seen.run != self._run or time.monotonic() - seen.mono >= RUN_FOR

    def _recorded(self) -> dict[str, Seen]:
        """What an earlier look found, while that look is recent enough to build on."""
        looked, seen = self._since.read()
        return seen if 0 <= time.time() - looked <= _APART else {}

    def look_if_due(self) -> bool:
        """The look the app takes by itself, once a day; whether it took one."""
        looked, _ = self._since.read()
        if any(0 <= time.time() - at < _LOOK_EVERY for at in (looked, self._failed)):
            return False
        look = self.look()
        if look.unreadable:
            self._failed = time.time()
            log.warning("unused files not looked for today: something locked cannot be read")
        return not (look.closed or look.unreadable)

    def look(self) -> Look:
        """Reads the data only, so saving goes on meanwhile; writes down what is unused. With
        something locked and the lock closed it looks at nothing and leaves the record alone."""
        with self._looking:
            return self._look()

    def _look(self) -> Look:
        key = self._locks.key_if_open()
        with self._uow.read() as uow:
            if self._closed(uow, key):
                return Look(True, [])
        try:
            used = self._uses(key)
        except UnreadableError:  # not a full look: the record stays as it is
            return Look(False, [], unreadable=True)
        pictures = self._pictures
        unused: list[Unused] = []
        unknown = 0
        for folder in FOLDERS.values():
            opened: dict[str, tuple[int, float]] = {}
            sealed: dict[str, tuple[int, float]] = {}
            for rel, size, when in pictures.listing(folder):
                name = rel.rsplit("/", 1)[1]
                hidden = name.removesuffix(".enc")
                if rel == f"{folder}/{name[:2]}/{name}" and is_stored_name(name):
                    opened[name] = (size, when)
                elif rel == f"{folder}/locked/{name[:2]}/{name}" and _HIDDEN.fullmatch(hidden):
                    sealed[hidden] = (size, when)
            for name, (size, when) in opened.items():
                h = None if key is None else pictures.hidden(key, Picture(folder, name))
                twin = sealed.pop(h, None) if h else None
                if used.of(name, h, False):
                    continue
                size, when = size + (twin[0] if twin else 0), max(when, twin[1] if twin else 0.0)
                unused.append(Unused(folder, name, False, size, when))
            for h, (size, when) in sealed.items():
                if key is None:
                    unknown += 1
                elif not used.of(h, None, True):
                    unused.append(Unused(folder, h, True, size, when))
        now = time.time()
        before = self._recorded()
        seen: dict[str, Seen] = {}
        offered: list[Unused] = []
        for u in unused:
            entry = _entry(u.folder, u.name, u.sealed)
            first = before.get(entry)
            if first is None or first.since > now or u.added > first.since:
                first = Seen(now, self._run, time.monotonic())
            seen[entry] = first
            if self._long_unused(first, u.added) and not pictures.is_recent(u.added):
                offered.append(u)
        self._since.write(now, seen)  # what is used again, or gone, is no longer in it
        offered.sort(key=lambda u: (-u.added, u.folder, u.name))
        return Look(False, offered, len(unused) - len(offered), unknown)

    def remove(self, asked: Sequence[Asked]) -> tuple[int, int, list[Kept]]:
        """Remove those of ``asked`` (folder, name, sealed) that are still unused at this moment:
        (how many went, their bytes, those that stayed and why). One that is gone already is
        neither.

        In portions, each under the lock of moves and the write lock, so that no upload and no
        save comes between the look and the removal. The look at all texts is made without them,
        and only again when somebody has written something since."""
        for folder, name, sealed in asked:
            plain = _HIDDEN.fullmatch(name) if sealed else is_stored_name(name)
            if folder not in FOLDERS.values() or not plain:
                raise ValidationError("not a stored file")
        todo = list(dict.fromkeys(asked))
        key = self._locks.key_if_open()
        stayed: list[tuple[Asked, str | None]] = []  # None: in use
        removed = freed = 0
        since = self._recorded()  # only a look writes it
        stamps = self._pictures.stamps()  # before any look: only this data's files go
        with self._uow() as uow:
            uow.pause()
            if self._closed(uow, key):
                raise LockedError("unlock first: a locked note or board may be using these")
            seen: tuple[int, _Uses] | None = None
            for start in range(0, len(todo), _PORTION):
                portion = todo[start : start + _PORTION]
                for attempt in range(_LOOKS + 1):
                    version = uow.data_version()
                    last = attempt == _LOOKS  # writing goes on and on: look while it waits
                    if not last and (seen is None or seen[0] != version):
                        seen = (version, self._uses(key))
                    with self._pictures.moving:
                        uow.resume()
                        if last:
                            seen = (uow.data_version(), self._uses(key))
                        assert seen is not None
                        done = None
                        if seen[0] == uow.data_version():
                            done = self._portion(uow, key, seen, portion, since, stayed, stamps)
                        uow.pause()
                    # SQLite's waiters only look now and then (at most 0.1 s apart): without a gap
                    # they would miss the lock between two portions, and wait for the whole removal
                    time.sleep(_GAP)
                    if done is not None:
                        removed += done[0]
                        freed += done[1]
                        break
        return removed, freed, self._kept(key, stayed)

    def _portion(
        self,
        uow: UnitOfWork,
        key: bytes | None,
        seen: tuple[int, _Uses],
        portion: list[Asked],
        since: dict[str, Seen],
        stayed: list[tuple[Asked, str | None]],
        stamps: Mapping[str, Stamp],
    ) -> tuple[int, int] | None:
        """Under both locks: (how many went, their bytes). None when somebody wrote in between,
        so the look has to be made again."""
        pictures = self._pictures
        if self._locks.key_if_open() != key or self._closed(uow, key):
            stayed += [(one, "the lock was closed meanwhile") for one in portion]
            return 0, 0
        going: list[tuple[Asked, int]] = []
        staying: list[tuple[Asked, str | None]] = []
        for one in portion:
            folder, name, sealed = one
            found = pictures.stored(key, folder, name, sealed)
            if found is None:
                continue
            h = None if key is None or sealed else pictures.hidden(key, Picture(folder, name))
            if seen[1].of(name, h, sealed):
                staying.append((one, None))
            elif pictures.is_recent(found[1]):
                staying.append((one, "it was added within the last hour"))
            elif not self._long_unused(since.get(_entry(*one)), found[1]):
                staying.append((one, "it has not been unused for a day yet"))
            else:
                going.append((one, found[0]))
        # First the words read from them, so that none are left of a file that is gone, and the
        # line in the log, so that a removal that is killed has one
        opened = [Picture(f, n) for (f, n, sealed), _ in going if not sealed]
        marks = [p.name for p in opened if p.folder == "boards"]
        if going:
            if opened and uow.picture_text.forget(opened) + len(marks):
                for name in marks:
                    uow.boards.clear_image_mark(name)
                uow.wipe()
            self._note(uow, "remove_unused", len(going))
            if uow.data_version() != seen[0]:  # somebody came between
                self._note(uow, "remove_unused_not_done", len(going))
                return None
        removed = freed = 0
        for one, size in going:
            try:
                if pictures.delete_forms(key, *one, stamps[one[0]]):
                    removed += 1
                    freed += size
            except OSError as exc:
                staying.append((one, f"it could not be deleted: {exc.strerror or exc}"))
        if removed < len(going):
            self._note(uow, "remove_unused_not_done", len(going) - removed)
        stayed += staying
        return removed, freed

    def _note(self, uow: UnitOfWork, action: str, count: int) -> None:
        uow.audit.record("picture", "storage", action, details={"count": count})
        uow.commit()

    def _kept(self, key: bytes | None, stayed: list[tuple[Asked, str | None]]) -> list[Kept]:
        kept: list[Kept] = []
        with self._uow.read() as uow:
            for (folder, name, sealed), why in stayed:
                said: list[str] = []
                if why is not None:
                    said = [why]
                elif len(kept) < _NAMED and sealed:
                    said = ["something locked uses it"]
                elif len(kept) < _NAMED:
                    names = [name]
                    if key is not None:
                        names.append(f"{self._pictures.hidden(key, Picture(folder, name))}.png")
                    said = sorted(uow.pictures.uses(names, "")) or [
                        "something locked or a board uses it"
                    ]
                kept.append(Kept(folder, name, said))
        return kept
