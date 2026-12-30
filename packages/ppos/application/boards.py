"""Whiteboards: create from templates, load with live card data, save batched changes."""

from __future__ import annotations

import hashlib
import json
import logging
import threading
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, timezone
from functools import partial
from typing import Any, Protocol

from ppos.application.bases import refuse_stale
from ppos.application.board_versions import BoardVersions
from ppos.application.kept_links import name_taken, something_locked
from ppos.application.kept_links import purged as links_gone
from ppos.application.locking import LockService
from ppos.application.pictures import LockedPictures
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.application.tasks import TaskService
from ppos.domain.board_home import sketch
from ppos.domain.boards import (
    IMAGE_NAME,
    MADE_NOTE,
    MAX_IMAGE,
    MAX_ITEMS,
    MIME,
    POINT,
    SEALABLE_KINDS,
    SEALED_STYLE,
    TEMPLATES,
    Board,
    BoardItem,
    board_title,
    check_style,
    filled,
    image_ext,
)
from ppos.domain.locks import SEALED_PREFIX
from ppos.domain.notes import EntityType
from ppos.domain.pictures import SEALED_PICTURE, Picture, on_board
from ppos.domain.text_format import words_only
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, LockedError, NotFoundError, ValidationError

log = logging.getLogger("ppos.boards")


def _checkpoint(step: str) -> None:
    """A boundary between two steps. Tests stop the process here."""


class FileStore(Protocol):
    folder: str

    def save(self, sha256: str, ext: str, data: bytes) -> str: ...
    def read(self, rel: str) -> bytes: ...


ITEM_FIELDS = (
    "kind",
    "x",
    "y",
    "w",
    "h",
    "z",
    "text",
    "color",
    "style",
    "ref_type",
    "ref_id",
    "from_id",
    "to_id",
)


# How two editors' changes to the same item are merged (a field-level three-way merge)
# ----------------------------------------------------------------------------------
# A client sends, for each changed item, only the fields it changed (``x``, ``text`` ...), the
# revision it last saw (``base``) and the values those fields had then (``base_values``).
# For every changed field the server compares three values: *base* (what the client saw),
# *current* (what is stored now) and *new* (what the client wants):
#   current == new   -> nothing to do (both sides made the same edit)
#   current == base  -> nobody else touched the field: apply
#   otherwise        -> somebody else changed it too:
#       * content fields (text, kind, links): a conflict on that item; the server answers 409
#         with the current item, nothing of this request is saved, and the client keeps the
#         user's text (a copy next to the item) instead of discarding it;
#       * position, size and stacking (x, y, w, h, z) and colour: the last writer wins;
#       * ``style`` is merged key by key (pinned, resolved, shape ...); the ``votes`` count is
#         merged as a delta (current + (new - base)), so two people's votes add up.
# Without ``base_values`` (older clients) a content edit on a stale revision is a conflict.
# An undo/redo patch may carry ``expect``: the values the step started from. On a stale item a
# field is applied only while the stored value still equals it (style: key by key), so undoing in
# a tab that has not seen another tab's move or colour never reverts it. The exception is text a
# step puts back (whatever its length, when it differs from what is stored): that is merged like a
# normal edit, so a clash with another tab's text becomes a conflict copy and never a silent drop.
# A delete may carry the revision the editor last saw (``delete_bases``). If the item was saved
# after that, the delete is refused and the current item is returned in ``kept`` (with the arrows
# and comments that would have gone with it); nothing is wiped without the editor knowing.
# A current client always sends ``delete_bases`` (possibly with fewer ids than ``deletes``): an
# existing item without a base there is kept too, because that editor cannot have seen its
# current revision. Only a request with no ``delete_bases`` at all (API scripts, old clients)
# deletes unconditionally.
# A patch with ``base`` for an item that no longer exists is reported in ``gone`` (deleted in
# another tab): it is never re-created behind the user's back; the client offers to restore it.
CONTENT_FIELDS = frozenset({"kind", "text", "ref_type", "ref_id", "from_id", "to_id"})


def _join_notes(theirs: object, mine: object) -> object:
    """Speaker notes that two editors changed at once: one after the other (cleared notes give way
    to written ones)."""
    if not isinstance(theirs, str) or not theirs.strip():
        return mine
    if not isinstance(mine, str) or not mine.strip() or mine in theirs:
        return theirs
    return mine if theirs in mine else f"{theirs}\n\n{mine}"


def merge_style(
    base: Mapping[str, Any], current: Mapping[str, Any], new: Mapping[str, Any]
) -> dict[str, Any]:
    """Key-wise three-way merge of an item's style map (votes merge as a delta)."""
    out = dict(current)
    for key in set(base) | set(new):
        b, n = base.get(key), new.get(key)
        if b == n:
            continue  # this side did not touch the key
        if key == "votes" and all(
            isinstance(v, (int, float)) for v in (b or 0, n or 0, out.get(key) or 0)
        ):
            total = max(0, int((out.get(key) or 0) + (n or 0) - (b or 0)))
            if total:
                out[key] = total
            else:
                out.pop(key, None)
        elif key == "notes" and out.get(key) not in (b, n):
            both = _join_notes(out.get(key), n)  # written in two places: neither is dropped
            if both:
                out[key] = both
        elif n is None:
            out.pop(key, None)
        else:
            out[key] = n
    return out


def _table(text: str) -> list[list[str]]:
    rows = [r.rstrip("\r").split("\t") for r in text.split("\n")]
    cols = max(1, *(len(r) for r in rows))
    return [r + [""] * (cols - len(r)) for r in rows]


def merge_table_text(base: str, current: str, new: str) -> str | None:
    """Cell-wise three-way merge of a table's text (rows by newline, cells by tab).

    Two editors changing *different cells* both keep their cell. The same cell changed on both
    sides to different values, or a different number of rows/columns on either side, returns
    None (a real conflict: the client keeps the user's version in a copy)."""
    b, c, n = _table(base), _table(current), _table(new)
    if not (len(b) == len(c) == len(n) and len(b[0]) == len(c[0]) == len(n[0])):
        return None
    rows: list[str] = []
    for br, cr, nr in zip(b, c, n, strict=True):
        cells: list[str] = []
        for bc, cc, nc in zip(br, cr, nr, strict=True):
            if nc in (bc, cc):
                cells.append(cc)
            elif cc == bc:
                cells.append(nc)
            else:
                return None
        rows.append("\t".join(cells))
    return "\n".join(rows)


