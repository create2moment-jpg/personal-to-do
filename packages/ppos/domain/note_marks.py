"""Marks on a line of a note (B-155): important, question, decision, follow up.

A mark is a word in braces at the start of the line's own text, after the list mark and the box:
``- [ ] {question} Who owns the index?``. It reads the same in any editor and travels with the
note. A question or a follow up that is done says so: ``{question done}``.

The marked lines are kept in ``note_points`` (B-121) beside the checklist lines, with a position
below zero (``-1`` for the first marked line). Such a row holds the marks in front of its words,
and ``done`` says that the line is a checklist line too.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from ppos.domain.note_points import WORDS, digest_of, lines
from ppos.domain.notes import preview
from ppos.domain.task_links import BOX
from ppos.domain.wikilinks import parse_links

KINDS = ("important", "question", "decision", "follow up")
CAN_BE_DONE = ("question", "follow up")

_MARK = r"\{(?:important|decision|(?:question|follow up)(?: done)?)\}"
# what may stand before the first mark: quote signs, a list mark, a box (also escaped), and the
# signs that open a format around the whole line (bold, an alignment or colour tag); sign by sign,
# or a row of stars could be split in too many ways
_OPENS = r'(?:<span style="[^"<>\n]*">|<u>|~~|==|[*_])*'
AT_START = re.compile(
    r"(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:\\?\[[ xX]\\?\][ \t]+)?"
    rf"{_OPENS}((?:{_MARK}(?:[ \t]+|\r?$|(?=\{{)))+)"
)
_ONE = re.compile(_MARK)


@dataclass(frozen=True)
class Marked:
    position: int  # among the marked lines of the note
    heading: str
    text: str  # the words, without marks
    marks: tuple[str, ...]  # "important", "question done", … as written
    checklist: bool  # the line is a checklist line too
    digest: str
    names: tuple[str, ...]  # title keys of the [[links]] in the line
    at: int  # where the first mark starts in the text


def split(marks: tuple[str, ...]) -> list[tuple[str, bool]]:
    """(kind, done) for each mark."""
    return [(m.removesuffix(" done"), m.endswith(" done")) for m in marks]


def marked(body: str) -> list[Marked]:
    if "{" not in body:
        return []
    out: list[Marked] = []
    for start, line, heading in lines(body):
        found = AT_START.match(line)
        if not found:
            continue
        rest = line[found.end() :]
        text = preview(rest, limit=WORDS)
        if not text:
            continue
        out.append(
            Marked(
                position=len(out),
                heading=heading,
                text=text,
                marks=tuple(m[1:-1] for m in _ONE.findall(found[1])),
                checklist=BOX.match(line) is not None,
                digest=digest_of(line),
                names=tuple(link.key for link in parse_links(rest)),
                at=start + found.start(1),
            )
        )
    return out


def with_done(body: str, line: Marked, kind: str, done: bool) -> str:
    """The text with this one mark of this one line said done, or open again."""
    old = "{" + kind + ("" if done else " done") + "}"
    end = body.find("\n", line.at)
    at = body.find(old, line.at, len(body) if end < 0 else end)
    if at < 0:
        return body
    return body[:at] + "{" + kind + (" done" if done else "") + "}" + body[at + len(old) :]
