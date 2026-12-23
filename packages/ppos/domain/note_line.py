"""A line sent to a note without opening it (B-127): the grammar and where the line goes.

    log: text                        today's journal, under "Log", with the time
    >Note title: text                the end of that note
    >Note title #Heading: text       under that heading

Titles and headings may hold ":" or "#" themselves: the longest one that exists wins.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Sequence
from dataclasses import dataclass

from ppos.domain.note_content import front_matter_end, insert, open_at_end, parts
from ppos.shared.errors import ValidationError

LOG_HEADING = "Log"

_LOG = re.compile(r"^\s*log\s*:\s*(.*)$", re.IGNORECASE | re.DOTALL)
_TO = re.compile(r"^\s*>\s*(.*)$", re.DOTALL)
_COLON = re.compile(r"\s*:(.*)$", re.DOTALL)
_HASH = re.compile(r"\s+#\s*(.*)$", re.DOTALL)
_UNDERLINE = re.compile(r" {0,3}(=+|-+)[ \t]*$")
# "[ ]", "[x]" or "[]" at the start, and only when a space follows: "[x](url)" is a link
_BOX = re.compile(r"^(?:[-*+]\s+)?\[( |x|X)?\](?=\s|$)\s*(.*)$")
_MARK = "\ue000"


@dataclass(frozen=True)
class Target:
    """What stands after ">". ``text`` is None while no colon ends the target yet."""

    title: str
    heading: str | None
    text: str | None
    known: bool  # ``title`` is one of the titles that exist


def log_text(line: str) -> str | None:
    m = _LOG.match(line)
    return m.group(1).strip() if m else None


def to_rest(line: str) -> str | None:
    m = _TO.match(line)
    return m.group(1) if m else None


def _leading(rest: str, names: Sequence[str]) -> tuple[str, str] | None:
    """The longest of ``names`` that ``rest`` begins with and that a colon or " #" follows."""
    for name in sorted({n for n in names if n}, key=len, reverse=True):
        if rest[: len(name)].casefold() != name.casefold():
            continue
        tail = rest[len(name) :]
        if not tail or _COLON.match(tail) or _HASH.match(tail):
            return name, tail
    return None


def split_target(rest: str, titles: Sequence[str], headings_of: dict[str, list[str]]) -> Target:
    """``rest`` read against the titles there are; ``headings_of`` is keyed by casefolded title."""
    hit = _leading(rest, titles)
    if hit is None:
        head, colon, text = rest.partition(":")
        title, hashed, heading = head.partition(" #")
        return Target(
            title.strip(),
            heading.strip() if hashed else None,
            text.strip() if colon else None,
            False,
        )
    title, tail = hit
    if m := _COLON.match(tail):
        return Target(title, None, m.group(1).strip(), True)
    if not (m := _HASH.match(tail)):
        return Target(title, None, None, True)
    after = m.group(1)
    found = _leading(after, headings_of.get(title.casefold(), []))
    if found is not None:
        heading, rest_of = found
        found_colon = _COLON.match(rest_of)
        return Target(title, heading, found_colon.group(1).strip() if found_colon else None, True)
    heading, sep, text = after.partition(":")
    return Target(title, heading.strip(), text.strip() if sep else None, True)


def as_line(text: str, clock: str | None = None) -> str:
    """One list line. A task stays a task; a line that brings its own marker keeps it. A comment or
    code block it opens and never closes is written so that it stays words: it must not swallow
    the lines after it."""
    text = " ".join(text.split())
    stamp = f"{clock} " if clock else ""
    box = _BOX.match(text)
    words = box.group(2) if box else re.sub(r"^[-*+]\s+", "", text)
    if words.startswith(("```", "~~~")):
        words = "\\" + words
    line = f"- [{box.group(1) or ' '}] {stamp}{words}" if box else f"- {stamp}{words}"
    return line.replace("<!--", "&lt;!--") if open_at_end(line) else line


def place_at(
    body: str, line: str, under: int | None, first: bool, new_heading: str = ""
) -> tuple[str, int]:
    """``place``, and where in the result the line begins."""
    marked = place(body, line + _MARK, under, first, new_heading)
    at = marked.index(line + _MARK)
    return marked[: at + len(line)] + marked[at + len(line) + 1 :], at


def place(body: str, line: str, under: int | None, first: bool, new_heading: str = "") -> str:
    """``body`` with ``line`` first or last under heading number ``under`` (None: the whole note).
    With ``new_heading`` the heading is made at the end of the note, the line under it."""
    if new_heading:
        return insert(body, f"## {new_heading}\n\n{line}")
    if not first:
        return insert(body, line, under)
    crlf = "\r\n" in body
    if under is None:
        at = front_matter_end(body)
    else:
        all_ = parts(body)
        if not 0 <= under < len(all_):
            raise ValidationError("that heading is not in the note any more")
        at = _after_heading(body, all_[under].start)
    head, rest = body[:at], body[at:].lstrip("\r\n")
    eol = "\r\n" if crlf else "\n"
    above = head.rstrip("\r\n")
    out = above + eol + eol + line if above else line
    if rest:
        joins = bool(re.match(r"[-*+][ \t]", rest))
        out += (eol if joins else eol + eol) + rest
    else:
        out += head[len(above) :] and eol
    return out


def _after_heading(body: str, start: int) -> int:
    """Where the line(s) of the heading that begins at ``start`` end."""

    def end_of(at: int) -> int:
        nl = body.find("\n", at)
        return len(body) if nl < 0 else nl + 1

    at = end_of(start)
    if body[start:].startswith("#"):
        return at
    while at < len(body):  # an underlined heading: up to and including its line of = or -
        nxt = end_of(at)
        if _UNDERLINE.match(body[at:nxt].rstrip("\r\n")):
            return nxt
        at = nxt
    return at


def _whole_lines(body: str, line: str) -> list[int]:
    return [m.start() for m in re.finditer(rf"^{re.escape(line)}\r?$", body, re.MULTILINE)]


def stamp_of(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:16]


@dataclass(frozen=True)
class Spot:
    """Where a line was written: its place, what was above it, and how often those words stood
    in the note then. No words of the note are kept."""

    at: int
    above: str
    count: int

    @classmethod
    def of(cls, body: str, line: str, at: int) -> Spot:
        return cls(at, stamp_of(body[:at]), len(_whole_lines(body, line)))


def take_out(body: str, line: str, spot: Spot) -> str | None:
    """``body`` without that very line, or None when it is not certain which one it is."""
    spots = _whole_lines(body, line)
    if len(spots) < spot.count:
        return None  # it, or a twin of it, is gone: which one cannot be told
    if spot.at in spots and stamp_of(body[: spot.at]) == spot.above:
        at = spot.at
    elif spot.count == 1 and len(spots) == 1:
        at = spots[0]
    else:
        return None
    nl = body.find("\n", at)
    if nl < 0:
        return body[:at].rstrip("\r\n")
    above, below = body[:at], body[nl + 1 :]
    # a line that stood alone between blank lines leaves one blank line behind, not two
    if above.endswith(("\n\n", "\r\n\r\n")) or not above:
        below = re.sub(r"^\r?\n", "", below)
    return above + below
