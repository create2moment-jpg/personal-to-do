"""A review or development dialogue (B-180, step 3): the occasion, what the owner typed for it,
and how that is written into its note. Everything typed is one small document (``content``), so
that it can be encrypted as a whole while the note of the occasion is locked."""

from __future__ import annotations

import html
import json
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any

from ppos.domain.note_content import parts
from ppos.domain.note_refresh import add_news, write
from ppos.domain.wikilinks import heading_key
from ppos.shared.errors import ValidationError

KINDS = ("review", "development", "other")
LONGEST_PERIOD = 731  # days: two years
MOST_ITEMS = 40
FIELD_LONG, LINES_LONG = 4000, 20000
# the three fields of a chosen line, as they are called on screen and in the note
ITEM_FIELDS = (
    ("changed", "What it changed"),
    ("learned", "What I learned"),
    ("next", "What I want next"),
)
LINE_FIELDS = ("ask", "agree")
BRING, ASK, AGREE, AGREED, BEFORE = (
    "What I bring",
    "What I want to ask",
    "What I want to agree on",
    "Agreed",
    "Agreed last time",
)

# the line a field puts above a second text (lib/fieldSaver.ts): the app's, not the owner's
_COPY = re.compile(r"^\s*(?:[-*+]\s+)?--- Conflict copy:.*---\s*$")
_BULLET = re.compile(r"^\s*(?:[-*+]\s+(?=\S))*(?:\[[ xX]\]\s+(?=\S))?")
_OPENS = re.compile(r"```|~~~|#{1,6}(?:\s|$)|\||\$\$|>|(?:[-*_]\s*){3,}$|[-*+]$")


def same_line(line: str) -> str:
    """A typed line and a line of a note, as they are compared: the bullet and what the editor
    escapes aside, every character counts."""
    text = _BULLET.sub("", line)
    text = html.unescape(re.sub(r"\\([^\w\s])", r"\1", text))
    return " ".join(text.split())


def as_text(line: str) -> str:
    """A typed line as a list item that stays text: it opens no code, comment or heading."""
    said = re.sub(r"^(?:[-*+]\s+)+(?=\S)", "", " ".join(line.split()))
    said = re.sub(r"<(?=[A-Za-z!/?])", "&lt;", said)
    return f"- \\{said}" if _OPENS.match(said) else f"- {said}"


def typed_lines(text: str) -> list[str]:
    """The lines of a box that the owner typed."""
    return [x.strip() for x in text.splitlines() if x.strip() and not _COPY.match(x)]


@dataclass
class Item:
    """A line the owner chose to bring (``kind`` "own": typed by them)."""

    id: str
    kind: str
    ref: str
    text: str
    changed: str = ""
    learned: str = ""
    next: str = ""

    @property
    def key(self) -> str:
        return f"{self.kind}:{self.ref}"


@dataclass
class Content:
    items: list[Item] = field(default_factory=list)
    ask: str = ""
    agree: str = ""

    def item(self, ident: str) -> Item | None:
        return next((x for x in self.items if x.id == ident), None)

    def dump(self) -> str:
        return json.dumps(
            {"items": [vars(x) for x in self.items], "ask": self.ask, "agree": self.agree},
            ensure_ascii=False,
        )

    @classmethod
    def load(cls, text: str) -> Content:
        raw: dict[str, Any] = json.loads(text) if text else {}
        return cls(
            [Item(**x) for x in raw.get("items", [])], raw.get("ask", ""), raw.get("agree", "")
        )


@dataclass
class Dialogue:
    id: str
    title: str
    kind: str
    day: date
    period_from: date
    period_to: date
    created_at: datetime
    updated_at: datetime
    person_id: str | None = None
    review_id: str | None = None
    meeting_id: str | None = None
    note_id: str | None = None
    content: str = ""  # JSON, or encrypted when ``sealed``
    sealed: bool = False

    def check(self) -> None:
        self.title = " ".join(self.title.split())
        if not self.title:
            raise ValidationError("an occasion needs a title")
        if len(self.title) > 200:
            raise ValidationError("the title must be at most 200 characters")
        if self.kind not in KINDS:
            raise ValidationError(f"kind must be one of {', '.join(KINDS)}")
        if self.period_to < self.period_from:
            raise ValidationError("the period ends before it begins")
        if (self.period_to - self.period_from).days >= LONGEST_PERIOD:
            raise ValidationError("a period is at most two years")
        for d in (self.day, self.period_from, self.period_to):
            if not 2000 <= d.year <= 2100:
                raise ValidationError("a date between 2000 and 2100")


