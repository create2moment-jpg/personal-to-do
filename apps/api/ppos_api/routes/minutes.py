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


class MinutesLineOut(BaseModel):
    text: str
    based_on: list[str]


class MinutesSummaryOut(BaseModel):
    lines: list[MinutesLineOut]
    left_out: int
    whole: bool


@router.get("/api/notes/{note_id}/minutes", response_model=MinutesOut)
def minutes(note_id: str, c: ContainerDep) -> MinutesOut:
    return MinutesOut.model_validate(c.minutes.draft(note_id), from_attributes=True)


@router.post("/api/notes/{note_id}/minutes/summary", response_model=MinutesSummaryOut)
def summary(note_id: str, c: ContainerDep) -> MinutesSummaryOut:
    return MinutesSummaryOut.model_validate(c.minutes.summary(note_id), from_attributes=True)
