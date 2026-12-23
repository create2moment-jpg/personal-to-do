"""How a picture is sent: a locked one must not stay in the browser."""

from __future__ import annotations

from fastapi import Request, Response

from ppos.bootstrap import Container

_SAFE = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"}


def picture(request: Request, name: str, data: bytes, mime: str, locked: bool) -> Response:
    if locked:
        return Response(data, media_type=mime, headers={**_SAFE, "Cache-Control": "no-store"})
    # the browser may keep it, but asks each time: it can be locked by then
    tag = f'"{name}"'  # the name is the hash of the content
    headers = {**_SAFE, "Cache-Control": "private, no-cache", "ETag": tag}
    if tag in request.headers.get("if-none-match", ""):
        return Response(status_code=304, headers=headers)
    return Response(data, media_type=mime, headers=headers)


def forget_cached_pictures(response: Response, c: Container) -> None:
    """The browser may hold copies from when they were open."""
    if c.pictures.has_any():
        response.headers["Clear-Site-Data"] = '"cache"'
