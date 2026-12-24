"""Boards: what is on one, saving it, its versions, images and imports.

Declared only: a large board is answered as it always was, with no model run over it.
"""

from __future__ import annotations

from typing import Any

from ppos_api.answers import Answer, may_be_missing


class BoardShownOut(Answer):
    """A board itself (the fields of ``BoardOut`` in the routes)."""

    id: str
    title: str
    emoji: str | None
    viewport: dict[str, float]
    version: int
    locked: bool
    starred: bool
    is_template: bool
    project_id: str | None
    area_id: str | None
    pictures_open: int
    created_at: str
    updated_at: str
    item_count: int
    links_left: int
    links_why: str
    note_locked: str


class BoardItemOut(Answer):
    id: str
    kind: str
    x: float
    y: float
    w: float
    h: float
    z: float
    text: str
    color: str | None
    style: dict[str, Any]
    ref_type: str | None
    ref_id: str | None
    from_id: str | None
    to_id: str | None
    updated_at: str = may_be_missing()  # not in the items of a version


class CardRefOut(Answer):
    """What a card shows of its task or note."""

    title: str
    missing: bool = may_be_missing()
    status: str = may_be_missing()
    due_date: str | None = may_be_missing()
    kind: str = may_be_missing()
    excerpt: str = may_be_missing()
    locked: bool = may_be_missing()


class BoardVersionShownOut(Answer):
    """The fields of ``BoardVersionOut`` in the routes."""

    number: int
    made_at: str
    reason: str
    name: str
    changes: str
    items: int


class BoardContentOut(Answer):
    board: BoardShownOut
    items: list[BoardItemOut]
    refs: dict[str, CardRefOut]


class BoardVersionContentOut(Answer):
    version: BoardVersionShownOut
    items: list[BoardItemOut]
    refs: dict[str, CardRefOut]


class RejectedItemOut(Answer):
    id: str
    reason: str


class BoardSavedOut(Answer):
    version: int
    base_version: int
    revisions: dict[str, str]
    dropped: list[str]
    rejected: list[RejectedItemOut]
    gone: list[str]
    merged: list[BoardItemOut]
    skipped: list[str]
    kept: list[BoardItemOut]


class BoardRevisionOut(Answer):
    version: int
    updated_at: str


class BoardCardOut(Answer):
    id: str
    ref_type: str
    ref_id: str


class BoardImageOut(Answer):
    name: str
    url: str


class BoardImportedOut(Answer):
    board: BoardShownOut
    imported: int
    skipped: int
    source: str


class BoardsPurgedOut(Answer):
    purged: list[str]
    skipped: list[str]


class VersionsRemovedOut(Answer):
    removed: int
