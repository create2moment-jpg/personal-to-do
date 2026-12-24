"""Ask and prepare (B-140): a question the local model looks up itself, and steps to approve."""

from __future__ import annotations

from datetime import date
from typing import Literal

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ppos.application.ask_steps import MAX_APPLY, Step
from ppos_api.deps import ContainerDep
from ppos_api.streaming import ndjson

router = APIRouter(prefix="/api/ask", tags=["ask"])


class AskStatusOut(BaseModel):
    on: bool  # False: nothing of it is shown
    why: str  # shown but not usable: why, and what to change


class QuestionIn(BaseModel):
    question: str = Field(min_length=3, max_length=2000)  # as the single question


class PrepareIn(BaseModel):
    job: Literal["week", "meeting", "notes"]
    meeting_id: str | None = Field(default=None, max_length=64)
    note_ids: list[str] = Field(default=[], max_length=3)


class StepIn(BaseModel):
    kind: Literal["day", "task", "note"]
    title: str = Field(min_length=1, max_length=200)
    day: date | None = None
    priority: int | None = Field(default=None, ge=1, le=4)
    task_id: str | None = Field(default=None, max_length=64)
    body: str = Field(default="", max_length=8000)
    note_id: str | None = Field(default=None, max_length=64)
    position: int | None = Field(default=None, ge=0)
    digest: str | None = Field(default=None, max_length=128)
    rev: int | None = None
    was: date | None = None


class ApplyIn(BaseModel):
    steps: list[StepIn] = Field(min_length=1, max_length=MAX_APPLY)
    key: str = Field(min_length=8, max_length=64)  # of the list: it is done once


class StepLeft(BaseModel):
    title: str
    why: str


class AppliedOut(BaseModel):
    done: list[str]
    failed: list[StepLeft]
    undo: str  # "" when nothing was done


class UndoIn(BaseModel):
    undo: str = Field(max_length=64)


class UndoneOut(BaseModel):
    undone: int
    left: list[StepLeft]  # not undone
    partly: list[StepLeft]  # undone, but the note's text stays as it is now


class MeetingChoice(BaseModel):
    id: str
    title: str
    start_at: str


class NoteChoice(BaseModel):
    id: str
    title: str


class ChoicesOut(BaseModel):
    meetings: list[MeetingChoice]
    notes: list[NoteChoice]


@router.get("/status", response_model=AskStatusOut)
def status(c: ContainerDep) -> AskStatusOut:
    on, why = c.ask.status()
    return AskStatusOut(on=on, why=why)


@router.post("/question")
def question(body: QuestionIn, request: Request, c: ContainerDep) -> StreamingResponse:
    return ndjson(request, c.ask.ask(body.question))


@router.post("/prepare")
def prepare(body: PrepareIn, request: Request, c: ContainerDep) -> StreamingResponse:
    return ndjson(request, c.ask.prepare(body.job, body.meeting_id, body.note_ids))


@router.post("/choices", response_model=ChoicesOut)
def choices(c: ContainerDep) -> ChoicesOut:
    return ChoicesOut.model_validate(c.ask.choices())


@router.post("/apply", response_model=AppliedOut)
def apply(body: ApplyIn, c: ContainerDep) -> AppliedOut:
    done, failed, token = c.ask_steps.apply([Step(**s.model_dump()) for s in body.steps], body.key)
    return AppliedOut(done=done, failed=[StepLeft(title=t, why=w) for t, w in failed], undo=token)


@router.post("/undo", response_model=UndoneOut)
def undo(body: UndoIn, c: ContainerDep) -> UndoneOut:
    back, left, partly = c.ask_steps.undo(body.undo)
    return UndoneOut(
        undone=back,
        left=[StepLeft(title=t, why=w) for t, w in left],
        partly=[StepLeft(title=t, why=w) for t, w in partly],
    )
