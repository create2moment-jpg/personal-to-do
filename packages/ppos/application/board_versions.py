"""Earlier versions of a board (B-158): kept by themselves when it is worth it and by name when
asked, looked at, opened as a new board, and removed only when asked. Bringing one back is an
ordinary change made by the editor, so Undo and other windows know it.

A version is the whole board, compressed: one can be read, encrypted or removed without the others.
It is written in the transaction of the change it was kept for."""

from __future__ import annotations

import logging
import zlib
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from functools import partial
from typing import Any, Protocol

from ppos.application.locking import LockService
from ppos.application.pictures import LockedPictures
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.board_versions import (
    BoardVersion,
    as_stored,
    is_large_deletion,
    pack_items,
    picture_names,
    unpack_items,
    version_name,
    what_changed,
    worth_keeping,
)
from ppos.domain.boards import Board, BoardItem
from ppos.domain.pictures import on_board
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import LockedError, NotFoundError, ValidationError

log = logging.getLogger("ppos.boards")


class Boards(Protocol):
    """What this needs of the board service."""

    on_change: Callable[[str], None]

    def open_in(self, uow: UnitOfWork, board_id: str) -> tuple[Board, list[BoardItem]]: ...
    def refs_in(
        self, uow: UnitOfWork, items: Sequence[Mapping[str, Any]]
    ) -> dict[str, dict[str, Any]]: ...
    def add_in(self, uow: UnitOfWork, board: Board, items: Sequence[BoardItem]) -> None: ...


@dataclass(frozen=True)
class VersionView:
    version: BoardVersion
    items: list[dict[str, Any]]
    refs: dict[str, dict[str, Any]]  # the cards, as their tasks and notes are now


@dataclass(frozen=True)
class VersionSpace:
    count: int
    bytes: int
    old_count: int = 0  # without a name and older than what was asked about
    old_bytes: int = 0
    old_locked: int = 0  # more of them, on locked boards while the lock is closed


