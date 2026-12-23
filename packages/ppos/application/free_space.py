"""Free up space (B-093): pictures and files that nothing uses any more, removed only when a person
says so.

"Used" is meant widely. A file is used when its name stands anywhere in the database (every table,
so those of later versions too; earlier versions and the trash), in the words of a locked note or
board, or inside an earlier version of a board; or when it was uploaded, or taken out of a text,
within the last day. What cannot be looked into is not listed: with something locked and the lock
closed there is no list. Only files named as the app names them, where it puts them, are listed or
touched."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from ppos.application.locking import LockService
from ppos.application.pictures import LockedPictures
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.pictures import FOLDERS, Picture, is_stored_name
from ppos.shared.errors import LockedError, ValidationError

_NAMED = 20  # how many of those that stayed are told what uses them
_PORTION = 200  # removed at a time, so that no save waits for the whole removal
_LOOKS = 3  # looks without the write lock before one is taken with it
_HIDDEN = re.compile("[0-9a-f]{64}")

Asked = tuple[str, str, bool]  # folder, name, sealed


@dataclass(frozen=True)
class Unused:
    folder: str  # note-files or boards
    name: str  # the file's name; for an encrypted one that nothing names, its hidden name
    sealed: bool  # only there encrypted: no preview, no name
    size: int
    added: float  # when it was last added or taken out


@dataclass(frozen=True)
class Look:
    closed: bool  # something is locked and so is the lock: nothing can be said
    unused: list[Unused]
    recent: int = 0  # used within the last day, not listed
    unknown: int = 0  # encrypted files that need the lock open to be looked at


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
        self, uow: UnitOfWorkFactory, locks: LockService, pictures: LockedPictures
    ) -> None:
        self._uow = uow
        self._locks = locks
        self._pictures = pictures

    def _uses(self, key: bytes | None) -> _Uses:
        """Every text is read once, not once for each file."""
        with self._uow.read() as uow:
            names = self._pictures.mentioned(uow, key)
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

    def look(self) -> Look:
        """Reads only: saving goes on meanwhile."""
        key = self._locks.key_if_open()
        with self._uow.read() as uow:
            if self._closed(uow, key):
                return Look(True, [])
        used = self._uses(key)
        pictures = self._pictures
        found: list[Unused] = []
        recent = unknown = 0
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
                if pictures.is_recent(max(when, twin[1] if twin else 0.0)):
                    recent += 1
                    continue
                found.append(Unused(folder, name, False, size + (twin[0] if twin else 0), when))
            for h, (size, when) in sealed.items():
                if key is None:
                    unknown += 1
                elif not used.of(h, None, True):
                    if pictures.is_recent(when):
                        recent += 1
                    else:
                        found.append(Unused(folder, h, True, size, when))
        found.sort(key=lambda u: (-u.added, u.folder, u.name))
        return Look(False, found, recent, unknown)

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
                            done = self._portion(uow, key, seen, portion, stayed)
                        uow.pause()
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
        stayed: list[tuple[Asked, str | None]],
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
                staying.append((one, "it was added or used in the last day"))
            else:
                going.append((one, found[0]))
        # first the words read from them, so that none are left of a file that is gone
        opened = [Picture(f, n) for (f, n, sealed), _ in going if not sealed]
        marks = [p.name for p in opened if p.folder == "boards"]
        if opened and uow.picture_text.forget(opened) + len(marks):
            for name in marks:
                uow.boards.clear_image_mark(name)
            uow.wipe()
            uow.commit()
            if uow.data_version() != seen[0]:  # somebody came between
                return None
        removed = freed = 0
        for one, size in going:
            try:
                if pictures.delete_forms(key, *one):
                    removed += 1
                    freed += size
            except OSError as exc:
                staying.append((one, f"it could not be deleted: {exc.strerror or exc}"))
        if removed:
            uow.audit.record("picture", "storage", "remove_unused", details={"count": removed})
            uow.commit()
        stayed += staying
        return removed, freed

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
