"""The preparation sheet (B-180): read in one call; "Put into the note" writes the chosen lines."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any, Literal

from fastapi import APIRouter, Query, status
from pydantic import BaseModel, Field

from ppos.application.preparation import OWN_TEXT, Line
from ppos_api.answers import Answer, declared
from ppos_api.answers.people_habits import RevOut
from ppos_api.answers.prepare import SheetOut
from ppos_api.deps import ContainerDep
from ppos_api.schemas import BasedOn

router = APIRouter(prefix="/api/prepare", tags=["prepare"])
KEY = 4000  # a meeting's box is named with the people it has


def _line(line: Line) -> dict[str, Any]:
    d = asdict(line)
    for k in ("since", "due", "done_at"):
        d[k] = d[k].isoformat() if d[k] else None
    return d


@router.get("", responses=declared(SheetOut))
def sheet(
    c: ContainerDep,
    meeting: str | None = Query(default=None, max_length=64),
    person: str | None = Query(default=None, max_length=64),
) -> dict[str, Any]:
    s = c.preparation.sheet(meeting, person)
    m = s.meeting
    return {
        "title": s.title,
        "kind": s.kind,
        "meeting_id": m.id if m else None,
        "start_at": m.start_at.isoformat() if m else None,
        "day": s.day.isoformat() if s.day else None,
        "person_id": s.person_id,
        "people": [{"id": p.id, "name": p.name} for p in s.people],
        "note": asdict(s.note),
        "last_day": s.last_day.isoformat() if s.last_day else None,
        "draft_key": s.draft_key,
        "own": s.own,
        "stood": [{"key": x.key, "names": list(x.names), "lines": x.lines} for x in s.stood],
        "elsewhere": [
            {"meeting_id": x.meeting_id, "day": x.day.isoformat(), "lines": x.lines}
            for x in s.elsewhere
        ],
        "sections": [
            {"key": x.key, "title": x.title, "lines": [_line(line) for line in x.lines]}
            for x in s.sections
        ],
    }


class LinesOut(Answer):
    text: str


class LinesIn(BasedOn):
    key: str = Field(max_length=KEY)
    text: str = Field(max_length=OWN_TEXT)


@router.get("/lines", responses=declared(LinesOut))
def lines(c: ContainerDep, key: str = Query(max_length=KEY)) -> dict[str, str]:
    return {"text": c.preparation.own_lines(key)}


@router.put("/lines", status_code=status.HTTP_204_NO_CONTENT)
def keep_lines(body: LinesIn, c: ContainerDep) -> None:
    _, base = body.parts()
    c.preparation.keep_lines(body.key, body.text, base.get("text"))


class LineChange(BaseModel):
    key: str = Field(max_length=KEY)
    remove: str = Field(default="", max_length=25_000)
    add: str = Field(default="", max_length=25_000)


@router.post("/lines/change", status_code=status.HTTP_204_NO_CONTENT)
def change_lines(body: LineChange, c: ContainerDep) -> None:
    c.preparation.change_lines(body.key, body.remove, body.add)


class LineUse(BaseModel):
    source: str = Field(max_length=KEY)
    key: str = Field(max_length=KEY)


@router.post("/lines/use", status_code=status.HTTP_204_NO_CONTENT)
def use_lines(body: LineUse, c: ContainerDep) -> None:
    c.preparation.use_lines(body.source, body.key)


class PutIn(BaseModel):
    meeting_id: str | None = Field(default=None, max_length=64)
    person_id: str | None = Field(default=None, max_length=64)
    keys: list[str] = Field(default_factory=list, max_length=2000)
    lines: list[str] = Field(default_factory=list, max_length=50)  # the owner's own
    deleted: Literal["restore", "new"] | None = None  # the meeting's note is in the trash
    # of the lines the note had once, those chosen by hand
    again: list[str] = Field(default_factory=list, max_length=2000)


class PreparedOut(BaseModel):
    id: str
    title: str
    added: bool  # something was added to a note that was there
    rev: int
    undo: int | None  # the version with the text before
    there: list[str]  # of the lines sent: those in the note now
    cleared: list[str]  # lines noted earlier that are in it now, and kept nowhere else


class PrepUndo(BaseModel):
    note_id: str = Field(max_length=64)
    rev: int
    version: int = Field(ge=1)


@router.post("/note", response_model=PreparedOut)
def put(body: PutIn, c: ContainerDep) -> PreparedOut:
    out = c.preparation.put(
        body.meeting_id, body.person_id, body.keys, body.lines, body.deleted, body.again
    )
    return PreparedOut(
        id=out.note.id,
        title=out.note.title,
        added=out.added,
        rev=out.note.rev,
        undo=out.undo,
        there=out.there,
        cleared=out.cleared,
    )


@router.post("/note/undo", responses=declared(RevOut))
def undo(body: PrepUndo, c: ContainerDep) -> dict[str, int]:
    return {"rev": c.preparation.undo(body.note_id, body.rev, body.version)}
