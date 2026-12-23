"""A drawing made inside a note (B-157): a board that knows which note it comes from.

The note holds an ordinary ``[[board:Title]]`` link; which note a board comes from is a row in
``links`` (note -> board), so it outlives a rename. The board's home is its note's, looked up each
time. Nothing here ever deletes a board."""

from __future__ import annotations

from dataclasses import dataclass

from ppos.application.locking import LockService
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.boards import Board
from ppos.domain.note_homes import HOME_NAMES, NoteHome
from ppos.domain.notes import EntityType, Link, Note
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import NotFoundError

_NOT_IN_A_LINK = str.maketrans(dict.fromkeys("[]|#^\\\r\n", " "))


@dataclass(frozen=True)
class Origin:
    note_id: str
    title: str
    home: str  # in words: "Inbox", or the project's or area's name


class DrawingService:
    def __init__(self, uow: UnitOfWorkFactory, clock: Clock, locks: LockService) -> None:
        self._uow = uow
        self._clock = clock
        self._locks = locks

    def create(self, note_id: str) -> Board:
        """A new empty board for this note; locked from the start when the note is (423 while the
        lock is closed)."""
        now = self._clock.now()
        with self._uow() as uow:
            note = uow.notes.get(note_id)
            if note is None:
                raise NotFoundError("note", note_id)
            if note.locked:
                self._locks.key()
            board = Board(new_id(), _free_title(uow, note), now, now, locked=note.locked)
            uow.boards.add(board)
            uow.boards.reindex(board.id)
            uow.links.add(Link(new_id(), EntityType.NOTE, note.id, EntityType.BOARD, board.id, now))
            uow.audit.record("board", board.id, "create", details={"template": "drawing"})
            if note.locked:
                uow.audit.record("board", board.id, "lock")
            uow.commit()
        return board

    def origin(self, board_id: str) -> Origin | None:
        """The note a board was drawn in, if that note is still there."""
        with self._uow.read() as uow:
            for link in uow.links.for_entity(EntityType.BOARD, board_id):
                if link.source_type is EntityType.NOTE:
                    note = uow.notes.get(link.source_id)
                    if note is not None:
                        return Origin(note.id, note.title, _home_words(uow, note))
        return None


def _free_title(uow: UnitOfWork, note: Note) -> str:
    words = " ".join(note.title.translate(_NOT_IN_A_LINK).split())
    base = f"{words[:160]} drawing" if words and words != "Untitled" else "Drawing"
    title, n = base, 1
    while uow.boards.title_taken(title, ""):
        n += 1
        title = f"{base} {n}"
    return title


def _home_words(uow: UnitOfWork, note: Note) -> str:
    if note.home == NoteHome.PROJECT and note.project_id:
        project = uow.projects.get(note.project_id)
        if project is not None:
            return project.name
    if note.home == NoteHome.AREA and note.area_id:
        for area in uow.note_homes.areas():
            if area.id == note.area_id:
                return area.name
    return HOME_NAMES[NoteHome(note.home)]
