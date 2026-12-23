"""The app being told to end (SIGTERM from a shutdown, a restart or an update; Ctrl+C): the local
tools it waits for are stopped at once, or the server would wait for them to finish."""

from __future__ import annotations

import signal
import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import FrameType
from typing import Any

from fastapi import FastAPI

from ppos.infrastructure import piped


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Listens in front of the server's own handlers, which are called as before."""
    previous: dict[signal.Signals, Any] = {}

    def told(number: int, frame: FrameType | None) -> None:
        piped.SHUTTING_DOWN.set()
        signum = signal.Signals(number)
        before = previous.get(signum)
        if callable(before):
            before(signum, frame)
        elif before == signal.SIG_DFL:
            signal.signal(signum, signal.SIG_DFL)
            signal.raise_signal(signum)

    piped.SHUTTING_DOWN.clear()
    if threading.current_thread() is threading.main_thread():  # only there may handlers be set
        for signum in (signal.SIGINT, signal.SIGTERM):
            previous[signum] = signal.signal(signum, told)
    try:
        yield
    finally:
        piped.stop_all()
        for signum, handler in previous.items():
            if signal.getsignal(signum) is told:
                signal.signal(signum, handler)
