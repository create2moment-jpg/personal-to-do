"""Stop, for a call to the model that is under way.

A call can wait for minutes inside one read: nothing can ask it to look up whether somebody still
wants the answer. So the request holds a ``Stop``, the call leaves its connection there, and who
notices that the reader left closes it from outside. The model server sees that and stops too."""

from __future__ import annotations

import contextlib
import http.client
import socket
import threading
import urllib.request
from contextvars import ContextVar
from typing import Any


class Stop:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._connections: list[socket.socket] = []
        self.stopped = False

    def hold(self, connection: socket.socket) -> None:
        with self._lock:
            self._connections.append(connection)
            late = self.stopped
        if late:
            _cut(connection)

    def stop(self) -> None:
        with self._lock:
            self.stopped = True
            held, self._connections = self._connections, []
        for connection in held:
            _cut(connection)


def _cut(connection: socket.socket) -> None:
    with contextlib.suppress(OSError):  # it has ended by itself
        connection.shutdown(socket.SHUT_RDWR)  # also wakes a read that waits on it


# the stop of the request that is being answered; a job in the background has none
current: ContextVar[Stop | None] = ContextVar("ai_stop", default=None)


def stopped() -> bool:
    stop = current.get()
    return stop is not None and stop.stopped


class _Held:
    """A connection that the request's ``Stop`` can cut."""

    sock: socket.socket

    def connect(self) -> None:
        super().connect()  # type: ignore[misc]
        stop = current.get()
        if stop is not None:
            stop.hold(self.sock)


class _Http(_Held, http.client.HTTPConnection):
    pass


class _Https(_Held, http.client.HTTPSConnection):
    pass


class HttpHandler(urllib.request.HTTPHandler):
    def http_open(self, req: urllib.request.Request) -> Any:
        return self.do_open(_Http, req)


class HttpsHandler(urllib.request.HTTPSHandler):
    def https_open(self, req: urllib.request.Request) -> Any:
        return self.do_open(_Https, req)
