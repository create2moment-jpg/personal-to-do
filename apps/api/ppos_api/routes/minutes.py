"""Minutes of a meeting's note (B-126). Reads only: copying and saving are the person's."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from ppos_api.deps import ContainerDep

router = APIRouter(tags=["minutes"])


class MinutesOut(BaseModel):
    title: str
    markdown: str
    model: bool
    left_out: list[str]


class MinutesLineOut(BaseModel):
    text: str
    based_on: list[str]


class MinutesSummaryOut(BaseModel):
    lines: list[MinutesLineOut]
    left_out: int
    whole: bool
    locked: int = 0  # sentences left out: they name something locked


@router.get("/api/notes/{note_id}/minutes", response_model=MinutesOut | None)
def minutes(note_id: str, c: ContainerDep) -> MinutesOut | None:
    draft = c.minutes.draft(note_id)
    return None if draft is None else MinutesOut.model_validate(draft, from_attributes=True)


@router.post("/api/notes/{note_id}/minutes/summary", response_model=MinutesSummaryOut)
def summary(note_id: str, c: ContainerDep) -> MinutesSummaryOut:
    return MinutesSummaryOut.model_validate(c.minutes.summary(note_id), from_attributes=True)
