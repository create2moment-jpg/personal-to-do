"""Speaking instead of typing (B-141, B-178). The sound arrives in the body, goes to the speech
engine on this computer and is dropped; it is written nowhere.

``POST /api/speech/text?stream=true`` answers one JSON object a line: ``{"part": …}`` for each
finished piece, then ``{"text": …}`` with the whole (both with ``"missed": true`` when something
said there was not understood), or ``{"error": …, "detail": …}`` when it fails
after the first piece. A failure before the first piece is answered as without ``stream``."""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import AsyncIterator, Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Literal, TypeVar

from fastapi import APIRouter, Query, Request
from fastapi.responses import Response, StreamingResponse

from ppos.application.speech import BUSY, SpeechService
from ppos.infrastructure.speech import MAX_SECONDS, NOTE_SECONDS, max_wav_bytes, too_long
from ppos.shared.errors import BusyError, PposError, ValidationError
from ppos_api.deps import ContainerDep
from ppos_api.schemas import Out

router = APIRouter()

T = TypeVar("T")
# The speech engine is waited for on threads of its own, never on those that answer requests.
_THREADS = ThreadPoolExecutor(max_workers=4, thread_name_prefix="ppos-speech")


async def _listen(request: Request, given_up: threading.Event) -> None:
    while (await request.receive())["type"] != "http.disconnect":
        pass
    given_up.set()


async def _run(
    request: Request, speech: SpeechService, work: Callable[[Callable[[], bool]], T]
) -> T:
    """One at a time: a second one is refused at once. A browser that goes away (Cancel, Esc,
    another page, the tab closed) stops the engine."""
    if speech.busy():
        raise BusyError(BUSY)
    given_up = threading.Event()
    watcher = asyncio.create_task(_listen(request, given_up))
    try:
        return await asyncio.get_running_loop().run_in_executor(_THREADS, work, given_up.is_set)
    finally:
        watcher.cancel()


def _line(key: str, words: str, missed: bool) -> dict[str, Any]:
    return {key: words, "missed": True} if missed else {key: words}


async def _stream(
    request: Request,
    speech: SpeechService,
    work: Callable[[Callable[[], bool], Callable[[str, bool], None]], str],
) -> StreamingResponse:
    """The same, with each finished piece sent on. The answer begins with the first of them, so
    that what is refused (busy, locked, switched off) is refused with its status."""
    if speech.busy():
        raise BusyError(BUSY)
    loop = asyncio.get_running_loop()
    said: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()
    given_up = threading.Event()

    def say(kind: str, value: Any) -> None:
        loop.call_soon_threadsafe(said.put_nowait, (kind, value))

    def run() -> None:
        lost = False

        def part(words: str, missed: bool) -> None:
            nonlocal lost
            lost = lost or missed
            say("part", _line("part", words, missed))

        try:
            words = work(given_up.is_set, part)
            say("text", _line("text", words, lost))
        except Exception as exc:
            say("error", exc)

    watcher = asyncio.create_task(_listen(request, given_up))

    def leave() -> None:
        given_up.set()
        watcher.cancel()

    try:
        loop.run_in_executor(_THREADS, run)
        first = await said.get()
    except BaseException:
        leave()
        raise
    if first[0] == "error":
        leave()
        raise first[1]

    async def lines() -> AsyncIterator[bytes]:
        kind, value = first
        try:
            while True:
                if kind == "error":
                    known = isinstance(value, PposError)
                    line = {
                        "error": type(value).__name__ if known else "Error",
                        "detail": str(value) if known else "it failed",
                    }
                else:
                    line = value
                yield (json.dumps(line) + "\n").encode()
                if kind != "part":
                    return
                kind, value = await said.get()
        finally:
            leave()

    return StreamingResponse(
        lines(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"}
    )


class SpeechInstallOut(Out):
    state: Literal["idle", "installing", "fetching", "checking", "failed"]
    done: int
    total: int
    why: str


class SpeechStatusOut(Out):
    enabled: bool
    available: bool
    program: str
    model: str
    folder: str
    engine: str
    engines: list[str]
    can_install: bool
    engine_installed: bool
    installed: bool
    install: SpeechInstallOut


class SpeechTextOut(Out):
    text: str
    missed: bool  # something said was not understood


class SpeechTestOut(Out):
    seconds: float


def _status(speech: SpeechService) -> SpeechStatusOut:
    s = speech.status()
    return SpeechStatusOut(
        enabled=s.enabled,
        available=s.available,
        program=s.program,
        model=s.model,
        folder=s.folder,
        engine=s.engine,
        engines=list(s.engines),
        can_install=s.can_install,
        engine_installed=s.engine_installed,
        installed=s.installed,
        install=SpeechInstallOut(
            state=s.install.state,  # type: ignore[arg-type]
            done=s.install.done,
            total=s.install.total,
            why=s.install.why,
        ),
    )


@router.get("/api/speech", response_model=SpeechStatusOut)
def status(c: ContainerDep) -> SpeechStatusOut:
    return _status(c.speech)


@router.post("/api/speech/install", response_model=SpeechStatusOut)
def install(c: ContainerDep) -> SpeechStatusOut:
    """Fetch the model (about 490 MB from github.com). Only ever on this request."""
    c.speech.install()
    return _status(c.speech)


@router.delete("/api/speech/install", response_model=SpeechStatusOut)
def cancel_install(c: ContainerDep) -> SpeechStatusOut:
    c.speech.cancel_install()
    return _status(c.speech)


@router.post("/api/speech/text", response_model=SpeechTextOut)
async def text(
    request: Request,
    c: ContainerDep,
    note_id: str | None = Query(default=None, max_length=100),
    board_id: str | None = Query(default=None, max_length=100),
    kind: Literal["voice-note"] | None = Query(default=None),
    stream: bool = False,
) -> SpeechTextOut | Response:
    note = kind == "voice-note"
    seconds = NOTE_SECONDS if note else MAX_SECONDS
    most = max_wav_bytes(seconds)
    if c.speech.busy():  # said before up to 20 MB of sound is read for nothing
        raise BusyError(BUSY)
    data = bytearray()
    async for chunk in request.stream():  # kept in memory; a too long one is not read to its end
        data += chunk
        if len(data) > most:
            raise ValidationError(too_long(seconds))
    wav = bytes(data)

    lost: list[bool] = []

    def words(gone: Callable[[], bool], part: Callable[[str, bool], None] | None = None) -> str:
        part = part or (lambda _words, missed: lost.append(missed))
        return c.speech.text(wav, note_id, gone, board_id, note, part)

    if stream:
        return await _stream(request, c.speech, words)
    heard = await _run(request, c.speech, words)
    return SpeechTextOut(text=heard, missed=any(lost))


@router.post("/api/speech/test", response_model=SpeechTestOut)
async def test(request: Request, c: ContainerDep) -> SpeechTestOut:
    seconds = await _run(request, c.speech, c.speech.test)
    return SpeechTestOut(seconds=round(seconds, 1))
