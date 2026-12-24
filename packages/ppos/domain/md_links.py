"""One reading of a Markdown link, for places that show its words and not its address.

The text is read once from start to end. A pattern for a whole link would look for the end again
from every bracket, and a pasted log has thousands of them."""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from typing import NamedTuple

# an escaped character, a bracket, or the end of a paragraph (no link goes over it)
_TOKEN = re.compile(r"\\.|!?\[|\]|\n(?=[ \t\r]*\n)")
_ADDRESS = re.compile(r"\(\s*(<[^<>\n]*>|(?:\\.|[^\s()\\]|\([^\s()]*\))*)(?=[\s)])")
_TITLED = re.compile(r"\s+\"(?:\\.|[^\"\\\n])*\"\s*\)")

#: ``[[Title#Heading|shown]]`` and ``![[…]]``: group 1 the title, group 2 what is shown.
#: No bracket inside, as where links between notes are read (``wikilinks``).
WIKI = re.compile(r"!?\[\[([^\[\]|#\n]*)(?:#[^\[\]|\n]*)?(?:\|([^\[\]\n]*))?\]\]")

_KEPT = re.compile(r"/api/(?:notes|boards)/files/")  # a kept file or a picture
_STORED_CUT = re.compile(  # what is left of one whose other end was cut off
    r"\]?\(<?/api/(?:notes|boards)/files/[^)\s]*(?:\s+\"[^\"\n]*\")?\)?"
)


class Link(NamedTuple):
    start: int
    first: int  # where its words begin and end, still escaped
    last: int
    end: int
    address: str
    picture: bool

    @property
    def stored(self) -> bool:
        return _KEPT.match(self.address) is not None


def links(text: str) -> Iterator[Link]:
    """Links and pictures, an inner one before the one around it. The words may hold brackets:
    escaped ones as the editor writes them, or pairs. ``[[a]](b)`` is none."""
    ahead = {")": -1, "\n": -1}  # where the next one is, looked up once

    def following(char: str, at: int) -> int:
        if ahead[char] < at:
            found = text.find(char, at)
            ahead[char] = found if found >= 0 else len(text)
        return ahead[char]

    opened: list[tuple[int, int]] = []  # (start, start of the words)
    used = 0  # a link holds no link: the brackets below this one can only be pictures
    for token in _TOKEN.finditer(text):
        at, kind = token.start(), token[0]
        if kind == "\n":
            opened.clear()
        elif kind[-1] == "[" and kind[0] != "\\":
            opened.append(token.span())
        elif kind == "]" and opened:
            start, first = opened.pop()
            picture = text[start] == "!"
            inactive = len(opened) < used
            used = min(used, len(opened))
            address = None if inactive and not picture else _ADDRESS.match(text, at + 1)
            if address is None:
                continue
            link = address[1].strip("<>")
            wiki = text[first] == "[" and text[at - 1] == "]"  # but a file may be named "[[x]]"
            if wiki and not picture and not _KEPT.match(link):
                continue
            titled = _TITLED.match(text, address.end())
            end = titled.end() if titled else following(")", address.end()) + 1
            if end > len(text) or following("\n", address.end()) < end - 1:
                continue
            if not picture:
                used = len(opened)
            yield Link(start, first, at, end, link, picture)


def unwrap(
    text: str,
    which: Callable[[Link], bool] = lambda link: True,
    after: Callable[[Link], str] = lambda link: "",
) -> str:
    """The text with the words of these links in their place, ``after`` them what it says."""
    if "](" not in text:
        return text
    edits: list[tuple[int, int, str]] = []
    for link in links(text):
        if which(link):
            edits += [(link.start, link.first, ""), (link.last, link.end, after(link))]
    out: list[str] = []
    done = 0
    for a, b, put in sorted(edits):
        out += [text[done:a], put]
        done = b
    return "".join([*out, text[done:]])


def without_pictures(text: str) -> str:
    """The text without its pictures and their captions."""
    out: list[str] = []
    done = 0
    for a, b in sorted((link.start, link.end) for link in links(text) if link.picture):
        if a >= done:
            out.append(text[done:a])
            done = b
    return "".join([*out, text[done:]])


def stored_ranges(text: str) -> list[tuple[int, int]]:
    """Where links to kept files are, also one that begins before the text."""
    whole = [(link.start, link.end) for link in links(text) if link.stored]
    return whole + [m.span() for m in _STORED_CUT.finditer(text)]


def without_stored(text: str) -> str:
    """A piece cut out of a note, without the inner addresses of its files and pictures."""
    return _STORED_CUT.sub("", unwrap(text, lambda link: link.stored))
