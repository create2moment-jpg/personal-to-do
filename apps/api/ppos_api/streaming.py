"""Newline-delimited JSON as things happen, for work that must stop when nobody reads any more."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Generator, Mapping
from typing import Any

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse


def ndjson(request: Request, events: Generator[Mapping[str, Any]]) -> StreamingResponse:
    """One JSON object a line. A reader that leaves also stops the work: the step under way ends
    by itself, ``events`` is closed, and nothing more is asked, looked up or stored.

    Behind the app's middleware a stream that nobody reads is not cancelled by itself, so the
    connection is asked about before and after each step."""

    async def lines() -> AsyncIterator[bytes]:
        try:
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