# --- the note ---------------------------------------------------------------


@dataclass
class Agreement:
    text: str
    state: str  # done | open | task done | task open


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip())


def _section(body: str, heading: str) -> str | None:
    """The text under the one heading of this name."""
    all_ = parts(body)
    found = [i for i, p in enumerate(all_) if heading_key(p.text) == heading_key(heading)]
    if len(found) != 1:
        return None
    i = found[0]
    end = next((q.start for q in all_[i + 1 :] if q.level <= all_[i].level), len(body))
    return body[all_[i].start : end]


def _under_head(lines: list[str], at: int) -> int:
    """The number of the line behind the last one that belongs to the list item at ``at``."""
    end = at + 1
    while end < len(lines) and lines[end].strip() and _indent(lines[end]) > _indent(lines[at]):
        end += 1
    return end


def _bring(body: str, items: list[Item]) -> str:
    """The chosen lines, each with what was typed about it under it. A line that is in the note
    stays as it is; what is new about it is put under it, and nothing is written over."""
    fresh: list[str] = []
    for item in items:
        head = as_text(item.text)
        subs = [
            f"{label}: {' '.join(getattr(item, key).split())}"
            for key, label in ITEM_FIELDS
            if getattr(item, key).strip()
        ]
        lines = body.split("\n")
        at = next((i for i, x in enumerate(lines) if same_line(x) == same_line(head)), None)
        if at is None:
            fresh += [head, *(f"  {as_text(x)}" for x in subs)]
            continue
        end = _under_head(lines, at)
        have = {same_line(x) for x in lines[at + 1 : end]}
        pad = " " * (_indent(lines[at]) + 2)
        add = [pad + as_text(x) for x in subs if same_line(as_text(x)) not in have]
        if add:
            cr = "\r" if lines[at].endswith("\r") else ""
            body = "\n".join([*lines[:end], *(x + cr for x in add), *lines[end:]])
    if fresh:
        body = add_news(body, [(BRING, "\n".join(fresh))], [], as_is=True)
    return body


def _flat(body: str, heading: str, lines: list[str]) -> str:
    have = {same_line(x) for x in body.split("\n")}
    missing = list(dict.fromkeys(as_text(x) for x in lines))
    missing = [x for x in missing if same_line(x) not in have]
    if not missing:
        return body
    return add_news(body, [(heading, "\n".join(missing))], [], as_is=True)


def _before_lines(body: str, before: list[Agreement]) -> list[str]:
    said = _section(body, BEFORE) or ""
    have = [same_line(x) for x in said.split("\n")]
    out = []
    for a in before:
        name = same_line(as_text(a.text))
        # once it is there, a later state is not written beside it
        if not any(x == name or x.startswith(f"{name} (") for x in have):
            out.append(f"{a.text} ({a.state})")
    return out


def new_page(intro: str, content: Content, before: list[Agreement]) -> str:
    fresh: list[tuple[str, str]] = [("", intro)]
    if before:
        fresh.append((BEFORE, "\n".join(as_text(f"{a.text} ({a.state})") for a in before)))
    body = write(fresh)
    body = add_to_page(body, content, [])
    return f"{body.rstrip()}\n\n## {AGREED}\n"


def add_to_page(body: str, content: Content, before: list[Agreement]) -> str:
    """``body`` with what is new for it. What the note holds is not written again."""
    if before and (lines := _before_lines(body, before)):
        body = _flat(body, BEFORE, lines)
    if content.items:
        body = _bring(body, content.items)
    body = _flat(body, ASK, typed_lines(content.ask))
    return _flat(body, AGREE, typed_lines(content.agree))
