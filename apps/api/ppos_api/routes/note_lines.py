"""A line for a note from quick capture (B-127): where it would go, adding it, taking it out."""

from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter, status
from pydantic import BaseModel, Field

from ppos.application.note_lines import LineRequest
from ppos_api.deps import ContainerDep
from ppos_api.schemas import NoteOut

router = APIRouter()


class NoteLineIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    note_id: str | None = None
    under: int | None = None
    under_text: str = Field(default="", max_length=1000)
    first: bool = False
    create_note: bool = False
    create_heading: bool = False
    recent: list[str] = Field(default_factory=list, max_length=3)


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
    locked: bool
    headings: list[str]
    suggestions: list[NoteLineRefOut]
    recent: list[NoteLineRefOut]


class AddedLineOut(BaseModel):
    note: NoteOut
    before: str
    line: str
    title: str
    heading: str | None


class NoteLineUndoIn(BaseModel):
    note_id: str
    rev: int
    before: str = Field(max_length=4_000_000)
    line: str = Field(min_length=1, max_length=4100)


@router.post("/api/note-lines/plan", response_model=NoteLinePlanOut)
def plan_line(body: NoteLineIn, c: ContainerDep) -> NoteLinePlanOut:
    """Where the line would go. Nothing is written."""
    return NoteLinePlanOut(**asdict(c.note_lines.plan(LineRequest(**body.model_dump()))))


@router.post("/api/note-lines", response_model=AddedLineOut, status_code=status.HTTP_201_CREATED)
def add_line(body: NoteLineIn, c: ContainerDep) -> AddedLineOut:
    added = c.note_lines.add(LineRequest(**body.model_dump()))
    return AddedLineOut(
        note=NoteOut.model_validate(added.note),
        before=added.before,
        line=added.line,
        title=added.title,
        heading=added.heading,
    )


@router.post("/api/note-lines/undo", response_model=NoteOut)
def undo_line(body: NoteLineUndoIn, c: ContainerDep) -> NoteOut:
    return NoteOut.model_validate(c.note_lines.undo(body.note_id, body.rev, body.before, body.line))
