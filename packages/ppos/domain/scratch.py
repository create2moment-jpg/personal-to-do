"""Scratchpad: plain-text pads for drafts and copied commands.

The body is kept exactly as received (tabs, trailing spaces, blank lines, CRLF, Unicode):
nothing here trims, wraps or converts line endings. The browser editor holds line breaks as LF
(a textarea turns a pasted CRLF into LF); the server stores whatever bytes it is given.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from ppos.shared.errors import ValidationError

MAX_BODY_BYTES = 1_048_576  # 1 MB of UTF-8
MAX_TITLE = 200
PREVIEW_CHARS = 200
STALE_DAYS = 30  # untouched this long: archived (nothing is ever deleted automatically)


def check_body(body: str) -> None:
    size = len(body.encode("utf-8", "surrogatepass"))
    if size > MAX_BODY_BYTES:
        raise ValidationError(
            f"This pad is too large to save ({size / 1_048_576:.1f} MB; the limit is 1 MB). "
            "Move some of the text into another pad."
        )


def clean_title(title: str) -> str:
    return " ".join(title.split())[:MAX_TITLE]


@dataclass
class ScratchPad:
    id: str
    title: str
    body: str
    position: float
    created_at: datetime
    updated_at: datetime
    archived_at: datetime | None = None
    deleted_at: datetime | None = None
    rev: int = 1

    @property
    def preview(self) -> str:
        return self.body[:PREVIEW_CHARS]
