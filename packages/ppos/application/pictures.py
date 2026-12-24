"""Pictures that only locked notes and boards use are encrypted too (docs/specs/lock-pictures.md).

Never lose one: a file is removed only when the other form of the same picture was written, flushed,
read back and compared. Killed at any moment, at least one complete form is there, ``read`` looks
for both, and the next run goes on."""

from __future__ import annotations

import hashlib
import logging
import threading
import time
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import AbstractContextManager
from dataclasses import dataclass
from typing import Protocol

from ppos.application.locking import LockService
from ppos.application.ports import HeldFiles, Stamp, UnitOfWork, UnitOfWorkFactory
from ppos.domain.pictures import (
    FOLDERS,
    PICTURES_DONE,
    Picture,
    names_in,
    pack,
    pictures_in,
    unpack,
)
from ppos.shared.clock import new_id
from ppos.shared.errors import ConflictError, LockedError, NotFoundError

log = logging.getLogger("ppos.pictures")
SHARED_FOR = 300.0  # seconds: a save each second does not look through the whole database again
BATCH = 20  # pictures between two looks at the whole database
# An upload counts as a use for this long, or until a text with it is saved: its note, board or
# editor may not be saved yet. Kept as the file's own time too, so removal knows after a restart.
ARRIVING_FOR = 3600.0
JUST_ADDED = "was just added again"
RESTORED = "the data was restored meanwhile: nothing was removed"


@dataclass
class _Upload:
    owner: str | None  # the note or board; "" not said; None: written before a restart, unknown
    at: float  # wall time, as the file's
    held: bool  # in the open for a note whose text is not saved yet: not encrypted away


class PictureStore(Protocol):
    folder: str

    def stamp(self) -> Stamp: ...
    def held(self, stamp: Stamp) -> AbstractContextManager[HeldFiles]: ...

    def write_checked(self, rel: str, data: bytes) -> None: ...
    def read(self, rel: str) -> bytes: ...
    def exists(self, rel: str) -> bool: ...
    def any_in(self, rel: str) -> bool: ...
    def size(self, rel: str) -> tuple[int, float] | None: ...
    def listing(self) -> Iterator[tuple[str, int, float]]: ...
    def save(self, sha: str, ext: str, data: bytes) -> str: ...
    def modified(self, rel: str) -> float | None: ...
    def set_modified(self, rel: str, when: float) -> None: ...


class BoardPictures(Protocol):
    def pictures(self, uow: UnitOfWork, board_id: str) -> set[Picture]: ...
    def has_open_names(self, uow: UnitOfWork, board_id: str) -> bool: ...
    def store_pictures_again(self, uow: UnitOfWork, board_id: str) -> None: ...
    def texts(self, uow: UnitOfWork, key: bytes | None) -> Iterator[tuple[str, str]]: ...


def _checkpoint(step: str) -> None:
    """A boundary between two steps. Tests stop the process here."""


