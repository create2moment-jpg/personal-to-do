"""Ask and prepare (B-140): a question the local model looks up itself, and steps to approve."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Generator
from datetime import date
from typing import Literal

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ppos.application.ask import Event
from ppos.application.ask_steps import MAX_APPLY, Step
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/ask", tags=["ask"])


class AskStatusOut(BaseModel):
    on: bool  # False: nothing of it is shown
    why: str  # shown but not usable: why, and what to change


class QuestionIn(BaseModel):
    question: str = Field(min_length=3, max_length=500)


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


class ApplyIn(BaseModel):
    steps: list[StepIn] = Field(min_length=1, max_length=MAX_APPLY)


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
    left: list[StepLeft]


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


def _stream(request: Request, events: Generator[Event]) -> StreamingResponse:
    """One JSON object a line, as things happen. A reader that stops also stops the work: the
    model call under way ends by itself, and nothing more is asked or looked up."""

    async def lines() -> AsyncIterator[bytes]:
        try:
            # asked before and after each step: behind the app's middleware a stream that nobody
            # reads is not cancelled by itself, and would go on calling the model
            while not await request.is_disconnected():
                e = await run_in_threadpool(next, events, None)
                if e is None or await request.is_disconnected():
                    break
                yield (json.dumps(e, default=str) + "\n").encode()
        finally:
            events.close()

    return StreamingResponse(
        lines(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"}
    )


@router.get("/status", response_model=AskStatusOut)
def status(c: ContainerDep) -> AskStatusOut:
    on, why = c.ask.status()
    return AskStatusOut(on=on, why=why)


@router.post("/question")
def question(body: QuestionIn, request: Request, c: ContainerDep) -> StreamingResponse:
    return _stream(request, c.ask.ask(body.question))


@router.post("/prepare")
def prepare(body: PrepareIn, request: Request, c: ContainerDep) -> StreamingResponse:
    return _stream(request, c.ask.prepare(body.job, body.meeting_id, body.note_ids))


@router.post("/choices", response_model=ChoicesOut)
def choices(c: ContainerDep) -> ChoicesOut:
    return ChoicesOut.model_validate(c.ask.choices())


@router.post("/apply", response_model=AppliedOut)
def apply(body: ApplyIn, c: ContainerDep) -> AppliedOut:
    done, failed, token = c.ask_steps.apply([Step(**s.model_dump()) for s in body.steps])
    return AppliedOut(done=done, failed=[StepLeft(title=t, why=w) for t, w in failed], undo=token)


@router.post("/undo", response_model=UndoneOut)
def undo(body: UndoIn, c: ContainerDep) -> UndoneOut:
    back, left = c.ask_steps.undo(body.undo)
    return UndoneOut(undone=back, left=[StepLeft(title=t, why=w) for t, w in left])
