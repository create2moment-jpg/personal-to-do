"""How a picture is sent: a locked one must not stay in the browser."""

from __future__ import annotations

from collections.abc import Callable

from fastapi import Request, Response

from ppos.bootstrap import Container
from ppos.domain.boards import IMAGE_NAME
from ppos.domain.pictures import Picture

_SAFE = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"}


def picture(
    request: Request, c: Container, p: Picture, read: Callable[[str], tuple[bytes, str, bool]]
) -> Response:
    # the browser may keep an open one, but asks each time: it can be locked by then
    tag = f'"{p.name}"'  # the name is the hash of the content, so nothing is read for a 304
    kept = {**_SAFE, "Cache-Control": "private, no-cache", "ETag": tag}
    known = request.headers.get("if-none-match", "")
    if tag in known and IMAGE_NAME.match(p.name) and c.pictures.is_open(p):
        return Response(status_code=304, headers=kept)
    data, mime, locked = read(p.name)
    headers = {**_SAFE, "Cache-Control": "no-store"} if locked else kept
    return Response(data, media_type=mime, headers=headers)


def forget_cached_pictures(response: Response, c: Container) -> None:
    """The browser may hold copies from when they were open."""
    if c.pictures.has_any():
        response.headers["Clear-Site-Data"] = '"cache"'
