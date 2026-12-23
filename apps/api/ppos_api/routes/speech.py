"""Speaking instead of typing (B-141). The sound arrives in the body, goes to the speech program
on this computer and is dropped; it is written nowhere."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import TypeVar

from fastapi import APIRouter, Query, Request

from ppos.application.speech import BUSY, SpeechService
from ppos.infrastructure.speech import MAX_WAV_BYTES
from ppos.shared.errors import BusyError, ValidationError
from ppos_api.deps import ContainerDep
from ppos_api.schemas import Out

router = APIRouter()

T = TypeVar("T")
# The speech program is waited for on threads of its own, never on those that answer requests.
_THREADS = ThreadPoolExecutor(max_workers=4, thread_name_prefix="ppos-speech")


async def _run(
    request: Request, speech: SpeechService, work: Callable[[Callable[[], bool]], T]
) -> T:
    """One at a time: a second one is refused at once. A browser that goes away (Cancel, Esc,
    another page, the tab closed) stops the program."""
    if speech.busy():
        raise BusyError(BUSY)
    given_up = threading.Event()

    async def watch() -> None:
        while (await request.receive())["type"] != "http.disconnect":
            pass
        given_up.set()

    watcher = asyncio.create_task(watch())
    try:
        return await asyncio.get_running_loop().run_in_executor(_THREADS, work, given_up.is_set)
    finally:
        watcher.cancel()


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
    request: Request,
    c: ContainerDep,
    note_id: str | None = Query(default=None, max_length=100),
    board_id: str | None = Query(default=None, max_length=100),
) -> SpeechTextOut:
    data = bytearray()
    async for chunk in request.stream():  # kept in memory; a too long one is not read to its end
        data += chunk
        if len(data) > MAX_WAV_BYTES:
            raise ValidationError("a recording holds 2 minutes at most")
    wav = bytes(data)
    words = await _run(request, c.speech, lambda gone: c.speech.text(wav, note_id, gone, board_id))
    return SpeechTextOut(text=words)


@router.post("/api/speech/test", response_model=SpeechTestOut)
async def test(request: Request, c: ContainerDep) -> SpeechTestOut:
    seconds = await _run(request, c.speech, c.speech.test)
    return SpeechTestOut(seconds=round(seconds, 1))