def apply_expect(
    current: BoardItem,
    values: Mapping[str, Any],
    base_values: Mapping[str, Any] | None,
    expect: Mapping[str, Any],
) -> dict[str, Any]:
    """Drop the changed fields whose stored value is no longer what an undo/redo step expected."""
    out = dict(values)
    for k, want in expect.items():
        if k not in out:
            continue
        if k == "style":
            if not isinstance(want, Mapping) or not isinstance(out[k], Mapping):
                continue
            new = dict(out[k])
            base = base_values.get("style") if base_values else None
            base = dict(base) if isinstance(base, Mapping) else {}
            for key, expected in want.items():
                if current.style.get(key) != expected:  # changed elsewhere since the step
                    if key in base:
                        new[key] = base[key]
                    else:
                        new.pop(key, None)
            out[k] = new
        elif getattr(current, k, None) != want:
            if k == "text" and isinstance(out[k], str) and isinstance(want, str):
                # a redo (or an undo) that puts text back, longer or shorter than what it found:
                # that text is the user's work. Keep it so the three-way merge turns a clash into
                # a conflict copy, never a drop.
                continue
            out.pop(k)
    return out


def merge_fields(
    current: BoardItem, values: Mapping[str, Any], base_values: Mapping[str, Any] | None
) -> tuple[dict[str, Any], list[str]]:
    """Three-way merge of ``values`` onto ``current``: (fields to set, conflicting fields)."""
    out: dict[str, Any] = {}
    clash: list[str] = []
    for k, new in values.items():
        cur = getattr(current, k)
        if cur == new:
            continue
        if base_values is None or k not in base_values:
            # base unknown: content must not be overwritten blindly, the rest is last-writer-wins
            if k in CONTENT_FIELDS:
                clash.append(k)
            else:
                out[k] = new
            continue
        base = base_values[k]
        if k == "style" and isinstance(new, Mapping) and isinstance(base, Mapping):
            merged_style = merge_style(base, cur, new)
            notes = merged_style.get("notes")
            if isinstance(notes, str) and len(notes) > SEALED_STYLE["notes"]:
                clash.append(k)  # too long to join: the editor keeps its own in a copy
            else:
                out[k] = merged_style
        elif cur == base or k not in CONTENT_FIELDS:
            out[k] = new
        elif (
            k == "text"
            and current.kind == "table"
            and all(
                isinstance(v, str) and not v.startswith(SEALED_PREFIX) for v in (base, cur, new)
            )
            and (merged := merge_table_text(base, cur, new)) is not None
        ):
            out[k] = merged  # different cells of one table: both edits stay
        else:
            clash.append(k)
    return out, clash


class BoardConflictError(ConflictError):
    """A save would overwrite changes made elsewhere (another tab); carries the current items."""

    def __init__(self, conflicts: list[dict[str, Any]]) -> None:
        super().__init__("this board changed elsewhere — the items were refreshed")
        self.conflicts = conflicts


@dataclass
class SaveResult:
    version: int
    base_version: int = (
        0  # the board's version before this save (a client that saw it saw everything)
    )
    revisions: dict[str, str] = field(default_factory=dict)  # saved item id -> its new revision
    dropped: list[str] = field(default_factory=list)  # ignored: gone elsewhere or dangling
    rejected: list[dict[str, str]] = field(default_factory=list)  # invalid items: {id, reason}
    gone: list[str] = field(
        default_factory=list
    )  # edited here but deleted elsewhere (not re-created)
    skipped: list[str] = field(
        default_factory=list
    )  # undo/redo patches of which a part was left alone (another tab changed that field since)
    merged: list[dict[str, Any]] = field(
        default_factory=list
    )  # items whose stored state includes other edits
    kept: list[dict[str, Any]] = field(
        default_factory=list
    )  # deletes refused: the item was saved elsewhere after the editor last saw it


def _same_instant(a: datetime, b: Any) -> bool:
    try:
        return a == datetime.fromisoformat(str(b))
    except ValueError:
        return False


@dataclass
class BoardView:
    board: Board
    items: list[BoardItem]
    refs: dict[str, dict[str, Any]]  # "task:<id>" -> live title/status, for cards


MAX_KEPT_SKETCHES = 500


def _record_edit(uow: UnitOfWork, board_id: str) -> None:
    """That something on the board was changed, for "Activity by week" (B-179): a board itself
    keeps only its last change. Not every save: at most one in ten minutes."""
    since = datetime.now(timezone.utc) - timedelta(minutes=10)  # the log keeps the real time
    if not uow.audit.recorded_after("board", board_id, "edit", since):
        uow.audit.record("board", board_id, "edit")


