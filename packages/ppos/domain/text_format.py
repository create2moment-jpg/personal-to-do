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


_FENCE = re.compile(r"((?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*)(`{3,}|~{3,})(.*)", re.DOTALL)
_SPAN = re.compile(r"(?<!`)(?<!(?<!\\)\\)(`+)(?!`)(?:(?!\n[ \t>]*\r?\n)[\s\S])*?(?<!`)\1(?!`)")
_LIST = re.compile(r"[ \t>]*(?:[-*+]|\d{1,9}[.)])[ \t]")


def _code(text: str) -> list[tuple[int, int]]:
    """Where the code is: fenced and indented blocks and `code` in a line. A tag in it is what the
    code says, not a format. (The same steps as ``codeIn`` in noteFormats.ts.)"""
    out: list[tuple[int, int]] = []
    fence, quoted = "", False
    at = start = 0  # start: of the text since the last block of code
    blank, listed, indented = True, False, False

    def spans(end: int) -> None:
        out.extend((start + m.start(), start + m.end()) for m in _SPAN.finditer(text[start:end]))

    for line in re.findall(r"[^\n]*\n|[^\n]+", text):
        end = at + len(line)
        m = _FENCE.match(line)
        if fence and quoted and not line.lstrip().startswith(">"):
            fence, start = "", at
        if fence:
            out.append((at, end))
            bare = line.strip(" \t>\r\n")
            if bare.startswith(fence) and not bare.strip(fence[0]):
                fence = ""
            start = end
        elif m and not (m[2][0] == "`" and "`" in m[3]):
            spans(at)
            fence, quoted = m[2], ">" in m[1]
            out.append((at, end))
            start = end
        elif not line.strip():
            blank = True
            at = end
            continue
        elif (blank or indented) and not listed and re.match(r" {4}| {0,3}\t", line):
            spans(at)
            indented = True
            out.append((at, end))
            start = end
        else:
            indented = False
            listed = bool(_LIST.match(line)) or (listed and (not blank or line[0] in " \t"))
        blank = False
        at = end
    spans(len(text))
    return out


def code_in(text: str) -> list[tuple[int, int]]:
    """Where the code of a note is (fenced, indented and inline)."""
    return _code(text) if re.search(r"`|~~~|^[ \t]", text, re.MULTILINE) else []


def _tags(text: str) -> list[re.Match[str]]:
    """The formatting tags of a text, without those in code."""
    found = list(_TAG.finditer(text))
    if not found or not re.search(r"`|~~~|^[ \t]", text, re.MULTILINE):
        return found
    code = _code(text)
    return [m for m in found if not any(a <= m.start() < b for a, b in code)]


def _without_tags(text: str) -> str:
    out, last = [], 0
    for m in _tags(text):
        out.append(text[last : m.start()])
        last = m.end()
    return "".join([*out, text[last:]])


def words_only(text: str) -> str:
    """The Markdown without its formatting tags; code stays as it is."""
    return _without_tags(text) if "</" in text else text


def words_of_start(text: str) -> str:
    """The same for a text that was cut off somewhere, maybe in the middle of a tag."""
    return _CUT.sub("", _without_tags(text)) if "<" in text else text


def tag_ranges(text: str) -> list[tuple[int, int]]:
    return [m.span() for m in _tags(text)] if "</" in text else []
