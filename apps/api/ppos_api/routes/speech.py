"""Speaking instead of typing (B-141). The sound arrives in the body, goes to the speech program
on this computer and is dropped; it is written nowhere."""

from __future__ import annotations

from fastapi import APIRouter, Query, Request
from starlette.concurrency import run_in_threadpool

from ppos.infrastructure.speech import MAX_WAV_BYTES
from ppos.shared.errors import ValidationError
from ppos_api.deps import ContainerDep
from ppos_api.schemas import Out

router = APIRouter()


class SpeechStatusOut(Out):
    enabled: bool
    available: bool
    program: str
    model: str
    folder: str


class SpeechTextOut(Out):
    text: str


class SpeechTestOut(Out):
    seconds: float


@router.get("/api/speech", response_model=SpeechStatusOut)
def status(c: ContainerDep) -> SpeechStatusOut:
    s = c.speech.status()
    return SpeechStatusOut(
        enabled=s.enabled,
        available=s.available,
        program=s.program,
        model=s.model,
        folder=s.folder,
    )


@router.post("/api/speech/text", response_model=SpeechTextOut)
async def text(
    request: Request, c: ContainerDep, note_id: str | None = Query(default=None, max_length=100)
) -> SpeechTextOut:
    data = bytearray()
    async for chunk in request.stream():  # kept in memory; a too long one is not read to its end
        data += chunk
        if len(data) > MAX_WAV_BYTES:
            raise ValidationError("a recording holds 2 minutes at most")
    return SpeechTextOut(text=await run_in_threadpool(c.speech.text, bytes(data), note_id))


@router.post("/api/speech/test", response_model=SpeechTestOut)
def test(c: ContainerDep) -> SpeechTestOut:
    return SpeechTestOut(seconds=round(c.speech.test(), 1))
