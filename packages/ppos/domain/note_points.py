"""The checklist lines of a note (B-121, open points).

Made from the plain Markdown and never written back, except for the one box letter of a tick the
owner makes. A line in code or in front matter is not a checklist line.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Iterator
from dataclasses import dataclass

from ppos.domain.notes import front_matter_end, preview
from ppos.domain.task_links import BOX, boxes, task_ids
from ppos.domain.text_format import code_in
from ppos.domain.wikilinks import parse_links

_HEADING = re.compile(r"(?:[ \t]*>)*[ \t]{0,3}#{1,6}[ \t]+(.*)")
_LINE = re.compile(r"[^\n]*")
WORDS = 400  # how much of a line a list shows


@dataclass(frozen=True)
class Point:
    position: int  # among the checklist lines of the note that have words
    heading: str
    text: str  # without marks, brackets and the task link
    done: bool  # the letter in the box
    task: str | None
    digest: str  # of the whole line, to find it again
    names: tuple[str, ...]  # title keys of the [[links]] in the line, one for each link
    box_at: int  # where the box letter is in the text


def digest_of(line: str) -> str:
    return hashlib.sha256(line.encode("utf-8", "surrogatepass")).hexdigest()[:16]


def lines(body: str) -> Iterator[tuple[int, str, str]]:
    """(where, line, heading above it) for the lines that are neither code, front matter, empty
    nor headings."""
    code = code_in(body)
    front = front_matter_end(body)
    heading = ""
    in_code = 0  # the first range of code that does not end before the line
    for found in _LINE.finditer(body):
        start, line = found.start(), found.group()
        if start < front or not line:
            continue
        while in_code < len(code) and code[in_code][1] <= start:
            in_code += 1
        if in_code < len(code) and code[in_code][0] <= start:
            continue
        if "#" in line and (title := _HEADING.match(line)):
            heading = preview(title[1], limit=WORDS)
            continue
        yield start, line, heading


def points(body: str) -> list[Point]:
    if "[" not in body:
        return []
    tied = dict(boxes(body))  # a link after a line break inside the item is the item's too
    out: list[Point] = []
    for start, line, heading in lines(body):
        box = BOX.match(line)
        if not box:
            continue
        rest = line[box.end() + 1 :]
        text = preview(rest, limit=WORDS)
        if not text:
            continue
        tasks = task_ids(rest)
        out.append(
            Point(
                position=len(out),
                heading=heading,
                text=text,
                done=box[2] != " ",
                task=tied.get(start + box.start(2), tasks[0] if tasks else None),
                digest=digest_of(line),
                names=tuple(link.key for link in parse_links(rest)),
                box_at=start + box.start(2),
            )
        )
    return out


def ticked(body: str, point: Point) -> str:
    """The text with this one box ticked."""
    return body[: point.box_at] + "x" + body[point.box_at + 1 :]
