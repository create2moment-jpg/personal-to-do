"""A line of a note tied to a task (B-120): ``- [ ] Send figures [task](#/task/<id>)``.

The task is the truth: the box of such a line is read from the task. The letter in the text is
brought in line only when the note is saved anyway, and in exports. The form is the one of
``apps/web/src/lib/taskLinks.ts``.
"""

from __future__ import annotations

import re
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
    code = code_in(text)
    return [m for m in LINK.finditer(text) if not any(a <= m.start() < b for a, b in code)]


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


def _boxes(text: str) -> list[tuple[int, str]]:
    """(where the box letter is, task id) of every tied checklist line."""
    out: list[tuple[int, str]] = []
    done: set[int] = set()
    for m in _links(text):
        start = text.rfind("\n", 0, m.start()) + 1
        if start in done:
            continue  # the first link of a line is the one the box stands for
        box = BOX.match(text, start)
        if box:
            done.add(start)
            out.append((box.start(2), m[1]))
    return out


def set_boxes(text: str, done: Callable[[str], bool | None]) -> str:
    """The text with the box letters of tied lines as their tasks are. ``done(id)``: None leaves
    the letter. Nothing else changes."""
    chars: list[str] | None = None
    for at, task_id in _boxes(text):
        want = done(task_id)
        if want is None or (text[at] != " ") == want:
            continue
        chars = chars or list(text)
        chars[at] = "x" if want else " "
    return text if chars is None else "".join(chars)


def without_box_letters(text: str) -> str:
    """For comparing two texts: the letters of tied lines say nothing (the task does)."""
    return set_boxes(text, lambda _id: False)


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
