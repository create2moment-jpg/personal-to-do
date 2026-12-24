"""A browser that goes away before its answer also stops the model.

The server only hears that when somebody listens, and a request that waits for the model listens to
nobody. So for every small request that writes, the body is read here and the connection is then
listened to while the request is worked on. When it closes, the request's ``Stop`` cuts whatever
call to the model is under way."""

from __future__ import annotations

import asyncio

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ppos.ai.stop import Stop, current

_MOST = 1024 * 1024  # bigger requests are uploads: no model is asked for them


class StopOnLeave:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if not _small_write(scope):
            await self.app(scope, receive, send)
            return
        body: list[Message] = []
        while True:
            message = await receive()
            body.append(message)
            if message["type"] != "http.request" or not message.get("more_body"):
                break
        stop = Stop()
        gone = asyncio.Event()

        async def listen() -> Message:
            message = await receive()
            while message["type"] != "http.disconnect":
                message = await receive()
            gone.set()
            stop.stop()
            return message

        listener = asyncio.ensure_future(listen())

        async def replay() -> Message:
            if body:
                return body.pop(0)
            if not gone.is_set():  # who only asks "has it gone?" cancels this wait at once
                await gone.wait()
            return {"type": "http.disconnect"}

        token = current.set(stop)
        try:
            await self.app(scope, replay, send)
        finally:
            current.reset(token)
            listener.cancel()


def _small_write(scope: Scope) -> bool:
    if (
        scope["type"] != "http"
        or scope["method"] != "POST"
        or not scope["path"].startswith("/api/")
    ):
        return False
    headers = dict(scope["headers"])
    length = headers.get(b"content-length", b"0")
    return b"transfer-encoding" not in headers and length.isdigit() and int(length) <= _MOST