class BoardVersions:
    def __init__(
        self,
        boards: Boards,
        uow: UnitOfWorkFactory,
        clock: Clock,
        locks: LockService | None,
        pictures: LockedPictures | None,
    ) -> None:
        self._boards = boards
        self._uow = uow
        self._clock = clock
        self._locks = locks
        self._pictures = pictures

    # ------------------------------------------------------------------------ open and sealed
    def _lock(self) -> LockService:
        if self._locks is None:
            raise LockedError("locking is not available")
        return self._locks

    @staticmethod
    def _label(v: BoardVersion) -> str:
        return f"board-version:{v.board_id}:{v.number}"

    def _opened(self, v: BoardVersion) -> BoardVersion:
        if not v.sealed:
            return v
        lock, label = self._lock(), self._label(v)
        content = v.content and lock.crypto.open_bytes(lock.key(), label, v.content)
        return replace(v, sealed=False, content=content, **self._turned(v, lock.open))

    def content(self, uow: UnitOfWork, board_id: str, number: int, key: bytes | None) -> str | None:
        """What a version holds, as text; None when it cannot be brought back (damaged, gone)."""
        v = uow.board_versions.get(board_id, number)
        if v is None:
            return None
        data = v.content
        try:
            if v.sealed:
                if key is None:
                    raise LockedError("unlock first: an earlier version of a board is encrypted")
                data = self._lock().crypto.open_bytes(key, self._label(v), data)
            return zlib.decompress(data).decode("utf-8", "replace")
        except LockedError:
            if key is None:
                raise
        except (ValueError, zlib.error):
            pass
        log.warning("an earlier version of a board could not be read")
        return None

    def _sealed(self, uow: UnitOfWork, v: BoardVersion) -> BoardVersion:
        lock, label = self._lock(), self._label(v)
        content = lock.seal_bytes(label, v.content, uow)
        words = self._turned(v, partial(lock.seal, uow=uow))
        return replace(v, sealed=True, content=content, **words)

    def _turned(self, v: BoardVersion, turn: Callable[[str, str], str]) -> dict[str, Any]:
        words = {"name": v.name, "changes": v.changes}
        return {k: turn(f"{self._label(v)}:{k}", t) if t else "" for k, t in words.items()}

    def _hidden(self, names: set[str]) -> set[str]:
        if self._pictures is None:
            return names
        return {self._pictures.hidden_name(on_board(n)) for n in names}

    def _put(self, uow: UnitOfWork, v: BoardVersion, names: set[str], locked: bool) -> None:
        """Store a readable version the way its board is stored (``names``: its pictures)."""
        if locked:
            uow.board_versions.put(self._sealed(uow, v), self._hidden(names))
        else:
            uow.board_versions.put(v, names)

    def _put_words(self, uow: UnitOfWork, v: BoardVersion, sealed: bool) -> None:
        words = self._turned(v, partial(self._lock().seal, uow=uow)) if sealed else {}
        uow.board_versions.put_words(replace(v, **words))

    def _items(self, uow: UnitOfWork, board_id: str, number: int) -> list[dict[str, Any]] | None:
        """What is in a version, or None when it is gone or damaged."""
        v = uow.board_versions.get(board_id, number)
        if v is None:
            return None
        try:
            return unpack_items(self._opened(v).content)
        except (LockedError, ValueError, zlib.error):
            if v.sealed:
                self._lock().key()  # closed is not damaged
            log.warning("an earlier version of a board could not be read")
            return None

    def _board(self, uow: UnitOfWork, board_id: str) -> Board:
        """The board, when its versions may be read."""
        board = uow.boards.get(board_id)
        if board is None:
            raise NotFoundError("board", board_id)
        if board.locked:
            self._lock().key()  # also when there is no version
        return board

    # --------------------------------------------------------------------------------- keeping
    def before_change(
        self,
        uow: UnitOfWork,
        board: Board,
        items: Sequence[BoardItem],
        asked: str | None = None,
        deleted: int = 0,
    ) -> None:
        """Called in the transaction of a change, before it, with the readable items as they are.
        Ordinary saves cost one look at the newest version. The change goes on when a version
        cannot be kept, but not on a full disk."""
        if items:
            self._try(uow, lambda: self._before_change(uow, board, items, asked, deleted))

    @staticmethod
    def _try(uow: UnitOfWork, keep: Callable[[], object]) -> None:
        failed = uow.optional(keep)
        if failed is not None:  # its text may hold words of the board
            log.warning("an earlier version of a board was not kept (%s)", type(failed).__name__)

    def _before_change(
        self,
        uow: UnitOfWork,
        board: Board,
        items: Sequence[BoardItem],
        asked: str | None,
        deleted: int,
    ) -> None:
        last = uow.board_versions.last(board.id)
        if last is not None and last.board_version == board.version:
            return  # kept already, exactly like this
        now = self._clock.now()
        reason = worth_keeping(
            now,
            max(i.updated_at for i in items),
            last.made_at if last else board.created_at,
            last.reason if last else None,
            asked,
            is_large_deletion(deleted, len(items)),
        )
        if reason:
            self._add(uow, board, items, reason, last)

    def _add(
        self,
        uow: UnitOfWork,
        board: Board,
        items: Sequence[BoardItem],
        reason: str,
        last: BoardVersion | None,
        name: str = "",
    ) -> BoardVersion:
        stored = as_stored(items)
        before = self._items(uow, board.id, last.number) if last else None
        if before == stored and last is not None and not name:
            return last  # it was locked or renamed since, nothing else
        v = BoardVersion(
            board.id,
            (last.number if last else 0) + 1,
            self._clock.now(),
            reason,
            len(items),
            board.version,
            name,
            what_changed(before, stored) if before is not None else "",
            content=pack_items(items),
        )
        self._put(uow, v, picture_names(stored), board.locked)
        return v

    def keep_import(self, uow: UnitOfWork, board: Board, items: Sequence[BoardItem]) -> None:
        self._try(uow, lambda: self._add(uow, board, items, "import", None))

    def keep_before_restore(self, board_id: str) -> None:
        """The board as it is now, before the editor brings back a version: that one must not go on
        when this fails, so here an error is one."""
        with self._uow() as uow:
            board, items = self._boards.open_in(uow, board_id)
            last = uow.board_versions.last(board_id)
            if not items or (
                last is not None
                and last.board_version == board.version
                and self._items(uow, board_id, last.number) is not None
            ):
                return
            self._add(uow, board, items, "restore", last)
            uow.commit()

    def keep(self, board_id: str, name: str) -> BoardVersion:
        """The board as it is now, under a name."""
        name = version_name(name)
        if not name:
            raise ValidationError("give the version a name")
        with self._uow() as uow:
            board, items = self._boards.open_in(uow, board_id)
            if not items:
                raise ValidationError("this board is empty: there is nothing to keep yet")
            last = uow.board_versions.last(board_id)
            if last is not None and last.board_version == board.version and not last.name:
                v = replace(self._opened(last), name=name)  # it has this one already
                self._put_words(uow, v, last.sealed)
            else:
                v = self._add(uow, board, items, "named", last, name)
            uow.commit()
        return v

    def rename(self, board_id: str, number: int, name: str) -> BoardVersion:
        """Another name; without one it is like those the app kept by itself."""
        name = version_name(name)
        with self._uow() as uow:
            self._board(uow, board_id)
            stored = self._found(uow, board_id, number)
            v = replace(self._opened(stored), name=name)
            self._put_words(uow, v, stored.sealed)
            uow.commit()
        return v

    # --------------------------------------------------------------------------------- looking
    @staticmethod
    def _found(uow: UnitOfWork, board_id: str, number: int) -> BoardVersion:
        v = uow.board_versions.get(board_id, number)
        if v is None:
            raise NotFoundError("version", f"{board_id}@{number}")
        return v

    def all(self, board_id: str) -> list[BoardVersion]:
        """Newest first, without what is in them."""
        with self._uow.read() as uow:
            self._board(uow, board_id)
            return [self._opened(v) for v in uow.board_versions.all(board_id)]

    def get(self, board_id: str, number: int) -> VersionView:
        with self._uow.read() as uow:
            self._board(uow, board_id)
            v = self._opened(self._found(uow, board_id, number))
            items = self._items(uow, board_id, number)
            if items is None:
                raise ValidationError("this version is damaged and cannot be shown")
            return VersionView(v, items, self._boards.refs_in(uow, items))

    def open_as_board(self, board_id: str, number: int) -> Board:
        """A new board with what is in this version; a locked board's is locked from the start."""
        now = self._clock.now()
        with self._uow() as uow:
            source = self._board(uow, board_id)
            self._found(uow, board_id, number)
            rows = self._items(uow, board_id, number)
            if rows is None:
                raise ValidationError("this version is damaged and cannot be opened")
            title, n = f"{source.title[:175]} (earlier version)", 1
            while uow.boards.title_taken(title, ""):
                n += 1
                title = f"{source.title[:175]} (earlier version {n})"
            board = Board(new_id(), title, now, now, source.emoji, locked=source.locked)
            items = [
                BoardItem(board_id=board.id, created_at=now, updated_at=now, **r) for r in rows
            ]
            self._boards.add_in(uow, board, items)
            uow.audit.record(
                "board", board.id, "create", details={"template": "version", "of": board_id}
            )
            if board.locked:
                uow.audit.record("board", board.id, "lock")
            uow.commit()
        self._boards.on_change(board.id)
        return board

    # ---------------------------------------------------------------------- lock, and pictures
    def relock(self, uow: UnitOfWork, board: Board) -> None:
        """The board was locked or its lock removed: its versions follow, the older ones too."""
        kept = uow.board_versions.pictures(board.id)
        for head in uow.board_versions.all(board.id):
            if head.sealed == board.locked:
                continue
            stored = self._found(uow, board.id, head.number)
            names = kept.get(head.number, set())
            if board.locked:
                uow.pictures.closed.update(map(on_board, names))
                self._put(uow, stored, names, True)
                continue
            if names:
                names = picture_names(self._items(uow, board.id, head.number) or [])
            try:
                self._put(uow, self._opened(stored), names, False)
            except LockedError:
                self._lock().key()
                # damaged: it stays as it is, and must not keep the board locked for ever
                log.warning("an earlier version of a board could not be decrypted")

    def pictures(self, uow: UnitOfWork, board_id: str, known: set[str]) -> set[str]:
        """The real names of all pictures in the versions. ``known``: those on the board itself, so
        that a version is only decrypted for one that is nowhere else."""
        kept = uow.board_versions.pictures(board_id)
        if not kept:
            return set()
        sealed = {v.number for v in uow.board_versions.all(board_id) if v.sealed}
        found: set[str] = set()
        seen = dict(zip(map(self._hidden_one, known), known, strict=True)) if sealed else {}
        for number, names in kept.items():
            if number not in sealed:
                found |= names
                continue
            if not names <= seen.keys():
                real = picture_names(self._items(uow, board_id, number) or [])
                seen |= {self._hidden_one(n): n for n in real}
            found |= {seen[n] for n in names if n in seen}
        return found

    def _hidden_one(self, name: str) -> str:
        return next(iter(self._hidden({name})))

    # ----------------------------------------------------------------------------------- space
    def space(self, before: datetime | None = None) -> VersionSpace:
        with self._uow.read() as uow:
            count, size = uow.board_versions.sizes()
            old = uow.board_versions.unnamed_before(before) if before else []
        mine = [o for o in old if self._may_remove(o[2])]
        return VersionSpace(count, size, len(mine), sum(o[3] for o in mine), len(old) - len(mine))

    def _may_remove(self, sealed: bool) -> bool:
        """Removing what is locked needs the password too."""
        return not sealed or (self._locks is not None and self._locks.key_if_open() is not None)

    def remove_unnamed(self, before: datetime) -> int:
        """Only ever because the person asked. Those with a name stay."""
        done: dict[str, set[int]] = {}
        with self._uow() as uow:
            for board_id, number, sealed, _ in uow.board_versions.unnamed_before(before):
                if self._may_remove(sealed):
                    done.setdefault(board_id, set()).add(number)
            for board_id, numbers in done.items():
                kept = uow.board_versions.pictures(board_id)
                names = set().union(*(kept.get(n, set()) for n in numbers))
                uow.boards.mark_images(names, self._clock.now())
                order = [v.number for v in reversed(uow.board_versions.all(board_id))]
                for n in numbers:
                    uow.board_versions.remove(board_id, n)
                self._compare_again(uow, board_id, order, numbers)
                uow.audit.record(
                    "board", board_id, "remove_versions", details={"count": len(numbers)}
                )
            if done:
                uow.wipe()
            uow.commit()
        return sum(map(len, done.values()))

    def _compare_again(
        self, uow: UnitOfWork, board_id: str, order: Sequence[int], removed: set[int]
    ) -> None:
        """What changed is said against the version before, which may be another one now."""
        before: int | None = None
        for at, number in enumerate(order):
            if number in removed:
                continue
            if at and order[at - 1] in removed:
                then = self._items(uow, board_id, before) if before is not None else None
                now = self._items(uow, board_id, number)
                stored = self._found(uow, board_id, number)
                if now is not None:
                    text = what_changed(then, now) if then is not None else ""
                    v = replace(self._opened(stored), changes=text)
                    self._put_words(uow, v, stored.sealed)
            before = number