class LockedPictures:
    def __init__(
        self, uow: UnitOfWorkFactory, locks: LockService, stores: Mapping[str, PictureStore]
    ) -> None:
        self._uow = uow
        self._locks = locks
        self._stores = stores
        self._moving = threading.Lock()  # one at a time moves files; taken before the database
        self._state = threading.Lock()
        self.running = False
        self._again = False
        self._shared: dict[Picture, float] = {}  # seen in use by something open, and when
        # THE record of uploads (this run): picture -> the upload's name -> what it was for
        self._arriving: dict[Picture, dict[str, _Upload]] = {}
        self._had: dict[str, set[Picture]] = {}  # taken out of a note or board in this run
        self._hour: threading.Timer | None = None  # until the first held one is let go
        self.encrypted_once = 0  # by the first run over what was locked before; for the message
        # how work in the background waits for a restore, and the backup before the first run
        self.write_later: Callable[[Callable[[], None]], None] = lambda work: work()
        self.backup: Callable[[], object] = lambda: None
        self.titles: Callable[[], None] = lambda: None  # what else waits for the key: see notes
        self.words: Callable[[], None] = lambda: None  # and the drawings of locked boards
        self.boards: BoardPictures  # set by the board service, which knows how items are stored

    # ------------------------------------------------------------------------------- places
    def _hidden(self, key: bytes, p: Picture) -> str:
        return self._locks.crypto.hidden_name(key, f"{p.folder}/{p.name}")

    def _sealed_path(self, folder: str, hidden: str) -> str:
        return f"{folder}/locked/{hidden[:2]}/{hidden}.enc"

    def _unseal(self, key: bytes, p: Picture, held: HeldFiles | None = None) -> bytes:
        hidden = self._hidden(key, p)
        where: HeldFiles | PictureStore = held or self._stores[p.folder]
        blob = where.read(self._sealed_path(p.folder, hidden))
        whole = self._locks.crypto.open_bytes(key, f"picture:{p.folder}/{hidden}", blob)
        name, data = unpack(whole)
        if name != p.name or not _fits(p, data):
            raise LockedError("this locked picture is damaged")
        return data

    # -------------------------------------------------------------------------------- names
    def hidden_name(self, p: Picture) -> str:
        """What a locked board holds instead of the name; it looks like one (always .png), so an
        older version of the app shows a missing picture instead of failing."""
        return self._hidden(self._locks.key(), p) + ".png"

    # ------------------------------------------------------------------------------ reading
    def is_open(self, p: Picture) -> bool:
        """It is there for anyone (nothing is read)."""
        return self._stores[p.folder].exists(p.path)

    def read(self, p: Picture) -> tuple[bytes, bool]:
        """The picture, and whether it is a locked one (423 when the lock is closed)."""
        store = self._stores[p.folder]
        for _ in range(2):  # it may move between the two looks
            try:
                return store.read(p.path), False
            except (FileNotFoundError, PermissionError):
                pass
            if self._locks.key_if_open() is None:
                if store.any_in(f"{p.folder}/locked"):
                    # nobody can say which ones are there without the key, and neither does this
                    raise LockedError("locked — enter your password to open it")
                break
            try:
                return self._unseal(self._locks.key(), p), True
            except (FileNotFoundError, PermissionError):
                continue
        raise NotFoundError("image", p.name)

    # ------------------------------------------------------------------------------- moving
    def add(self, p: Picture, data: bytes, locked: bool, owner: str = "", upload: str = "") -> None:
        """Every upload comes in here. ``locked``: for something locked, so never written in the
        open (unless it is there already). ``owner``: the note or board it goes into, where known;
        ``upload``: a name the page gave it, to say the owner later.

        It counts as a use from now on, although no saved text has it yet. In the open and for a
        note it is also held against being encrypted away: the same content may be there for a
        locked note only. Under the lock of moves, so that neither a removal nor the encrypting
        comes between."""
        store = self._stores[p.folder]
        with self._moving:
            now = time.time()
            key = self._locks.key_if_open()
            before = self._written(p, key)
            if not locked:
                if not store.exists(p.path):
                    store.write_checked(p.path, data)
            elif not store.exists(p.path):
                key = self._locks.key()
                self._write_sealed(key, p, data)
            paths = [p.path]
            if key is not None:
                paths.append(self._sealed_path(p.folder, self._hidden(key, p)))
            for r in paths:
                if store.exists(r):
                    store.set_modified(r, now)
            held = not locked and bool(owner) and p.folder == FOLDERS["notes"]
            with self._state:
                seen = self._fresh(p, now)
                if not seen and now - before < ARRIVING_FOR:  # not known whose: nobody's
                    seen[new_id()] = _Upload(None, before, False)
                seen[upload or new_id()] = _Upload(owner, now, held)
                self._arriving[p] = seen

    def _written(self, p: Picture, key: bytes | None) -> float:
        """When the file, in either form, was last added; 0 when it is not there."""
        store = self._stores[p.folder]
        times = [store.modified(p.path)]
        if key is not None:
            times.append(store.modified(self._sealed_path(p.folder, self._hidden(key, p))))
        return max((t for t in times if t is not None), default=0.0)

    def _fresh(self, p: Picture, now: float) -> dict[str, _Upload]:
        """The uploads of this picture that still count. Needs ``_state``."""
        seen = self._arriving.get(p, {})
        return {name: u for name, u in seen.items() if now - u.at < ARRIVING_FOR}

    def claim(self, upload: str, owner: str) -> None:
        """The note a picture was uploaded for was made only afterwards."""
        with self._state:
            for seen in self._arriving.values():
                if upload in seen and seen[upload].owner == "":
                    seen[upload].owner = owner

    def taken_from(self, owner: str, pictures: Iterable[Picture]) -> None:
        """A save is taking these out of a note or board: it did have them."""
        self._had.setdefault(owner, set()).update(pictures)

    def arrived(self, pictures: set[Picture], note_id: str | None = None) -> None:
        """A saved text has these now, so they need not be held any more: an open text (any:
        it is an open use by itself), or the locked note ``note_id``."""
        with self._state:
            for p in pictures:
                for u in self._arriving.get(p, {}).values():
                    if note_id in (None, u.owner):
                        u.held = False

    def _on_the_way(self) -> set[Picture]:
        now = time.time()
        with self._state:
            self._arriving = {p: s for p in self._arriving if (s := self._fresh(p, now))}
            return {p for p, s in self._arriving.items() if any(u.held for u in s.values())}

    def _just_added(self, p: Picture, key: bytes | None, owner: str) -> bool:
        """Uploaded lately for something else than ``owner``, or it is not known for what (after
        a restart only the file's time says so)."""
        now = time.time()
        if now - self._written(p, key) >= ARRIVING_FOR:
            return False
        with self._state:
            seen = self._fresh(p, now).values()
            return not seen or any(u.owner != owner for u in seen)

    def _when_let_go(self) -> None:
        """Look again when the first upload that is held counts no more: nobody need save."""
        with self._state:
            held = [u.at for s in self._arriving.values() for u in s.values() if u.held]
            if not held or (self._hour and self._hour.is_alive()):
                return
            wait = min(held) + ARRIVING_FOR - time.time()
            self._hour = threading.Timer(max(wait, 0) + 0.1, self._look_again)
            self._hour.daemon = True
            self._hour.start()

    def _look_again(self) -> None:
        with self._state:
            self._hour = None
        self.start()  # nothing while the lock is closed: the next unlock looks at everything

    def _write_sealed(self, key: bytes, p: Picture, data: bytes) -> None:
        hidden = self._hidden(key, p)
        blob = self._locks.seal_bytes(f"picture:{p.folder}/{hidden}", pack(p.name, data), key=key)
        store = self._stores[p.folder]
        was = store.modified(p.path)
        store.write_checked(self._sealed_path(p.folder, hidden), blob)
        if was is not None:  # moving is not adding
            store.set_modified(self._sealed_path(p.folder, hidden), was)
        if self._unseal(key, p) != data:
            raise LockedError("the encrypted picture could not be checked, so nothing was changed")

    def _encrypt(
        self,
        key: bytes,
        pictures: Iterable[Picture],
        known: dict[str, set[Picture]] | None = None,
    ) -> None:
        """Encrypt those that nothing readable uses. ``known``: of an earlier look."""
        stamps = self.stamps()  # before the first look: what is removed is that data's
        todo = [p for p in sorted(pictures) if self._stores[p.folder].exists(p.path)]
        if todo and known is None:  # the slow first look, while nobody waits for it
            known = {}
            with self._uow.read() as uow:
                uow.pictures.used_openly(known)
        for i in range(0, len(todo), BATCH):
            if self._locks.key_if_open() is None:
                break  # locked meanwhile: the key is not kept in use; the next unlock goes on
            with self._moving:
                self._encrypt_batch(key, todo[i : i + BATCH], known, stamps)

    def stamps(self) -> dict[str, Stamp]:
        """Which data each folder is, to be taken before looking at what may be removed."""
        return {folder: store.stamp() for folder, store in self._stores.items()}

    def _encrypt_batch(
        self,
        key: bytes,
        pictures: list[Picture],
        known: dict[str, set[Picture]] | None,
        stamps: Mapping[str, Stamp],
    ) -> None:
        ready = []
        for p in pictures:
            if self._locks.key_if_open() is None:
                break  # locked meanwhile: what is written already is still finished
            store = self._stores[p.folder]
            try:
                data = store.read(p.path)
            except FileNotFoundError:
                continue  # moved meanwhile
            if not _fits(p, data):  # damaged or not ours: leave it as it is
                log.warning("a picture does not fit its name: left as it is")
                continue
            if not self._sealed_already(key, p, data):
                self._write_sealed(key, p, data)
            _checkpoint("sealed")
            ready.append(p)
        if not ready:
            return
        named = False
        with self._uow() as uow:  # nobody can save a new use while this looks and removes
            used = uow.pictures.used_openly(known)  # all that is there now
            held = self._on_the_way()
            if held.intersection(ready) - used:
                self._when_let_go()
            for p in ready:
                if p not in used | held and self._remove_open(uow, key, p, stamps):
                    named |= p.folder == "boards" and uow.boards.clear_image_mark(p.name)
                    _checkpoint("removed")
            if named:  # by a board that was deleted for good: the name says which picture it is
                uow.wipe()
                uow.commit()

    def _remove_open(
        self, uow: UnitOfWork, key: bytes, p: Picture, stamps: Mapping[str, Stamp]
    ) -> bool:
        """Remove the readable form, if the encrypted one is there to be read beside it, in the
        same data, under the key of that data's lock."""
        with self._stores[p.folder].held(stamps[p.folder]) as files:
            try:
                if not files.same() or not self._locks.fits(uow, key):
                    return False
                if not _fits(p, self._unseal(key, p, files)):
                    return False
            except (OSError, LockedError, ValueError):
                log.warning("a picture stays readable: its encrypted form is not there")
                return False
            return files.delete(p.path)

    def _sealed_already(self, key: bytes, p: Picture, data: bytes) -> bool:
        try:
            return self._unseal(key, p) == data
        except (OSError, LockedError, ValueError):
            return False

    def _reopen(self, key: bytes, pictures: Iterable[Picture]) -> None:
        """Put those back in the open that are only there encrypted."""
        stamps = self.stamps()
        for p in sorted(pictures):
            store = self._stores[p.folder]
            sealed = self._sealed_path(p.folder, self._hidden(key, p))
            if not store.exists(sealed):
                continue
            with self._moving, store.held(stamps[p.folder]) as files:
                try:
                    if not store.exists(p.path):
                        was = store.modified(sealed)
                        data = self._unseal(key, p, files)
                        if not files.same():
                            return  # nothing of the old data is written into the new
                        store.write_checked(p.path, data)
                        if was is not None:
                            store.set_modified(p.path, was)
                        _checkpoint("reopened")
                    if _fits(p, files.read(p.path)):
                        files.delete(sealed)
                except (FileNotFoundError, LockedError):
                    log.warning("a picture could not be put back in the open", exc_info=True)

    # --------------------------------------------------------------- for "Free up space"
    @property
    def moving(self) -> threading.Lock:
        """Whoever removes a file holds this, taken before the database."""
        return self._moving

    def mentioned(self, uow: UnitOfWork, key: bytes | None) -> set[str]:
        """Every stored name that stands anywhere: in any table, in a locked note (needs the lock
        open), and in a board's words or earlier versions, which the tables hold packed."""
        found = uow.pictures.mentioned()
        if key is not None:
            # a text that cannot be read raises: then it is not known, so nothing goes
            for label, sealed in uow.pictures.sealed_notes():
                found |= names_in(self._locks.crypto.open(key, label, sealed))
        for _board, text in self.boards.texts(uow, key):
            found |= names_in(text)
        return found

    def hidden(self, key: bytes, p: Picture) -> str:
        return self._hidden(key, p)

    def listing(self, folder: str) -> Iterator[tuple[str, int, float]]:
        return self._stores[folder].listing()

    def is_recent(self, when: float) -> bool:
        return time.time() - when < ARRIVING_FOR

    def _forms(self, key: bytes | None, folder: str, name: str, sealed: bool) -> list[str]:
        """Where one file can lie; for an encrypted one ``name`` is its hidden name."""
        if sealed:
            return [self._sealed_path(folder, name)]
        p = Picture(folder, name)
        twin = [] if key is None else [self._sealed_path(folder, self._hidden(key, p))]
        return [*twin, p.path]

    def stored(
        self, key: bytes | None, folder: str, name: str, sealed: bool
    ) -> tuple[int, float] | None:
        """(bytes of all its forms, when last added or taken out); None when it is not there."""
        store = self._stores[folder]
        found = [f for r in self._forms(key, folder, name, sealed) if (f := store.size(r))]
        return (sum(f[0] for f in found), max(f[1] for f in found)) if found else None

    def delete_forms(
        self, key: bytes | None, folder: str, name: str, sealed: bool, stamp: Stamp
    ) -> bool:
        """Remove a file that was looked at, at ``stamp`` or later; whether anything went. Needs
        ``moving``."""
        assert self._moving.locked()
        store = self._stores[folder]
        with store.held(stamp) as files:
            forms = self._forms(key, folder, name, sealed)
            went = [files.delete(r) for r in forms if store.size(r)]
        if not sealed:
            with self._state:
                self._arriving.pop(Picture(folder, name), None)
        return any(went)

    # ------------------------------------------------------------------------ for good
    def remove(self, p: Picture, owner: str) -> list[str]:
        """Delete a picture for good, when nothing uses it but the history of ``owner``, the note or
        board it was marked up in (404 when that is not there or never had it). Returns what else
        uses it; then nothing is removed."""
        key = self._locks.key_if_open()
        store = self._stores[p.folder]
        stamp = store.stamp()
        with self._moving, self._uow() as uow:  # nobody can upload or save a new use meanwhile
            if key is None and uow.pictures.anything_locked():
                raise LockedError("unlock first: a locked note or board may be using this picture")
            hidden = None if key is None else self._hidden(key, p)
            names = [p.name, *([f"{hidden}.png"] if hidden else [])]
            # as somebody may have typed it: the address still works
            stem, _, ending = p.name.partition(".")
            names += [
                f"{stem}\\.{ending}",
                f"{stem.upper()}.{ending}",
                f"{stem.upper()}.{ending.upper()}",
            ]
            locked_text: set[str] = set()  # labels of locked texts that show it
            if key is not None:
                for label, sealed in uow.pictures.sealed_notes():
                    # a text that cannot be read raises: then it is not known, so nothing goes
                    if p in pictures_in(self._locks.crypto.open(key, label, sealed)):
                        locked_text.add(label)
            had = (
                p in self._had.get(owner, ())
                or any(u.owner == owner for u in self._arriving.get(p, {}).values())
                or any(x.split("@")[0] == f"note:{owner}" for x in locked_text)
                or uow.pictures.had(p, names, owner)
            )
            if not uow.pictures.owner_exists(p.folder, owner) or not had:
                raise NotFoundError("picture of this note or board", owner)
            used = uow.pictures.uses(names, owner)
            for label in locked_text:
                if label.startswith(f"note:{owner}@"):
                    continue
                used.add("this note" if label == f"note:{owner}" else "a locked note")
            for board_id, text in self.boards.texts(uow, key):
                if board_id != owner and (
                    any(n in text for n in names) or not set(names).isdisjoint(names_in(text))
                ):
                    used.add("a board (its words or an earlier version)")
            if self._just_added(p, key, owner):
                used.add(JUST_ADDED)
            if used:
                return sorted(used)
            with store.held(stamp) as files:
                if not files.same():
                    raise ConflictError(RESTORED)
                if hidden:
                    files.delete(self._sealed_path(p.folder, hidden))
                files.delete(p.path)
            if p.folder == "boards":
                uow.boards.clear_image_mark(p.name)
            uow.picture_text.forget([p])  # the words read from it
            uow.audit.record("picture", owner, "remove_picture")
            uow.wipe()
            uow.commit()
            with self._state:
                self._arriving.pop(p, None)
        return []

    # -------------------------------------------------------------------------------- when
    def follow(self, opened: set[Picture], closed: set[Picture]) -> None:
        """After a save: the pictures in it. The save is done, so a failure here is only logged;
        the next unlock tries again."""
        self.arrived(opened)
        key = self._locks.key_if_open()
        if key is None:
            return
        try:
            self._reopen(key, opened)
            now = time.monotonic()
            todo = {
                p
                for p in closed - opened
                if now - self._shared.get(p, -SHARED_FOR) >= SHARED_FOR
                and self._stores[p.folder].exists(p.path)
            }
            if todo:
                known: dict[str, set[Picture]] = {}
                with self._uow.read() as uow:
                    used = todo & uow.pictures.used_openly(known)
                self._shared.update(dict.fromkeys(used, now))
                todo -= used
                self._encrypt(key, todo, known)
        except Exception:
            log.warning("pictures did not follow a save; trying again later", exc_info=True)

    def still_open(self, note_id: str | None = None, board_id: str | None = None) -> int:
        """How many pictures of a locked note or board stay readable: something open uses them."""
        key = self._locks.key_if_open()
        if key is None:
            return 0
        with self._uow.read() as uow:
            mine = self._of_notes(uow, key, note_id) if note_id else set()
            if board_id:
                mine |= self.boards.pictures(uow, board_id)
            held = self._on_the_way() & mine
            if held:  # kept open for the hour only: not "used in things that are not locked"
                mine -= held - uow.pictures.used_openly()
        return sum(self._stores[p.folder].exists(p.path) for p in mine)

    def has_any(self) -> bool:
        return any(s.any_in(f"{name}/locked") for name, s in self._stores.items())

    def _of_notes(self, uow: UnitOfWork, key: bytes, note_id: str | None = None) -> set[Picture]:
        found: set[Picture] = set()
        for label, sealed in uow.pictures.sealed_notes(note_id):
            try:
                found |= pictures_in(self._locks.crypto.open(key, label, sealed))
            except LockedError:  # its pictures are then used by nothing we know: left as they are
                log.warning("a locked text could not be read while looking for its pictures")
        return found

    def everything(self) -> None:
        """All pictures of all locked things. The first time, what an older version had locked: only
        after a backup."""
        key = self._locks.key_if_open()
        if key is None:
            return
        with self._uow.read() as uow:
            first = not uow.pictures.everything_done()
            locked = uow.pictures.locked_boards()
            closed = self._of_notes(uow, key)
            for board_id in locked:
                closed |= self.boards.pictures(uow, board_id)
            known: dict[str, set[Picture]] = {}
            opened = uow.pictures.used_openly(known)
            wrong = [b for b in locked if self.boards.has_open_names(uow, b)]
            wrong += uow.pictures.boards_with_sealed_names()
        todo = {p for p in closed - opened if self._stores[p.folder].exists(p.path)}
        if first and (todo or wrong):
            self.backup()
            _checkpoint("backup")
        if wrong:
            with self._uow() as uow:
                for board_id in wrong:
                    self.boards.store_pictures_again(uow, board_id)
                uow.wipe()  # a name says which picture it is
                uow.commit()
        self._reopen(key, opened)
        self._encrypt(key, todo, known)
        done = sum(not self._stores[p.folder].exists(p.path) for p in todo)
        if first and self._locks.key_if_open() is not None:
            with self._uow() as uow:
                uow.audit.record("lock", "lock", PICTURES_DONE, details={"count": done})
                uow.commit()
            self.encrypted_once = done
        if done:
            log.info("encrypted %s picture(s) of locked notes and boards", done)

    def start(self) -> None:
        """``everything`` in the background. Never waits, never raises; asked again while it runs,
        it runs once more."""
        with self._state:
            if self._locks.key_if_open() is None:
                return
            if self.running:
                self._again = True
                return
            self.running = True
            threading.Thread(target=self._run, name="ppos-pictures", daemon=True).start()

    def _run(self) -> None:
        while True:
            try:
                self.write_later(self.titles)
                self.write_later(self.words)  # before the backup that ``everything`` may make
                self.write_later(self.everything)
            except LockedError:
                if self._locks.key_if_open() is not None:  # closed meanwhile: no fault
                    log.warning("pictures of locked things: one could not be read", exc_info=True)
            except Exception:
                log.warning("pictures of locked things: trying again later", exc_info=True)
            with self._state:
                if not self._again:
                    self.running = False
                    return
                self._again = False


def _fits(p: Picture, data: bytes) -> bool:
    return hashlib.sha256(data).hexdigest() == p.name.split(".")[0]
