"""The preparation sheet."""

from __future__ import annotations

from typing import Literal

from ppos_api.answers import Answer


class SheetLineOut(Answer):
    key: str
    text: str
    kind: Literal["task", "note", "board", "meeting", "project", "person"]  # where it opens
    id: str
    tag: str
    gone: bool
    who: str
    box: str
    since: str | None
    due: str | None
    done_at: str | None


class SheetSectionOut(Answer):
    key: str
    title: str
    lines: list[SheetLineOut]


class SheetNoteOut(Answer):
    id: str | None
    title: str
    state: Literal["none", "live", "locked", "trash"]
    apart: bool


class SheetElsewhereOut(Answer):
    meeting_id: str
    day: str
    lines: int


class SheetStoodOut(Answer):
    key: str
    names: list[str]
    lines: int


class SheetPersonOut(Answer):
    id: str
    name: str


class SheetOut(Answer):
    title: str
    kind: Literal["one", "team"]
    meeting_id: str | None
    start_at: str | None
    day: str | None
    person_id: str | None
    people: list[SheetPersonOut]
    note: SheetNoteOut
    last_day: str | None
    sections: list[SheetSectionOut]
    draft_key: str
    own: str
    elsewhere: list[SheetElsewhereOut]
    stood: list[SheetStoodOut]
