"""The formatting tags of a note (B-102): what is underlined, coloured, in another font or size, or
aligned is written with these few fixed HTML tags. Search, previews, the AI and everything else
that wants the words reads the text without them.

The list is the one of ``apps/web/src/lib/noteFormats.ts`` and of the search triggers in migration
0043 (a test compares them). Any other tag in a note is text the person wrote: it is not touched.
"""

from __future__ import annotations

import re

COLORS = (
    "gray", "crimson", "chocolate", "darkgoldenrod", "seagreen",
    "darkcyan", "royalblue", "mediumorchid", "deeppink",
)  # fmt: skip
FONTS = ("serif", "monospace", "cursive")
SIZES = ("0.85em", "1.25em", "1.5em", "2em")
ALIGNS = ("center", "right", "justify")

TAGS: tuple[str, ...] = (
    *(f'<span style="display: block; text-align: {a}">' for a in ALIGNS),
    *(f'<span style="font-family: {f}">' for f in FONTS),
    *(f'<span style="font-size: {s}">' for s in SIZES),
    *(f'<span style="color: {c}">' for c in COLORS),
    "<u>",
    "</u>",
    "</span>",
)
_TAG = re.compile("|".join(re.escape(t) for t in TAGS))
_CUT = re.compile(r'<(?:/?(?:s(?:p(?:an?)?)?|u)?|span [^<>"]*(?:"[^<>"]*"?)?)\Z')


def words_only(text: str) -> str:
    """The Markdown without its formatting tags."""
    return _TAG.sub("", text) if "</" in text else text


def words_of_start(text: str) -> str:
    """The same for a text that was cut off somewhere, maybe in the middle of a tag."""
    return _CUT.sub("", _TAG.sub("", text)) if "<" in text else text


def tag_ranges(text: str) -> list[tuple[int, int]]:
    return [m.span() for m in _TAG.finditer(text)] if "</" in text else []
