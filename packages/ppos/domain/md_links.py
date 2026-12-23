"""One reading of a Markdown link, for places that show its words and not its address."""

from __future__ import annotations

import re

_PLAIN = r"(?:\\.|[^\[\]\\])"
# the words may hold brackets: escaped ones as the editor writes them, or pairs two deep
LINK_WORDS = rf"(?:{_PLAIN}|\[(?:{_PLAIN}|\[{_PLAIN}*\])*\])*"
_ADDRESS = r"\(\s*(<[^<>\n]*>|(?:\\.|[^\s()\\]|\([^\s()]*\))*)(?:\s[^)]*)?\)"
# group 1: the words, still escaped; group 2: the address. Not a picture, not ``[[a]](b)``
LINK = re.compile(rf"(?<![!\\])\[(?!\[)({LINK_WORDS})\]{_ADDRESS}")
IMAGE = re.compile(rf"!\[((?:\\.|[^\]\\])*)\]{_ADDRESS}")

# a kept file or a picture in a piece of text: its words, not its address
STORED = re.compile(rf"!?\[({LINK_WORDS})\]\(/api/(?:notes|boards)/files/[^)\s]*(?:\s[^)]*)?\)")
_STORED_CUT = re.compile(  # what is left of one whose other end was cut off
    r"\]?\(/api/(?:notes|boards)/files/[^)\s]*(?:\s+\"[^\"]*\")?\)?"
)


def without_stored(text: str) -> str:
    """A piece cut out of a note, without the inner addresses of its files and pictures."""
    return _STORED_CUT.sub("", STORED.sub(r"\1", text))
