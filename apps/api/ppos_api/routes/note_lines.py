"""A line for a note from quick capture (B-127): where it would go, adding it, taking it out."""

from __future__ import annotations

from dataclasses import asdict
from typing import Literal

from fastapi import APIRouter, status
from pydantic import BaseModel, Field

from ppos.application.note_lines import LineAdded, LineRequest, Shown
from ppos.domain.note_line import Spot
from ppos.domain.notes import MAX_NOTE_BYTES
from ppos_api.deps import ContainerDep
from ppos_api.schemas import NoteOut

router = APIRouter()


class NoteLineShown(BaseModel):
    note_id: str | None = None
    new_note: bool = False
    heading: str | None = None
    new_heading: bool = False
    first: bool = False


class NoteLineIn(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_NOTE_BYTES)
    note_id: str | None = None
    under: int | None = None
    under_text: str = Field(default="", max_length=1000)
    first: bool = False
    create_note: bool = False
    create_heading: bool = False
    recent: list[str] = Field(default_factory=list, max_length=3)
    key: str | None = Field(default=None, max_length=100)
    shown: NoteLineShown | None = None  # what the preview said; anything else is not written

    def request(self) -> LineRequest:
        values = self.model_dump(exclude={"shown"})
        shown = Shown(**self.shown.model_dump()) if self.shown else None
        return LineRequest(**values, shown=shown)


class NoteLineRefOut(BaseModel):
    id: str
    title: str
    locked: bool


class NoteLinePlanOut(BaseModel):
    status: str
    message: str
    note_id: str | None
    title: str
    journal: bool
    new_note: bool
    heading: str | None
    under: int
    new_heading: bool
    first: bool
    line: str
    line_clock: str | None
    locked: bool
    headings: list[str]
    suggestions: list[NoteLineRefOut]
    recent: list[NoteLineRefOut]


class AddedLineOut(BaseModel):
    note: NoteOut
    before: str | None
    line: str
    title: str
    heading: str | None
    at: int
    above: str
    count: int
    made_note: bool
    made_heading: str | None
    repeated: bool


class NoteLineUndoIn(BaseModel):
    note_id: str
    rev: int
    before: str | None = Field(default=None, max_length=MAX_NOTE_BYTES)
    line: str = Field(min_length=1, max_length=MAX_NOTE_BYTES)
    at: int = Field(ge=0)
    above: str = Field(max_length=64)
    count: int = Field(ge=0)
    made_note: bool = False
    made_heading: str | None = Field(default=None, max_length=1000)


class NoteLineUndoneOut(BaseModel):
    note: NoteOut | None  # None: the note was made for the line and went to the trash with it


@router.post("/api/note-lines/plan", response_model=NoteLinePlanOut)
def plan_line(body: NoteLineIn, c: ContainerDep) -> NoteLinePlanOut:
    """Where the line would go. Nothing is written."""
    return NoteLinePlanOut(**asdict(c.note_lines.plan(body.request())))


def _added(added: LineAdded) -> AddedLineOut:
    return AddedLineOut(
        note=NoteOut.model_validate(added.note),
        before=added.before,
        line=added.line,
        title=added.title,
        heading=added.heading,
        at=added.spot.at,
        above=added.spot.above,
        count=added.spot.count,
        made_note=added.made_note,
        made_heading=added.made_heading,
        repeated=added.repeated,
    )


@router.post("/api/note-lines", response_model=AddedLineOut, status_code=status.HTTP_201_CREATED)
def add_line(body: NoteLineIn, c: ContainerDep) -> AddedLineOut:
    return _added(c.note_lines.add(body.request()))


class NoteLinePutAwayIn(BaseModel):
    key: str = Field(min_length=1, max_length=200)
    text: str = Field(min_length=1, max_length=MAX_NOTE_BYTES)
    note_id: str | None = None


class NoteLinePutAwayOut(BaseModel):
    state: Literal["arrived", "kept", "waiting"]
    note_id: str | None  # the note that holds the line now: written to, or the locked copy


@router.post("/api/note-lines/put-away", response_model=NoteLinePutAwayOut)
def put_line_away(body: NoteLinePutAwayIn, c: ContainerDep) -> NoteLinePutAwayOut:
    """Whether the line is written already; if not and a note is named, keep it as a locked copy
    and use up its key."""
    state, holder = c.note_lines.put_away(body.key, body.text, body.note_id)
    return NoteLinePutAwayOut.model_validate({"state": state, "note_id": holder})


@router.post("/api/note-lines/undo", response_model=NoteLineUndoneOut)
def undo_line(body: NoteLineUndoIn, c: ContainerDep) -> NoteLineUndoneOut:
    spot = Spot(body.at, body.above, body.count)
    note = c.note_lines.undo(
        body.note_id, body.rev, body.before, body.line, spot, body.made_note, body.made_heading
    )
    return NoteLineUndoneOut(note=NoteOut.model_validate(note) if note else None)
