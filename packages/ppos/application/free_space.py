"""Free up space (B-093): pictures and files that nothing uses any more, removed only when a person
says so.

"Used" is meant widely. A file is used when its name stands anywhere in the database (every table,
so those of later versions too; earlier versions and the trash), in the words of a locked note or
board, or inside an earlier version of a board; or when it was uploaded within the last hour. What
cannot be looked into is not listed: with something locked and the lock closed there is no list."""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from ppos.application.locking import LockService
from ppos.application.pictures import LockedPictures
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.pictures import FILE_NAME, FOLDERS, Picture
from ppos.shared.errors import LockedError, ValidationError

_NAMED = 20  # how many of those that stayed are told what uses them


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
    recent: int = 0  # uploaded within the hour, not listed
    unknown: int = 0  # encrypted files that need the lock open to be looked at


@dataclass(frozen=True)
class Kept:
    folder: str
    name: str
    why: list[str]


class FreeSpace:
    def __init__(
        self, uow: UnitOfWorkFactory, locks: LockService, pictures: LockedPictures
    ) -> None:
        self._uow = uow
        self._locks = locks
        self._pictures = pictures

    def look(self) -> Look:
        """Reads only: saving goes on meanwhile."""
        key = self._locks.key_if_open()
        with self._uow.read() as uow:
            return self._look(uow, key)

    def _look(self, uow: UnitOfWork, key: bytes | None) -> Look:
        if key is None and uow.pictures.anything_locked():
            return Look(True, [])
        pictures = self._pictures
        used = pictures.mentioned(uow, key)  # every text is read once, not once for each file
        hidden_used: set[str] = set()
        if key is not None:
            hidden_used = {
                pictures.hidden(key, Picture(folder, name))
                for name in used
                for folder in FOLDERS.values()
            }
        found: list[Unused] = []
        recent = unknown = 0
        for folder in FOLDERS.values():
            opened: dict[str, tuple[int, float]] = {}
            sealed: dict[str, tuple[int, float]] = {}
            for rel, size, when in pictures.listing(folder):
                name = rel.rsplit("/", 1)[1]
                if name.endswith(".enc"):
                    sealed[name[:-4]] = (size, when)
                elif FILE_NAME.fullmatch(name):
                    opened[name] = (size, when)
            for name, (size, when) in opened.items():
                p = Picture(folder, name)
                twin = None
                if key is not None:
                    h = pictures.hidden(key, p)
                    twin = sealed.pop(h, None)
                    if f"{h}.png" in used:
                        continue
                if name in used:
                    continue
                if pictures.is_recent(max(when, twin[1] if twin else 0.0)):
                    recent += 1
                    continue
                found.append(Unused(folder, name, False, size + (twin[0] if twin else 0), when))
            for h, (size, when) in sealed.items():
                if key is None:
                    unknown += 1
                elif h not in hidden_used and f"{h}.png" not in used:
                    if pictures.is_recent(when):
                        recent += 1
                    else:
                        found.append(Unused(folder, h, True, size, when))
        found.sort(key=lambda u: (-u.added, u.folder, u.name))
        return Look(False, found, recent, unknown)

    def remove(self, asked: Sequence[tuple[str, str, bool]]) -> tuple[int, int, list[Kept]]:
        """Remove those of ``asked`` (folder, name, sealed) that are still unused at this moment:
        (how many went, their bytes, those that stayed and why). One that is gone already is
        neither. Under the lock of moves and the write lock, so that no upload and no save comes
        between the look and the removal."""
        for folder, name, sealed in asked:
            plain = FILE_NAME.fullmatch(name) if not sealed else re.fullmatch("[0-9a-f]{64}", name)
            if folder not in FOLDERS.values() or not plain:
                raise ValidationError("not a stored file")
        key = self._locks.key_if_open()
        pictures = self._pictures
        kept: list[Kept] = []
        removed = bytes_freed = 0
        with pictures.moving, self._uow() as uow:
            look = self._look(uow, key)
            if look.closed:
                raise LockedError("unlock first: a locked note or board may be using these")
            unused = {(u.folder, u.name, u.sealed): u for u in look.unused}
            gone: list[Picture] = []
            for one in dict.fromkeys(asked):
                folder, name, sealed = one
                if one in unused:
                    if not sealed:
                        gone.append(Picture(folder, name))
                    pictures.delete_forms(key, folder, name, sealed)
                    removed += 1
                    bytes_freed += unused[one].size
                elif pictures.stored(key, folder, name, sealed):
                    why: list[str] = []
                    if len(kept) < _NAMED:
                        why = self._why(uow, key, folder, name, sealed)
                    kept.append(Kept(folder, name, why))
            if removed:
                uow.picture_text.forget(gone)  # the words read from them
                for p in gone:
                    if p.folder == "boards":
                        uow.boards.clear_image_mark(p.name)
                uow.audit.record("picture", "storage", "remove_unused", details={"count": removed})
                uow.wipe()
                uow.commit()
        return removed, bytes_freed, kept

    def _why(
        self, uow: UnitOfWork, key: bytes | None, folder: str, name: str, sealed: bool
    ) -> list[str]:
        if sealed:
            return ["something locked uses it, or it was just added again"]
        p = Picture(folder, name)
        names = [name]
        if key is not None:
            names.append(f"{self._pictures.hidden(key, p)}.png")
        why = uow.pictures.uses(names, "")
        if not why:
            why = {"something locked or a board uses it, or it was just added again"}
        return sorted(why)
