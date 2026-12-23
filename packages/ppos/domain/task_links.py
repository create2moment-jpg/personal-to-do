"""A line of a note tied to a task (B-120): ``- [ ] Send figures [task](#/task/<id>)``.

The task is the truth: the box of such a line is read from the task. The letter in the text is
brought in line only when the note is saved anyway, and in exports. The form is the one of
``apps/web/src/lib/taskLinks.ts``.
"""

from __future__ import annotations

import re
from bisect import bisect_right
from collections.abc import Callable
from datetime import datetime

from ppos.domain.text_format import code_in, words_only

LINK = re.compile(r"(?<!!)\[task\]\(#/task/([A-Za-z0-9_-]+)\)")
# a checklist line: the box is group 2
BOX = re.compile(r"((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(?=\][ \t])")
_MARK = re.compile(
    r"^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|#{1,6}[ \t]+)?"
)


def _links(text: str) -> list[re.Match[str]]:
    """The task links of a text, without those in code (there they are just letters)."""
    if "](#/task/" not in text:
        return []
    code = sorted(code_in(text))
    starts = [a for a, _ in code]

    def in_code(at: int) -> bool:
        i = bisect_right(starts, at) - 1
        return i >= 0 and at < code[i][1]

    return [m for m in LINK.finditer(text) if not in_code(m.start())]


def without_links(text: str) -> str:
    """The text as search holds it: without the characters of its task links."""
    out, last = [], 0
    for m in _links(text):
        out.append(text[last : m.start()])
        last = m.end()
    return "".join([*out, text[last:]])


def task_ids(text: str) -> list[str]:
    """The tasks a text is tied to, each once, in the order they appear."""
    return list(dict.fromkeys(m[1] for m in _links(text)))


# the names that begin a block of HTML in CommonMark: not <u> or <span>, which format a word
_BLOCKS = (
    "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|"
    "dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|"
    "hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|"
    "script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul"
)
# a line that begins a block of its own: it does not go on with the paragraph above it
_STARTS = re.compile(
    r"(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]|#{1,6}[ \t]|```|~~~|\||\r?$"
    r"|(?:(?:-[ \t]*)+|=+[ \t]*|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})\r?$"  # a rule or underline
    rf"|<(?:!|\?|/?(?:{_BLOCKS})(?=[\s/>]|$)))",
    re.IGNORECASE | re.MULTILINE,
)
_QUOTE = re.compile(r"(?:[ \t]*>)*")


def _depth(text: str, start: int) -> int:
    """How many quotes the line at ``start`` is in."""
    found = _QUOTE.match(text, start)
    return found.group().count(">") if found else 0


Seen = dict[int, "re.Match[str] | None"]  # line start -> the box its paragraph has


def _box_of(text: str, at: int, seen: Seen) -> re.Match[str] | None:
    """The box of the checklist item whose first paragraph holds ``at``: on that line, or above it
    when the line goes on after a line break (the editor draws the tie the same way). ``seen`` keeps
    what was found for each line, so a long paragraph is walked once, not once a link."""
    start = text.rfind("\n", 0, at) + 1
    walked: list[int] = []
    box = None
    while True:
        if start in seen:
            box = seen[start]
            break
        walked.append(start)
        if box := BOX.match(text, start):
            break
        if start == 0 or _STARTS.match(text, start):
            break
        above = text.rfind("\n", 0, start - 1) + 1
        if not text[above : start - 1].strip(" \t>\r"):
            break  # a blank line: another paragraph
        if _depth(text, above) != _depth(text, start):
            break  # a quote begins or ends between them
        start = above
    seen.update(dict.fromkeys(walked, box))
    return box


def boxes(text: str) -> list[tuple[int, str]]:
    """(where the box letter is, task id) of every tied checklist line."""
    out: list[tuple[int, str]] = []
    done: set[int] = set()
    seen: Seen = {}
    for m in _links(text):
        box = _box_of(text, m.start(), seen)
        if box and box.start() not in done:  # the first link of an item is the one it stands for
            done.add(box.start())
            out.append((box.start(2), m[1]))
    return out


def item_links(text: str, box_at: int) -> list[re.Match[str]]:
    """Every task link of the checklist item whose box letter is at ``box_at``."""
    seen: Seen = {}
    return [
        m
        for m in _links(text)
        if (box := _box_of(text, m.start(), seen)) and box.start(2) == box_at
    ]


def without_link(text: str, link: re.Match[str]) -> str:
    """The text without this one link and the space before it; a line that held nothing else goes
    with it, so that the paragraph is not cut in two."""
    start, end = link.start(), link.end()
    while start and text[start - 1] in " \t":
        start -= 1
    if start and text[start - 1] == "\n" and (end == len(text) or text[end] in "\r\n"):
        start -= 2 if text[start - 2 : start] == "\r\n" else 1
    return text[:start] + text[end:]


def set_boxes(text: str, done: Callable[[str], bool | None]) -> str:
    """The text with the box letters of tied lines as their tasks are. ``done(id)``: None leaves
    the letter. Nothing else changes."""
    chars: list[str] | None = None
    for at, task_id in boxes(text):
        want = done(task_id)
        if want is None or (text[at] != " ") == want:
            continue
        chars = chars or list(text)
        chars[at] = "x" if want else " "
    return text if chars is None else "".join(chars)


def without_box_letters(text: str, living: Callable[[str], bool]) -> str:
    """For comparing two texts: the letter of a line tied to a ``living`` task says nothing (the
    task does). With no such task (unknown here, or deleted) it is the owner's own text."""
    return set_boxes(text, lambda task_id: False if living(task_id) else None)


def box_done(done: bool, deleted_at: datetime | None, note_saved: datetime) -> bool | None:
    """What the box of a tied line shows: the task's state. A deleted task gives its last state
    only to a note not saved since; after that the letter is the owner's own again."""
    if deleted_at is not None and deleted_at <= note_saved:
        return None
    return done


def line_of(text: str, ids: set[str]) -> tuple[str, str] | None:
    """(task id, words) of the first line tied to one of these tasks (without marks and links)."""
    for m in _links(text):
        if m[1] in ids:
            start = text.rfind("\n", 0, m.start()) + 1
            end = text.find("\n", m.start())
            line = text[start : len(text) if end < 0 else end]
            line = _MARK.sub("", LINK.sub("", words_only(line)), count=1)
            line = re.sub(r"!?\[\[(?:[^\]\n|]*\|)?([^\]\n]*)\]\]", r"\1", line)
            return m[1], " ".join(line.split())[:200]
    return None
