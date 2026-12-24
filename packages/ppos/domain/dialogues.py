"""A review or development dialogue (B-180, step 3): the occasion, what the owner typed for it,
and how that is written into its note. Everything typed is one small document (``content``), so
that it can be encrypted as a whole while the note of the occasion is locked."""

from __future__ import annotations

import hashlib
import html
import json
import re
from dataclasses import dataclass, field, replace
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
    # the lines the app has put into the page: (where it is from, the line as compared)
    written: list[list[str]] = field(default_factory=list)
    prior: list[list[str]] = field(default_factory=list)  # before the last addition, for its Undo
    again: list[str] = field(default_factory=list)  # taken out of the page, and chosen once more

    def item(self, ident: str) -> Item | None:
        return next((x for x in self.items if x.id == ident), None)

    def dump(self) -> str:
        return json.dumps(vars(self) | {"items": [vars(x) for x in self.items]}, ensure_ascii=False)

    @classmethod
    def load(cls, text: str) -> Content:
        raw: dict[str, Any] = json.loads(text) if text else {}
        return cls(**(raw | {"items": [Item(**x) for x in raw.get("items", [])]}))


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


@dataclass(frozen=True)
class Wanted:
    """A line the page is to hold."""

    scope: str  # "before" | "<item>:head" | "<item>:<field>" | "ask" | "agree"
    text: str  # as written, without the bullet's indent
    line: str  # as it is compared
    # a line with a source is known by where it is from: its words may change (a note renamed)
    by_scope: bool = False

    @property
    def id(self) -> str:
        said = self.scope if self.by_scope else f"{self.scope}|{self.line}"
        return hashlib.sha256(said.encode()).hexdigest()[:12]

    def known(self, written: set[tuple[str, str]]) -> bool:
        if self.by_scope:
            return any(s == self.scope for s, _x in written)
        return (self.scope, self.line) in written

    @property
    def item(self) -> str | None:
        return self.scope.split(":")[0] if ":" in self.scope else None


def _want(scope: str, said: str) -> Wanted:
    return Wanted(scope, as_text(said), same_line(as_text(said)))


def _head(item: Item) -> Wanted:
    want = _want(f"{item.id}:head", item.text)
    return replace(want, by_scope=item.kind != "own")


def _head_line(body: str, head: Wanted, written: set[tuple[str, str]]) -> int | None:
    """Where the item's line is, under its present words or those it was written with."""
    lines = body.split("\n")
    said = [head.line] + [x for s, x in written if head.by_scope and s == head.scope]
    return next((at for x in said if (at := _find(lines, x)) is not None), None)


def _subs(item: Item) -> list[Wanted]:
    return [
        _want(f"{item.id}:{key}", f"{label}: {' '.join(getattr(item, key).split())}")
        for key, label in ITEM_FIELDS
        if getattr(item, key).strip()
    ]


def _before_want(a: Agreement) -> Wanted:
    # known by its words alone: a later state is not written beside it
    return Wanted("before", as_text(f"{a.text} ({a.state})"), same_line(as_text(a.text)))


def _find(lines: list[str], line: str) -> int | None:
    return next((i for i, x in enumerate(lines) if same_line(x) == line), None)


def _present(body: str, want: Wanted, head: Wanted | None, written: set[tuple[str, str]]) -> bool:
    lines = body.split("\n")
    if want.scope == "before":
        said = [same_line(x) for x in (_section(body, BEFORE) or "").split("\n")]
        return any(x == want.line or x.startswith(f"{want.line} (") for x in said)
    if want.by_scope:
        return _head_line(body, want, written) is not None
    if head is not None and (at := _head_line(body, head, written)) is not None:
        lines = lines[at + 1 : _under_head(lines, at)]
    return _find(lines, want.line) is not None


def _wanted(content: Content, before: list[Agreement]) -> list[tuple[Wanted, Wanted | None]]:
    """Every line the page is to hold, each with the line it stands under."""
    out: list[tuple[Wanted, Wanted | None]] = [(_before_want(a), None) for a in before]
    for item in content.items:
        head = _head(item)
        out.append((head, None))
        out += [(x, head) for x in _subs(item)]
    for name in LINE_FIELDS:
        out += [(_want(name, x), None) for x in typed_lines(getattr(content, name))]
    return out


