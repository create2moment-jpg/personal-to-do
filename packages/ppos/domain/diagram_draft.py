"""What the local model answers when asked for a drawing: only ever text for the Draw panel.

The text is checked by the reader of the web app (``lib/diagramText.ts``); here only the wrapping a
model likes to add is taken off.
"""

from __future__ import annotations

import re

MAX_SOURCE = 6000  # as the web app's reader
MAX_PROPOSALS = 3
MAX_TITLE = 80

_FENCE = re.compile(r"```[\w-]*[ \t]*\n(.*?)(?:^[ \t]*```|\Z)", re.DOTALL | re.MULTILINE)
_HEAD = re.compile(r"^[ \t]*={3,}[ \t]*(.*?)[ \t=]*$", re.MULTILINE)


def draft_text(answer: str) -> str | None:
    """The diagram text in an answer: what a code fence holds, else the whole answer."""
    answer = answer.replace("\r\n", "\n")
    m = _FENCE.search(answer)
    text = (m.group(1) if m else answer).strip("\n").rstrip()
    if not text.strip() or len(text) > MAX_SOURCE or "\x00" in text:
        return None
    return text


def proposals(answer: str) -> list[tuple[str, str]]:
    """At most three (title, text) pairs from the parts that start with a ``===`` line."""
    parts = _HEAD.split(answer.replace("\r\n", "\n"))
    out: list[tuple[str, str]] = []
    for title, body in zip(parts[1::2], parts[2::2], strict=False):
        text = draft_text(body)
        if text is not None and all(text != t for _, t in out):
            out.append((" ".join(title.split())[:MAX_TITLE] or "Another way", text))
    return out[:MAX_PROPOSALS]