class BoardService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        clock: Clock,
        tasks: TaskService,
        files: FileStore | None = None,
        locks: LockService | None = None,
        pictures: LockedPictures | None = None,
    ) -> None:
        self._sketches: dict[str, tuple[tuple[int, datetime], list[dict[str, Any]]]] = {}
        self._sketch_lock = threading.Lock()  # keeping a picture and dropping it, one at a time
        self._uow = uow
        self._clock = clock
        self._tasks = tasks
        self._files = files
        self._locks = locks
        self._pictures = pictures
        if pictures is not None:
            pictures.boards = self
        # told after a board's words changed (saved, imported, restored, unlocked); must be quick
        self.on_change: Callable[[str], None] = lambda board_id: None
        # links in notes follow a rename, in its transaction; says how many could not
        self.on_retitle: Callable[[UnitOfWork, Board, str], None] = lambda *_: None
        self.versions = BoardVersions(self, uow, clock, locks, pictures)

    # ---------------------------------------------------------------- locking
    def _lock_service(self) -> LockService:
        if self._locks is None:
            raise LockedError("locking is not available")
        return self._locks

    def _items(self, uow: UnitOfWork, board: Board) -> list[BoardItem]:
        """Items with readable text (a locked board needs the lock open)."""
        items = [self._named(board, i) for i in uow.boards.items(board.id)]
        if not board.locked:
            return items
        locks = self._lock_service()
        locks.key()  # also when it holds nothing but pictures
        return [self._sealed(board, i, locks.open) for i in items]

    @staticmethod
    def _sealed(board: Board, item: BoardItem, turn: Callable[[str, str], str]) -> BoardItem:
        """The item with its words (its text or its points, and those in its style) sealed or
        opened."""
        label = f"board:{board.id}:{item.id}"

        def stroke(own: str, text: str, unit: int) -> str:
            """Filled up with spaces inside the encryption; those sealed without are read too."""
            plain = not text.startswith(SEALED_PREFIX)
            return turn(own, filled(text, unit) if plain else text).rstrip(" ")

        changes: dict[str, Any] = {}
        if item.kind in SEALABLE_KINDS and item.text:
            if item.kind == "drawing":
                changes["text"] = stroke(f"{label}:points", item.text, POINT)
            else:
                changes["text"] = turn(label, item.text)
        words = {
            k: stroke(f"{label}:{k}", v, 1) if k == "press" else turn(f"{label}:{k}", v)
            for k in SEALED_STYLE
            if isinstance(v := item.style.get(k), str) and v
        }
        if words:
            changes["style"] = item.style | words
        return replace(item, **changes) if changes else item

    def seal_what_is_open(self) -> None:
        """What boards locked by an earlier version still hold in the clear: the points of their
        drawings. Each board in one transaction, compared before it counts, and the old text wiped.
        In the background after an unlock: does not keep the lock open, and changes neither
        revisions nor dates (an open editor notices nothing)."""
        locks = self._lock_service()
        if locks.key_if_open() is None:
            return
        with self._uow.read() as uow:
            todo = uow.boards.locked_with_open_words()
        for board_id in todo:
            key = locks.key_if_open()
            if key is None:
                return  # the next unlock goes on
            try:
                self._seal_open_words(key, board_id)
            except Exception:  # one board must not keep the others, or the pictures, open
                log.warning("a locked board stays partly readable until later", exc_info=True)

    def _seal_open_words(self, key: bytes, board_id: str) -> None:
        locks = self._lock_service()
        crypto = locks.crypto

        with self._uow() as uow:

            def seal(label: str, text: str) -> str:
                if text.startswith(SEALED_PREFIX):
                    return text
                return locks.seal(label, text, uow, key)

            board = uow.boards.get(board_id) or uow.boards.get(board_id, trashed=True)
            if board is None or not board.locked:
                return  # meanwhile
            changed: dict[str, tuple[BoardItem, BoardItem]] = {}
            for was in uow.boards.items(board_id):
                item = self._sealed(board, was, seal)
                if item != was:
                    uow.boards.upsert_item(item)
                    changed[was.id] = (was, item)
                    _checkpoint("item")

            def same(label: str, text: str) -> str:
                return crypto.open(key, label, text)

            for stored in uow.boards.items(board_id):
                if stored.id in changed:
                    was, item = changed[stored.id]
                    opened = self._sealed(board, was, same)  # with what was encrypted before
                    if stored != item or self._sealed(board, stored, same) != opened:
                        raise LockedError("an encrypted drawing could not be checked")
            uow.wipe()
            _checkpoint("wiped")
            uow.commit()
            _checkpoint("committed")
        log.info("encrypted %s drawing(s) of a board locked earlier", len(changed))

    # -- pictures: a locked board holds a name that says nothing, and the real one encrypted, under
    # a label (":picture") that no word of SEALED_STYLE has (nor ":points", that of a stroke)
    def _named(self, board: Board, i: BoardItem) -> BoardItem:
        sealed = i.style.get(SEALED_PICTURE)
        if i.kind != "image" or not isinstance(sealed, str):
            return i
        if not board.locked and self._lock_service().key_if_open() is None:
            return i  # an older version removed the lock: put right at the next unlock
        style = {k: v for k, v in i.style.items() if k != SEALED_PICTURE}
        try:
            name = self._lock_service().open(f"board:{board.id}:{i.id}:picture", sealed)
            return replace(i, text=name, style=style)
        except (LockedError, ValidationError):
            if self._lock_service().key_if_open() is None:
                raise
            return i  # damaged, or not ours: one picture must not keep the board from opening

    def _hide_name(self, uow: UnitOfWork, board: Board, i: BoardItem) -> BoardItem:
        if self._pictures is None:
            return i
        picture = on_board(i.text)
        uow.pictures.closed.add(picture)
        sealed = self._lock_service().seal(f"board:{board.id}:{i.id}:picture", i.text, uow)
        style = {**i.style, SEALED_PICTURE: sealed}
        return replace(i, text=self._pictures.hidden_name(picture), style=style)

    def pictures(self, uow: UnitOfWork, board_id: str) -> set[Picture]:
        board = self._either(uow, board_id)
        shown = (self._named(board, i) for i in uow.boards.items(board_id) if i.kind == "image")
        names = {i.text for i in shown}
        return {on_board(n) for n in names | self.versions.pictures(uow, board_id, names)}

    def texts(self, uow: UnitOfWork, key: bytes | None) -> Iterator[tuple[str, str]]:
        """(board, words) for what no table holds readably: each earlier version of each board,
        which is stored packed, and the items of locked boards. Encrypted ones need ``key``. A
        damaged version is left out: it cannot be brought back either."""
        boards = [b for trashed in (False, True) for b, _ in uow.boards.all(trashed=trashed)]
        for board in boards:
            if board.locked and key is not None:
                opened = partial(self._opened, key)
                for item in uow.boards.items(board.id):
                    item = self._sealed(board, item, opened)
                    yield board.id, json.dumps([item.text, item.style])
            for meta in uow.board_versions.all(board.id):
                content = self.versions.content(uow, board.id, meta.number, key)
                if content is not None:
                    yield board.id, content

    def _opened(self, key: bytes, label: str, text: str) -> str:
        if not text.startswith(SEALED_PREFIX):
            return text
        return self._lock_service().crypto.open(key, label, text)

    def has_open_names(self, uow: UnitOfWork, board_id: str) -> bool:
        items = uow.boards.items(board_id)
        return any(i.kind == "image" and SEALED_PICTURE not in i.style for i in items)

    def store_pictures_again(self, uow: UnitOfWork, board_id: str) -> None:
        board = self._either(uow, board_id)
        locks = self._lock_service()
        for i in uow.boards.items(board_id):
            if i.kind == "image":
                i = self._named(board, i)
                self._store(uow, board, self._sealed(board, i, locks.open) if board.locked else i)

    def _either(self, uow: UnitOfWork, board_id: str) -> Board:
        board = uow.boards.get(board_id) or uow.boards.get(board_id, trashed=True)
        if board is None:
            raise NotFoundError("board", board_id)
        return board

    def _store(self, uow: UnitOfWork, board: Board, item: BoardItem) -> None:
        if board.locked and item.kind == "image":
            item = self._hide_name(uow, board, item)
        if board.locked:
            item = self._sealed(board, item, partial(self._lock_service().seal, uow=uow))
        uow.boards.upsert_item(item)

    # -- steps of a larger transaction (the caller commits, then calls ``on_change``)
    def open_in(self, uow: UnitOfWork, board_id: str) -> tuple[Board, list[BoardItem]]:
        """A live board and its items with readable text (a locked board needs the lock open)."""
        board = self._require(uow, board_id)
        return board, self._items(uow, board)

    def save_in(
        self,
        uow: UnitOfWork,
        board: Board,
        items: Sequence[BoardItem],
        deletes: Sequence[str] = (),
    ) -> None:
        if deletes:
            uow.boards.delete_items(board.id, list(deletes))
        for item in items:
            self._store(uow, board, item)
        board.version += 1  # open editors see that the board changed and fetch it
        board.updated_at = self._clock.now()
        uow.boards.update(board)
        uow.boards.reindex(board.id)
        _record_edit(uow, board.id)

    def add_in(self, uow: UnitOfWork, board: Board, items: Sequence[BoardItem]) -> None:
        """A new board with these items."""
        uow.boards.add(board)
        name_taken(uow, f"board:{board.title}", board.id)
        for item in items:
            self._store(uow, board, item)
        uow.boards.reindex(board.id)

    def _forget_old_titles(self, uow: UnitOfWork, board: Board) -> None:
        """The history of a locked board says its present title only."""
        uow.audit.forget_titles("board", board.id, board.title)
        uow.wipe()

    def _set_locked(self, board_id: str, locked: bool) -> Board:
        self._lock_service().key()  # must be set up and open
        with self._uow() as uow:
            board = self._require(uow, board_id)
            if board.locked == locked:
                return board
            items = self._items(uow, board)  # readable text
            board.locked = locked
            for i in items:
                self._store(uow, board, i)
            self.versions.relock(uow, board)
            board.version += 1
            uow.boards.update(board)
            uow.boards.reindex(board.id)
            if locked:
                uow.boards.drop_links_name(board.id)
                something_locked(uow)
                uow.embeddings.delete_board(board.id)  # search by meaning forgets it at once
                self._forget_old_titles(uow, board)
            uow.audit.record("board", board.id, "lock" if locked else "unlock")
            uow.commit()
        self._drop_sketch(board_id)
        if not locked:
            self.on_change(board_id)
        return board

    def lock(self, board_id: str) -> Board:
        """Encrypt the board's text; it is found by its title only until unlocked."""
        return self._set_locked(board_id, True)

    def remove_lock(self, board_id: str) -> Board:
        return self._set_locked(board_id, False)

    def save_image(self, board_id: str, data: bytes) -> str:
        """Store an image for a board (content-addressed); returns its file name."""
        if self._files is None:
            raise ValidationError("image storage is not available")
        if not data or len(data) > MAX_IMAGE:
            raise ValidationError("images up to 10 MB are supported")
        ext = image_ext(data)
        with self._uow.read() as uow:
            board = self._require(uow, board_id)
        sha = hashlib.sha256(data).hexdigest()
        name = f"{sha}{ext}"
        if self._pictures is None:
            self._files.save(sha, ext, data)
        else:
            self._pictures.add(on_board(name), data, board.locked, board.id)
            if board.locked:
                return name
        with self._uow() as uow:  # a picture that was about to be removed gets a fresh grace period
            uow.boards.refresh_image_mark(name, self._clock.now())
            uow.commit()
        return name

    def image(self, name: str) -> tuple[bytes, str, bool]:
        """The picture, its type, and whether it is a locked one."""
        if self._pictures is None or not IMAGE_NAME.match(name):
            raise NotFoundError("image", name)
        data, locked = self._pictures.read(on_board(name))
        return data, MIME[name.rsplit(".", 1)[1]], locked

    def all(self) -> list[tuple[Board, int]]:
        with self._uow.read() as uow:
            return uow.boards.all()

    # ---------------------------------------------------------------- the boards home
    def sketch(self, board_id: str) -> list[dict[str, Any]]:
        """The board drawn small, made again only when it changed. Never of a locked board."""
        with self._uow.read() as uow:
            board = self._require(uow, board_id)
            if board.locked:  # whoever locked it: nothing stays in memory either
                self._drop_sketch(board_id)
                return []
            state = (board.version, board.updated_at)
            kept = self._sketches.get(board_id)
            if kept is not None and kept[0] == state:
                return kept[1]
            items = self._items(uow, board)
        drawn = sketch(items)
        # locked or changed while it was drawn: looked at again, and only then kept. A lock that
        # comes after this look drops it, since it waits for the same guard.
        with self._sketch_lock, self._uow.read() as uow:
            now = self._require(uow, board_id)
            if now.locked:
                self._sketches.pop(board_id, None)
                return []
            if (now.version, now.updated_at) == state:
                if len(self._sketches) >= MAX_KEPT_SKETCHES:
                    self._sketches.pop(next(iter(self._sketches)), None)
                self._sketches[board_id] = (state, drawn)
        return drawn

    def _drop_sketch(self, board_id: str) -> None:
        with self._sketch_lock:
            self._sketches.pop(board_id, None)

    def made_from(self, board_id: str) -> list[Board]:
        """The boards and templates copied from this one that can be read now (not locked,
        not in the trash): they stay as they are when it is locked."""
        with self._uow.read() as uow:
            self._require(uow, board_id)
            found = (uow.boards.get(i) for i in uow.audit.made_from(board_id))
            return [b for b in found if b is not None and not b.locked]

    def template_sketches(self) -> dict[str, list[dict[str, Any]]]:
        now = self._clock.now()
        return {
            key: sketch(
                BoardItem(str(z), "", kind, now, now, x, y, w, h, float(z), text, color, style)
                for z, (kind, x, y, w, h, text, color, style) in enumerate(items)
            )
            for key, (_, items) in TEMPLATES.items()
        }

    def search(self, query: str) -> list[dict[str, str]]:
        """Boards with these words on them (not locked ones), each with the words around them."""
        want = query.strip().casefold()
        if not want:
            return []
        found: dict[str, str] = {}
        with self._uow.read() as uow:
            for t in uow.boards.texts():
                flat = " ".join(t.text.split())
                at = flat.casefold().find(want)
                if at >= 0 and t.board_id not in found:
                    found[t.board_id] = flat[max(0, at - 30) : at + len(want) + 30]
        return [{"id": k, "snippet": v} for k, v in found.items()]

    def file(self, board_id: str, changes: Mapping[str, Any]) -> Board:
        """Star a board, or file it under a project or an area folder. Not an edit: the board
        keeps its place in "last edited", and a locked one needs no password."""
        with self._uow() as uow:
            b = self._require(uow, board_id)
            if "starred" in changes:
                b.starred = bool(changes["starred"])
            if "project_id" in changes or "area_id" in changes:
                b.project_id = changes.get("project_id") or None
                b.area_id = changes.get("area_id") or None
                if b.project_id and b.area_id:
                    raise ValidationError("a board is filed under a project or a folder, not both")
                if b.project_id and uow.projects.get(b.project_id) is None:
                    raise NotFoundError("project", b.project_id)
                if b.area_id and all(a.id != b.area_id for a in uow.note_homes.areas()):
                    raise NotFoundError("area", b.area_id)
            uow.boards.file(b)
            uow.commit()
        return b

    def copy(self, board_id: str, as_template: bool) -> Board:
        """A template made from a board, or a board started from such a template."""
        now = self._clock.now()
        with self._uow() as uow:
            source = self._require(uow, board_id)
            if source.locked:
                raise ValidationError("remove the lock first: a template is stored readable")
            base = source.title.removesuffix(" (template)")[:180]
            wanted = f"{base} (template)" if as_template else base
            title, n = wanted, 1
            while uow.boards.title_taken(title, ""):
                n += 1
                title = f"{wanted} {n}"
            board = Board(new_id(), title, now, now, source.emoji, is_template=as_template)
            if not as_template:
                board.project_id, board.area_id = source.project_id, source.area_id
            items = [
                replace(i, board_id=board.id, created_at=now, updated_at=now)
                for i in self._items(uow, source)
                if not (as_template and i.kind == "comment")
            ]
            self.add_in(uow, board, items)
            details = {"template": "own", "of": board_id}
            uow.audit.record("board", board.id, "create", details=details)
            uow.commit()
        self.on_change(board.id)
        return board

    def create(
        self,
        title: str = "",
        template: str = "blank",
        emoji: str | None = None,
        *,
        locked: bool = False,
        project_id: str | None = None,
    ) -> Board:
        """``locked``: locked from the start, in one step (the lock must be open).
        ``project_id``: filed there in the same step, so a failure leaves no unfiled board."""
        if template not in TEMPLATES:
            raise ValidationError(f"template must be one of {', '.join(TEMPLATES)}")
        name, items = TEMPLATES[template]
        if locked:
            self._lock_service().key()  # must be set up and open, before anything is written
        now = self._clock.now()
        board = Board(new_id(), title or name, now, now, emoji, locked=locked)
        with self._uow() as uow:
            if project_id and uow.projects.get(project_id) is None:
                raise NotFoundError("project", project_id)
            uow.boards.add(board)
            if project_id:
                board.project_id = project_id
                uow.boards.file(board)
            for z, (kind, x, y, w, h, text, color, style) in enumerate(items):
                self._store(
                    uow,
                    board,
                    BoardItem(
                        new_id(),
                        board.id,
                        kind,
                        now,
                        now,
                        x,
                        y,
                        w,
                        h,
                        float(z),
                        text,
                        color,
                        dict(style),
                    ),
                )
            uow.boards.reindex(board.id)
            name_taken(uow, f"board:{board.title}", board.id)
            uow.audit.record("board", board.id, "create", details={"template": template})
            uow.commit()
        self.on_change(board.id)
        return board

    def import_board(self, title: str, items: Sequence[Mapping[str, Any]], source: str) -> Board:
        """Create a board from imported items (e.g. Miro). Arrows refer to items by list index
        (``_from``/``_to``); frames go to the back so stickies stay visible."""
        if len(items) > MAX_ITEMS:
            raise ValidationError(f"a board holds at most {MAX_ITEMS} items")
        now = self._clock.now()
        board = Board(new_id(), title, now, now)
        ids = [new_id() for _ in items]
        order = sorted(range(len(items)), key=lambda i: (items[i].get("kind") != "frame", i))
        made: list[BoardItem] = []
        with self._uow() as uow:
            for z, n in enumerate(order):
                raw = items[n]
                values = {k: raw[k] for k in ITEM_FIELDS if k in raw}
                if raw.get("kind") == "connector":
                    values["from_id"] = ids[int(raw["_from"])]
                    values["to_id"] = ids[int(raw["_to"])]
                values["z"] = float(z)
                made.append(BoardItem(ids[n], board.id, created_at=now, updated_at=now, **values))
            self.add_in(uow, board, made)
            self.versions.keep_import(uow, board, made)  # as it came in
            uow.audit.record(
                "board", board.id, "import", details={"source": source, "items": len(items)}
            )
            uow.commit()
        self.on_change(board.id)
        return board

    def is_locked(self, board_id: str) -> bool:
        with self._uow.read() as uow:
            return self._require(uow, board_id).locked

    def get(self, board_id: str) -> BoardView:
        with self._uow.read() as uow:
            board = self._require(uow, board_id)
            items = self._items(uow, board)
            return BoardView(board, items, self.refs_in(uow, [self._wire(i) for i in items]))

    @staticmethod
    def refs_in(uow: UnitOfWork, items: Sequence[Mapping[str, Any]]) -> dict[str, dict[str, Any]]:
        """What the cards on it show: their tasks and notes as they are now."""
        refs: dict[str, dict[str, Any]] = {}
        shown = [(i["ref_type"], i["ref_id"]) for i in items if i["kind"] == "card" and i["ref_id"]]
        pages = uow.dialogues.pages()  # what is for one conversation is not for a shown board
        made = [i["style"].get(MADE_NOTE) for i in items]  # the small links to notes
        shown += [("note", n) for n in made if isinstance(n, str) and n]
        for ref_type, ref_id in dict.fromkeys(shown):
            assert ref_id is not None
            key = f"{ref_type}:{ref_id}"
            if ref_type == "task":
                t = uow.tasks.get(ref_id)
                refs[key] = (
                    {
                        "title": t.title,
                        "status": t.status.value,
                        "due_date": t.due_date,
                        "missing": t.deleted_at is not None,
                    }
                    if t
                    else {"title": "Deleted task", "missing": True}
                )
            else:
                n = uow.notes.get(ref_id)
                refs[key] = (
                    {
                        "title": n.title,
                        "kind": n.kind.value,
                        "excerpt": "" if n.id in pages else words_only(n.body)[:160],
                        "locked": n.locked,
                    }
                    if n
                    else {"title": "Deleted note", "missing": True}
                )
        return refs

    def update(
        self, board_id: str, changes: Mapping[str, Any], base: Mapping[str, Any] | None = None
    ) -> Board:
        unknown = set(changes) - {"title", "emoji", "viewport"}
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        with self._uow() as uow:
            b = self._require(uow, board_id)
            if b.locked:
                self._lock_service().key()
            refuse_stale(uow, f"board:{board_id}", base, changes, b, {"title": board_title})
            old_title = b.title
            for k, v in changes.items():
                setattr(b, k, v)
            if set(changes) - {"viewport"}:  # where one looked last is not a change of the board
                b.updated_at = self._clock.now()
            Board.__post_init__(b)
            uow.boards.update(b)
            uow.boards.reindex(b.id)
            if b.title != old_title:
                self.on_retitle(uow, b, old_title)
            if b.locked and "title" in changes:
                self._forget_old_titles(uow, b)
            uow.commit()
        if "title" in changes:
            self.on_change(board_id)
        return b

    def delete(self, board_id: str) -> None:
        """Move a board to the trash (kept until you delete it for good). Its items, comments and
        pictures stay where they are; it leaves lists, search and links until restored."""
        now = self._clock.now()
        with self._uow() as uow:
            b = self._require(uow, board_id)
            if b.locked:
                self._lock_service().key()  # deleting locked content needs the password too
            uow.boards.trash(board_id, now)
            uow.embeddings.delete_board(board_id)
            uow.audit.record("board", board_id, "delete", details={"title": b.title})
            uow.commit()
        self._drop_sketch(board_id)

    def trashed(self) -> list[tuple[Board, int]]:
        with self._uow.read() as uow:
            return uow.boards.all(trashed=True)

    def restore_deleted(self, board_id: str) -> Board:
        """Bring a deleted board back, same id, items and pictures. A locked board stays locked
        (its text was never decrypted). A title a live board took meanwhile gets ' (restored)'.
        Restoring a board that is already back (a late Undo, another window) just returns it."""
        with self._uow() as uow:
            b = uow.boards.get(board_id, trashed=True)
            if b is None:
                live = uow.boards.get(board_id)
                if live is not None:
                    return live
                raise NotFoundError("deleted board", board_id)
            uow.boards.untrash(board_id)
            b.deleted_at = None
            if uow.boards.title_taken(b.title, board_id):
                base, n = b.title[:180], 1
                b.title = f"{base} (restored)"
                while uow.boards.title_taken(b.title, board_id):
                    n += 1
                    b.title = f"{base} (restored {n})"
            b.version += 1  # tabs that polled this board see a change
            b.updated_at = self._clock.now()
            uow.boards.update(b)
            uow.boards.reindex(b.id)
            name_taken(uow, f"board:{b.title}", board_id)
            uow.audit.record("board", board_id, "restore", details={"title": b.title})
            _record_edit(uow, board_id)
            if b.locked:
                self._forget_old_titles(uow, b)
            drawn = not b.locked and any(
                k.source_type is EntityType.NOTE
                and (note := uow.notes.get(k.source_id)) is not None
                and note.locked
                for k in uow.links.for_entity(EntityType.BOARD, board_id)
            )
            uow.commit()
        self.on_change(board_id)
        # its note was locked while this one lay in the trash
        if drawn:
            if self._locks is None or self._locks.key_if_open() is None:
                b.note_locked = "open"
            else:
                b = self.lock(board_id)
                b.note_locked = "locked"
        return b

    def purge_deleted(self, shown: Sequence[tuple[str, datetime]]) -> tuple[list[str], list[str]]:
        """Delete boards for good, but only those exactly as the person saw them: a board counts
        only if it is still in the trash with the same deletion time (one restored, edited and
        deleted again is a different deletion). Returns (purged, skipped) ids; one transaction."""
        purged: list[str] = []
        skipped: list[str] = []
        names: set[str] = set()
        now = self._clock.now()
        with self._uow() as uow:
            for board_id, stamp in shown:
                b = uow.boards.get(board_id, trashed=True)
                if b is None or b.deleted_at is None or b.deleted_at != stamp:
                    skipped.append(board_id)
                    continue
                names |= set(uow.boards.purge_trash(board_id))
                uow.audit.record("board", board_id, "purge", details={"title": b.title})
                purged.append(board_id)
            uow.boards.mark_images(names, now)
            if purged:
                links_gone(uow, purged)
                uow.wipe()
            uow.commit()
        return purged, skipped

    def apply_changes(
        self, board_id: str, upserts: Sequence[Mapping[str, Any]], deletes: Sequence[str]
    ) -> int:
        """Save a batch of edits in one transaction (strict: any bad item rejects the batch);
        returns the new board version."""
        return self._apply(board_id, upserts, deletes, lenient=False).version

    def save_changes(
        self,
        board_id: str,
        upserts: Sequence[Mapping[str, Any]],
        deletes: Sequence[str],
        delete_bases: Mapping[str, str] | None = None,
        keep: str | None = None,
    ) -> SaveResult:
        """The editor's save: one bad or orphaned item never blocks the rest.

        An upsert may carry ``base`` (the item's ``updated_at`` as the editor last saw it) and
        only the fields it changed. If the item changed elsewhere meanwhile, edits to its
        content raise BoardConflictError (nothing is saved); position, size and style merge.
        Items that no longer exist, arrows or comments whose target is gone and cards of
        deleted tasks are dropped; invalid items are reported in ``rejected``.
        ``keep``: what the save is for (``board_versions.ASKED``), when the board as it was
        before should be kept as a version.
        """
        return self._apply(
            board_id, upserts, deletes, lenient=True, delete_bases=delete_bases, keep=keep
        )

    def revision(self, board_id: str) -> tuple[int, datetime]:
        with self._uow.read() as uow:
            board = self._require(uow, board_id)
            return board.version, board.updated_at

    def _apply(
        self,
        board_id: str,
        upserts: Sequence[Mapping[str, Any]],
        deletes: Sequence[str],
        *,
        lenient: bool,
        delete_bases: Mapping[str, str] | None = None,
        keep: str | None = None,
    ) -> SaveResult:
        now = self._clock.now()
        result = SaveResult(0)
        with self._uow() as uow:
            board = self._require(uow, board_id)
            base_version = board.version
            existing = {i.id: i for i in self._items(uow, board)}
            before = dict(existing)
            if lenient and delete_bases is not None:
                deletes = self._refuse_stale_deletes(before, deletes, delete_bases, result)
            gone = set(deletes)
            for d in gone:
                existing.pop(d, None)
            new_items: list[BoardItem] = []
            stale_merged: list[BoardItem] = []
            conflicts: list[dict[str, Any]] = []
            for raw in upserts:
                item_id = str(raw.get("id") or "")
                prev = None if item_id in gone else before.get(item_id)
                values = {k: raw[k] for k in ITEM_FIELDS if k in raw}
                has_base = raw.get("base") is not None
                try:
                    if prev is not None:
                        # the editor's save without a base (a retry of a new item, a keepalive) must
                        # not overwrite what is there; the strict batch API stays last-writer-wins
                        stale = (not has_base and lenient) or (
                            has_base and not _same_instant(prev.updated_at, raw["base"])
                        )
                        if stale:
                            bv = raw.get("base_values")
                            bv = bv if isinstance(bv, Mapping) else None
                            expect = raw.get("expect")
                            if isinstance(expect, Mapping):
                                asked = values
                                values = apply_expect(prev, values, bv, expect)
                                if values != asked:
                                    result.skipped.append(item_id)  # an undo/redo part left alone
                            values, clash = merge_fields(prev, values, bv)
                            if clash:
                                conflicts.append(
                                    {"id": item_id, "fields": clash, "current": self._wire(prev)}
                                )
                                continue
                            if not values:  # everything was already there
                                result.revisions[item_id] = prev.updated_at.isoformat()
                                result.merged.append(self._wire(prev))
                                continue
                        merged = {k: getattr(prev, k) for k in ITEM_FIELDS} | values
                        item = BoardItem(
                            item_id, board_id, created_at=prev.created_at, updated_at=now, **merged
                        )
                        check_style(item, prev.style if prev.kind == item.kind else None)
                    else:
                        if has_base and lenient:
                            result.dropped.append(item_id)  # deleted in another tab
                            result.gone.append(item_id)
                            continue
                        if "kind" not in values:
                            raise ValidationError("a new item needs a kind")
                        item = BoardItem(
                            item_id, board_id, created_at=now, updated_at=now, **values
                        )
                        check_style(item)
                except ValidationError as exc:
                    if not lenient:
                        raise
                    result.rejected.append({"id": item_id, "reason": str(exc)})
                    continue
                existing[item.id] = item
                new_items.append(item)
                if prev is not None and stale:
                    stale_merged.append(item)
            if conflicts:
                raise BoardConflictError(conflicts)
            if len(existing) > MAX_ITEMS:
                raise ValidationError(f"a board holds at most {MAX_ITEMS} items")
            new_items = self._repair(uow, new_items, existing, result, lenient)
            if new_items or deletes:
                going = len(before.keys() & gone)
                self.versions.before_change(uow, board, list(before.values()), keep, going)
            if self._pictures is not None:
                changed = [*deletes, *(i.id for i in new_items)]
                shown = (before[x] for x in changed if x in before)
                taken = {on_board(i.text) for i in shown if i.kind == "image"}
                self._pictures.taken_from(board_id, taken)
            if deletes:
                uow.boards.delete_items(board_id, list(deletes))
            for item in new_items:
                self._store(uow, board, item)
                result.revisions[item.id] = item.updated_at.isoformat()
            result.merged.extend(self._wire(i) for i in stale_merged if i in new_items)
            if new_items or deletes:
                board.version += 1
                board.updated_at = now
                uow.boards.update(board)
                uow.boards.reindex(board.id)
                _record_edit(uow, board.id)
            uow.commit()
            result.version = board.version
            result.base_version = base_version
        if new_items or deletes:
            self.on_change(board_id)
        return result

    def _refuse_stale_deletes(
        self,
        before: Mapping[str, BoardItem],
        deletes: Sequence[str],
        bases: Mapping[str, str],
        result: SaveResult,
    ) -> list[str]:
        """Keep what the editor has not seen or that was saved after the editor last saw it.

        * an item saved after the revision the editor last saw (``bases``) is kept;
        * so is an item with an arrow or comment attached that is not in this delete: the editor
          never saw it (another tab added it), and deleting its target would wipe it;
        * a kept arrow or comment keeps what it hangs on, and a kept item keeps the arrows and
          comments that hang on it (arrows can end on arrows, comments on comments).
        Everything kept is returned in ``kept`` (with the unseen arrows and comments), and none of
        it is deleted: the cascade in the store only reaches ids that are really being deleted."""
        attached: dict[str, list[BoardItem]] = {}
        for i in before.values():
            ends = (
                {i.from_id, i.to_id}
                if i.kind == "connector"
                else {i.to_id}
                if i.kind == "comment"
                else set()
            )
            for end in ends - {None}:
                attached.setdefault(str(end), []).append(i)
        asked = {d for d in deletes if d in before}
        kept = {
            # no base for an item that exists: this editor never saw its current revision (an undo
            # re-created it locally, or another device restored it): kept, never wiped silently
            d
            for d in asked
            if d not in bases or not _same_instant(before[d].updated_at, bases[d])
        }
        changed = True
        while changed:
            changed = False
            for d in asked - kept:
                kids = attached.get(d, [])
                if any(k.id not in asked or k.id in kept for k in kids):
                    # something hangs on it that this editor did not see, or that is kept
                    kept.add(d)
                    changed = True
            for d in kept & asked:
                for k in attached.get(d, []):
                    if k.id in asked and k.id not in kept:
                        kept.add(k.id)
                        changed = True
            for d in list(kept):
                cur = before[d]
                ends = (
                    {cur.from_id, cur.to_id}
                    if cur.kind == "connector"
                    else {cur.to_id}
                    if cur.kind == "comment"
                    else set()
                )
                for end in ends & asked:
                    if end not in kept:
                        kept.add(str(end))
                        changed = True
        shown = set(kept)
        stack = list(kept)
        while stack:  # the unseen arrows and comments of a kept item are shown too
            for k in attached.get(stack.pop(), []):
                if k.id not in shown:
                    shown.add(k.id)
                    stack.append(k.id)
        result.kept = [self._wire(before[d]) for d in before if d in shown]
        return [d for d in deletes if d not in kept]

    @staticmethod
    def _wire(i: BoardItem) -> dict[str, Any]:
        return {k: getattr(i, k) for k in ("id", *ITEM_FIELDS)} | {
            "updated_at": i.updated_at.isoformat()
        }

    def _repair(
        self,
        uow: UnitOfWork,
        new_items: list[BoardItem],
        existing: dict[str, BoardItem],
        result: SaveResult,
        lenient: bool,
    ) -> list[BoardItem]:
        """Arrows, comments and cards must point at something real (dropped when lenient)."""
        keep = list(new_items)
        changed = True
        while changed:
            changed = False
            for item in list(keep):
                problem: str | None = None
                if item.kind == "connector" and any(
                    end and end not in existing for end in (item.from_id, item.to_id)
                ):
                    problem = "an arrow must join items on this board"
                elif item.kind == "comment" and item.to_id and item.to_id not in existing:
                    problem = "a comment must be attached to an item on this board"
                elif item.kind == "card":
                    try:
                        self._check_ref(uow, item)
                    except NotFoundError:
                        if not lenient:
                            raise
                        problem = "the task or note on this card no longer exists"
                if problem is None:
                    continue
                if not lenient:
                    raise ValidationError(problem)
                keep.remove(item)
                existing.pop(item.id, None)
                result.dropped.append(item.id)
                changed = True
        return keep

    def to_task(self, board_id: str, item_id: str) -> BoardItem:
        """Turn a sticky (or text) into a task; the item becomes a live card in place."""
        with self._uow.read() as uow:
            board = self._require(uow, board_id)
            item = next((i for i in self._items(uow, board) if i.id == item_id), None)
        if item is None:
            raise NotFoundError("board item", item_id)
        if item.kind not in ("sticky", "text"):
            raise ValidationError("only stickies and text become tasks")
        title = " ".join(item.text.split())[:200]
        if not title:
            raise ValidationError("write something on the sticky first")
        task = self._tasks.create(title, tags=["board"])
        now = self._clock.now()
        card = BoardItem(
            item.id,
            board_id,
            "card",
            item.created_at,
            now,
            item.x,
            item.y,
            max(item.w, 220.0),
            max(item.h, 90.0),
            item.z,
            "",
            item.color,
            {},
            "task",
            task.id,
        )
        with self._uow() as uow:
            b, there = self.open_in(uow, board_id)
            self.versions.before_change(uow, b, there)
            uow.boards.upsert_item(card)
            b.version += 1
            b.updated_at = now
            uow.boards.update(b)
            uow.boards.reindex(board_id)
            uow.audit.record("board", board_id, "sticky_to_task", details={"task_id": task.id})
            _record_edit(uow, board_id)
            uow.commit()
        self.on_change(board_id)
        return card

    @staticmethod
    def _check_ref(uow: UnitOfWork, item: BoardItem) -> None:
        assert item.ref_id is not None
        found = (
            uow.tasks.get(item.ref_id) if item.ref_type == "task" else uow.notes.get(item.ref_id)
        )
        if found is None:
            raise NotFoundError(str(item.ref_type), item.ref_id)

    @staticmethod
    def _require(uow: UnitOfWork, board_id: str) -> Board:
        b = uow.boards.get(board_id)
        if b is None:
            raise NotFoundError("board", board_id)
        return b
