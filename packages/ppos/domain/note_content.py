"""Taking a piece out of one note's Markdown and putting it into another one.

The other note's text is never read into an editor and written again: the piece goes between two of
its lines, everything around it stays as it is, byte for byte.
"""

from __future__ import annotations

import html
import os.path
import re
from collections import Counter
from dataclasses import dataclass

from ppos.domain.text_format import words_only
from ppos.domain.wikilinks import code_ranges, headings_at
from ppos.shared.errors import ValidationError

_FRONT = re.compile(r"\A\ufeff?---[ \t]*\r?\n.*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|\Z)", re.DOTALL)
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
_BULLET = re.compile(r"^([-*+]|\d{1,9}[.)])[ \t]")
_NUMBER = re.compile(r"^([\s>]*(?:[-*+][ \t]+)*)\d{1,9}[.)](?=\s)", re.MULTILINE)
_WORD = re.compile(r"[^\W_]+")


@dataclass(frozen=True)
class Part:
    """A heading of a note, as a place to put something under."""

    level: int
    text: str
    start: int


def front_matter_end(body: str) -> int:
    front = _FRONT.match(body)
    return front.end() if front else 0


def parts(body: str) -> list[Part]:
    """The headings a piece can go under (not the comments of the front matter)."""
    first = front_matter_end(body)
    return [Part(lv, text, at) for at, lv, text in headings_at(body) if at >= first]


def _end_of(body: str, under: int, whole: bool) -> int:
    """Where the text under a heading ends: before the next heading, or (``whole``) before the
    next one that is not a sub-heading of it."""
    all_ = parts(body)
    if not 0 <= under < len(all_):
        raise ValidationError("that heading is not in the note any more")
    level = all_[under].level
    after = (p.start for p in all_[under + 1 :] if not whole or p.level <= level)
    return next(after, len(body))


def open_at_end(text: str) -> bool:
    """A code block or a comment that is never closed would swallow whatever comes after it."""
    return bool(closer(text))


def closer(text: str) -> str:
    """The line that closes what is left open at the end of a text ("" when nothing is)."""
    fence = ""
    for line in text.splitlines():
        m = _FENCE.match(line)
        if fence:
            closes = m and m.group(1).startswith(fence) and not m.group(2).strip()
            fence = "" if closes else fence
        elif m and not (m.group(1)[0] == "`" and "`" in m.group(2)):
            fence = m.group(1)
    if fence:
        return fence
    code = code_ranges(text)
    marks = [
        m for m in re.finditer(r"<!--|-->", text) if not any(a <= m.start() < b for a, b in code)
    ]
    return "-->" if marks and marks[-1].group() == "<!--" else ""


def closed_box(box: str) -> str:
    """The text of a meeting's small box, with a code block or comment it leaves open closed: what
    comes after it in a note must not become part of it. "" when there is nothing in it."""
    said = box.strip("\n")
    for _ in range(2):
        if end := closer(said):
            said = f"{said}\n{end}"
    return said if said.strip() else ""


def _list_kind(line: str) -> str:
    m = _BULLET.match(line)
    if not m:
        return ""
    mark = m.group(1) if len(m.group(1)) == 1 else m.group(1)[-1]
    return mark + (" [ ]" if re.match(r"\[[ xX]\][ \t]", line[m.end() :]) else "")


def _same_list(above: str, piece: str) -> bool:
    """Two tight lists of one kind that meet become one tight list, not one with gaps."""
    block: list[str] = []
    for line in reversed(above.splitlines()):
        if not line.strip() or re.match(r" {0,3}#{1,6}\s", line):
            break
        block.insert(0, line)
    first = _list_kind(block[0]) if block else ""
    if not first or "\n\n" in piece.strip("\n"):
        return False
    tops = [x for x in (*block, *piece.splitlines()) if x and not x[0].isspace()]
    return all(_list_kind(x) == first for x in tops)


def _ends_in_list(above: str) -> bool:
    """Is the last block of the text a list (so that indented text after it would join it)?"""
    flush = False  # a line with no indent has been passed
    for line in reversed(above.splitlines()):
        if _BULLET.match(line):
            return True
        if not line.strip():
            if flush:
                return False
        elif not line[0].isspace():
            flush = True
    return False


def _outdent(piece: str) -> str:
    """``piece`` without the indent that would make it part of a list above it. Indented code
    stays code (fenced); no line loses anything but blanks at its start."""
    lines = piece.split("\n")
    if not lines[0][:1].isspace():
        return piece
    common = os.path.commonprefix([x[: len(x) - len(x.lstrip())] for x in lines if x.strip()])  # noqa: RUF071 (blanks, not paths)
    lines = [x[len(common) :] if x.startswith(common) else x.lstrip() for x in lines]
    if len(common.expandtabs(4)) >= 4 and not _BULLET.match(lines[0].lstrip()):
        fence = "```"
        while any(x.lstrip().startswith(fence) for x in lines):
            fence += "`"
        return "\n".join([fence, *lines, fence])
    for i, line in enumerate(lines):  # a first line indented more than the rest
        if line.strip() and not line[0].isspace():
            break
        lines[i] = line.lstrip()
    return "\n".join(lines)


def insert(body: str, piece: str, under: int | None = None) -> str:
    """``piece`` as blocks of its own at the end of ``body``, or at the end of what is under a
    heading (its number in ``parts``). A piece that begins with a heading goes after the
    sub-headings, any other one before them, so it stays with the text of that heading."""
    crlf = "\r\n" in body
    piece = piece.replace("\r\n", "\n").strip("\n")
    first = parts(piece)
    whole = bool(first) and not piece[: first[0].start].strip()
    at = len(body) if under is None else _end_of(body, under, whole)
    above, below = body[:at], body[at:]
    if open_at_end(above):
        raise ValidationError(
            "the text there ends in a code block or comment that is never closed:"
            " close it first, or choose another place"
        )
    # The piece goes right after the last line with text; what is blank after that line stays
    # behind the piece. So every character of the note is still there, in the same order.
    front = _FRONT.match(body)
    end = len(above.rstrip())
    end = above.find("\n", end) if "\n" in above[end:] else len(above)
    if front and end < front.end():
        end = len(above[: front.end()].rstrip("\r\n"))
    if not above.strip("\ufeff \t\r\n"):
        end = len(above) - len(above.lstrip("\ufeff"))
    if above[end - 1 : end + 1] == "\r\n":
        end -= 1
    head, blank = above[:end], above[end:]
    if _ends_in_list(head):
        piece = _outdent(piece)
    gap = "" if not head.strip("\ufeff") else "\n" if _same_list(head, piece) else "\n\n"
    more = "\n" * (2 - blank.count("\n")) if below else ""
    text = gap + piece
    if crlf:
        text, more = text.replace("\n", "\r\n"), more.replace("\n", "\r\n")
    out = head + text + blank + more + below
    if not front and _FRONT.match(out):  # a line across the page, not the start of front matter
        out = out.replace("---", "***", 1)
    return out


def words(text: str) -> Counter[str]:
    """The words of a Markdown text, each as often as it is there. The numbers of a numbered list
    are not words: they count again where the list goes."""
    return Counter(_WORD.findall(html.unescape(_NUMBER.sub(r"\1", words_only(text))).casefold()))


def lost_words(before: str, *after: str, added: str = "") -> list[str]:
    """Words of ``before`` that are in none of the texts ``after`` (``added`` is new in them)."""
    there: Counter[str] = Counter()
    for text in after:
        there += words(text)
    there.subtract(words(added))
    return sorted((words(before) - there).keys())