def taken_out(body: str, content: Content, before: list[Agreement]) -> list[Wanted]:
    """What was put into the page once and is not there any more: the owner removed or reworded
    it, so it is not written again unless they choose it."""
    written = {(s, x) for s, x in content.written}
    out = {
        w.id: w
        for w, head in _wanted(content, before)
        if w.known(written) and not _present(body, w, head, written)
    }
    return list(out.values())


def _may(content: Content) -> list[list[str]]:
    again = set(content.again)
    return [
        [s, x]
        for s, x in content.written
        if Wanted(s, "", x).id not in again and Wanted(s, "", x, True).id not in again
    ]


def _put_under(body: str, heading: str, text: str) -> str:
    """``text`` at the end of the part of this name. A part that is not there yet goes above
    "Agreed", which stays last, or else to the end: the page keeps the order of the talk."""
    if _section(body, heading) is not None:
        return add_news(body, [(heading, text)], [], as_is=True)
    part = write([(heading, text)]).strip()
    at = next(
        (p.start for p in parts(body) if p.level and heading_key(p.text) == heading_key(AGREED)),
        len(body),
    )
    head, tail = body[:at].rstrip(), body[at:]
    return f"{head}\n\n{part}\n" + (f"\n{tail}" if tail else "")


def _flat(body: str, heading: str, wants: list[Wanted]) -> str:
    missing = list(dict.fromkeys(w.text for w in wants if not _present(body, w, None, set())))
    if not missing:
        return body
    return _put_under(body, heading, "\n".join(missing))


def _bring(body: str, items: list[Item], written: set[tuple[str, str]]) -> str:
    """The chosen lines, each with what was typed about it under it. A line that is in the note
    stays as it is; what is new about it is put under it, and nothing is written over. What was
    taken out stays out; what was typed since is put in, without the words that were removed."""
    fresh: list[str] = []
    for item in items:
        head = _head(item)
        new = [x for x in _subs(item) if not x.known(written)]
        lines = body.split("\n")
        at = _head_line(body, head, written)
        if at is None:
            if not head.known(written):
                fresh += [head.text, *(f"  {x.text}" for x in _subs(item))]
            else:
                fresh += [x.text for x in new]
            continue
        end = _under_head(lines, at)
        have = {same_line(x) for x in lines[at + 1 : end]}
        pad = " " * (_indent(lines[at]) + 2)
        add = [pad + x.text for x in _subs(item) if x.line not in have and x in new]
        if add:
            cr = "\r" if lines[at].endswith("\r") else ""
            body = "\n".join([*lines[:end], *(x + cr for x in add), *lines[end:]])
    if fresh:
        body = _put_under(body, BRING, "\n".join(fresh))
    return body


def add_to_page(body: str, content: Content, before: list[Agreement]) -> str:
    """``body`` with what is new for it. What the note holds is not written again, and neither is
    what was taken out of it (unless chosen once more)."""
    written = {(s, x) for s, x in _may(content)}

    def free(wants: list[Wanted]) -> list[Wanted]:
        return [w for w in wants if not w.known(written)]

    body = _flat(body, BEFORE, free([_before_want(a) for a in before]))
    if content.items:
        body = _bring(body, content.items, written)
    for name, heading in (("ask", ASK), ("agree", AGREE)):
        wants = [_want(name, x) for x in typed_lines(getattr(content, name))]
        body = _flat(body, heading, free(wants))
    return body


def now_written(body: str, content: Content, before: list[Agreement]) -> list[list[str]]:
    """What the page has been given, once ``body`` is stored."""
    out = dict.fromkeys((s, x) for s, x in _may(content))
    had = set(out)
    out |= dict.fromkeys(
        (w.scope, w.line) for w, head in _wanted(content, before) if _present(body, w, head, had)
    )
    return [list(x) for x in out]


def new_page(intro: str, content: Content, before: list[Agreement]) -> str:
    fresh: list[tuple[str, str]] = [("", intro)]
    if before:
        fresh.append((BEFORE, "\n".join(_before_want(a).text for a in before)))
    body = add_to_page(write(fresh), content, [])
    return f"{body.rstrip()}\n\n## {AGREED}\n"
