"""The scratch pad's archive and trash lists, and the boards an export asks for."""

from __future__ import annotations

from ppos_api.answers import Answer


class ArchivedPadOut(Answer):
    """The fields of ``PadSummary`` in the routes."""

    id: str
    title: str
    preview: str
    size: int
    created_at: str
    updated_at: str
    archived_at: str | None
    rev: int


class PadArchiveOut(Answer):
    items: list[ArchivedPadOut]
    total: int


class TrashedPadOut(Answer):
    id: str
    title: str
    preview: str
    deleted_at: str | None


class PadTrashOut(Answer):
    items: list[TrashedPadOut]
    total: int
    snapshot: str


class PadsEmptiedOut(Answer):
    removed: int
    skipped: int


class ExportedBoardOut(Answer):
    """A board to draw for an export, with the file name it gets."""

    id: str
    title: str
    name: str
    locked: bool
