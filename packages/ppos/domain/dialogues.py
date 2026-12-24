"""A review or development dialogue (B-180, step 3): the occasion, what the owner typed for it,
and how that is written into its note. Everything typed is one small document (``content``), so
that it can be encrypted as a whole while the note of the occasion is locked."""

from __future__ import annotations

import hashlib
import hmac
import html
import json
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from difflib import SequenceMatcher
from typing import Any

from ppos.domain.note_content import parts
from ppos.domain.note_refresh import add_news, write
from ppos.domain.wikilinks import heading_key
from ppos.shared.errors import ValidationError

KINDS = ("review", "development", "other")
# the model reads no page of a review or dialogue. What the owner typed for one goes to it only
# after they allow that for the occasion (application/suggest)
NOT_FOR_MODEL = "the page of a review or dialogue is not given to the model"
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
COPY_MARK = "--- Conflict copy:"
_BULLET = re.compile(r"^\s*(?:[-*+]\s+(?=\S))*(?:\[[ xX]\]\s+(?=\S))?")
_BOX = re.compile(r"^\s*(?:[-*+]\s+)+\[[ xX]\]")
_ITEM = re.compile(r"^\s*(?:[-*+]\s+)?")
_LISTED = re.compile(r"^\s*[-*+]\s")
_OPENS = re.compile(r"```|~~~|#{1,6}(?:\s|$)|\||\$\$|>|(?:[-*_]\s*){3,}$|[-*+]$")


def two_versions(text: str) -> bool:
    """A field that was changed in two places holds both texts until the owner has tidied it."""
    return COPY_MARK in text


def same_line(line: str) -> str:
    """A typed line and a line of a note, as they are compared: the bullet and what the editor
    escapes aside, every character counts."""
    text = _BULLET.sub("", line)
    text = html.unescape(re.sub(r"\\([^\w\s])", r"\1", text))
    return " ".join(text.split())


def fingerprint(line: str, salt: str) -> str:
    """What is kept of a line that was written: enough to know it again, none of its words. Keyed
    with the occasion's own random key, so that it says nothing without it."""
    return hmac.new(salt.encode(), line.encode(), hashlib.sha256).hexdigest()[:16]


def _print_of(line: str, salt: str) -> str:
    return fingerprint(same_line(line), salt)


def own_lines(body: str, heading: str) -> set[int]:
    """The numbers of the lines under a heading of this name, up to the next heading of any
    level: the field's own part of the page."""
    heads = [p for p in parts(body) if p.level]
    end_of_body = body.count("\n") + 1
    out: set[int] = set()
    for i, p in enumerate(heads):
        if heading_key(p.text) == heading_key(heading):
            end = body.count("\n", 0, heads[i + 1].start) if i + 1 < len(heads) else end_of_body
            out |= set(range(body.count("\n", 0, p.start) + 1, end))
    return out


def _heading_for(scope: str) -> str:
    return {"ask": ASK, "agree": AGREE, "before": BEFORE}.get(scope, BRING)


def as_text(line: str) -> str:
    """A typed line as a list item that stays text: it opens no code, comment or heading."""
    said = re.sub(r"^(?:[-*+]\s+)+(?=\S)", "", " ".join(line.split()))
    said = re.sub(r"<(?=[A-Za-z!/?])", "&lt;", said)
    return f"- \\{said}" if _OPENS.match(said) else f"- {said}"


def typed_lines(text: str) -> list[str]:
    """The lines of a box that the owner typed."""
    return [x.strip() for x in text.splitlines() if x.strip() and COPY_MARK not in x]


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
    # the lines the app has put into the page: (where it is from, fingerprint). No words: a
    # title that was written once may be that of a note locked since
    written: list[list[str]] = field(default_factory=list)
    seen: dict[str, list[str]] = field(default_factory=dict)  # each field as it was written last
    older: list[list[str]] = field(default_factory=list)  # reworded, the old line not replaced
    prior: dict[str, Any] = field(default_factory=dict)  # before the last addition, for its Undo
    again: list[str] = field(default_factory=list)  # taken out of the page, and chosen once more
    salt: str = ""  # keys the fingerprints; stored, and encrypted, with everything else
    # the local model (its address and name) the owner allowed to read lines of this occasion
    allowed: str = ""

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


def _line_id(scope: str, print_: str) -> str:
    return hashlib.sha256(f"{scope}|{print_}".encode()).hexdigest()[:12]


@dataclass(frozen=True)
class Wanted:
    """A line the page is to hold."""

    # the field it is from: "before" | "ask" | "agree" | "<item>:head" | "<item>:<field>",
    # with "+" for the further lines of a field of several
    scope: str
    text: str  # as written, without the bullet's indent
    line: str  # as it is compared
    print_: str
    parent: str = ""  # the field whose line it stands under
    # a line with a source is known by where it is from: its words may change (a note renamed)
    by_scope: bool = False

    @property
    def id(self) -> str:
        return _line_id(self.scope, "" if self.by_scope else self.print_)

    @property
    def head(self) -> bool:
        return self.scope.endswith(":head")

    def known(self, written: set[tuple[str, str]]) -> bool:
        if self.by_scope:
            return any(s == self.scope for s, _x in written)
        return (self.scope, self.print_) in written

    @property
    def item(self) -> str | None:
        return self.scope.split(":")[0] if ":" in self.scope else None


def _want(scope: str, said: str, salt: str, parent: str = "", by_scope: bool = False) -> Wanted:
    text = as_text(said)
    return Wanted(scope, text, same_line(text), _print_of(text, salt), parent, by_scope)


def _item_wants(item: Item, salt: str) -> list[Wanted]:
    """An item's line, what was typed about it under it, further lines of a field one deeper."""
    if two_versions(item.text):
        return []
    first, *more = typed_lines(item.text) or [item.text]
    head = _want(f"{item.id}:head", first, salt, by_scope=item.kind != "own")
    out = [head, *(_want(f"{item.id}:head+", x, salt, head.scope) for x in more)]
    for key, label in ITEM_FIELDS:
        value = getattr(item, key)
        if two_versions(value) or not (lines := typed_lines(value)):
            continue
        under = _want(f"{item.id}:{key}", f"{label}: {lines[0]}", salt, head.scope)
        out += [under, *(_want(f"{under.scope}+", x, salt, under.scope) for x in lines[1:])]
    return out


def _field_wants(content: Content, name: str) -> list[Wanted]:
    value = getattr(content, name)
    if two_versions(value):
        return []
    return [_want(name, x, content.salt) for x in typed_lines(value)]


def _before_want(a: Agreement, salt: str) -> Wanted:
    # known by its words alone: a later state is not written beside it
    line = same_line(as_text(a.text))
    return Wanted("before", as_text(f"{a.text} ({a.state})"), line, fingerprint(line, salt))


def _wanted(content: Content, before: list[Agreement]) -> list[Wanted]:
    """Every line the page is to hold."""
    out = [_before_want(a, content.salt) for a in before]
    for item in content.items:
        out += _item_wants(item, content.salt)
    for name in LINE_FIELDS:
        out += _field_wants(content, name)
    return out


def left_out(content: Content) -> list[str]:
    """The fields that hold two versions: none of them is written until they are tidied."""
    out = []
    for item in content.items:
        if two_versions(item.text):
            out.append("a line of your own")
            continue
        of = item.text.strip()[:60]
        out += [
            f"{label} ({of})" if of else label
            for key, label in ITEM_FIELDS
            if two_versions(getattr(item, key))
        ]
    for name, heading in (("ask", ASK), ("agree", AGREE)):
        if two_versions(getattr(content, name)):
            out.append(heading)
    return out


class _Page:
    """The lines of the page, and which of them are whose."""

    def __init__(
        self, body: str, wants: list[Wanted], written: set[tuple[str, str]], salt: str
    ) -> None:
        self.lines = body.split("\n")
        self.wants = wants
        self.written = written
        self.salt = salt
        self.claim()

    def print_at(self, i: int) -> str:
        return _print_of(self.lines[i], self.salt)

    def own(self, scope: str) -> set[int]:
        """The lines of that field's own part of the page."""
        return own_lines("\n".join(self.lines), _heading_for(scope))

    def prints(self, scope: str) -> set[str]:
        """The fingerprints a line of this field can have: as it is, or as it was written."""
        return {w.print_ for w in self.wants if w.scope == scope} | {
            x for s, x in self.written if s == scope
        }

    def claim(self) -> None:
        """Each item its own line, also when two say the same: first by what stands under it."""
        self.heads: dict[str, int] = {}
        heads = [w for w in self.wants if w.head]
        known = {w.scope for w in heads if any(s == w.scope for s, _x in self.written)}
        bring = self.own("head")
        order = sorted(range(len(self.lines)), key=lambda i: (i not in bring, i))
        for by_children, ours in ((True, True), (False, True), (False, False)):
            for head in heads:
                if head.scope in self.heads or (head.scope in known) != ours:
                    continue
                wanted = self.prints(head.scope)
                kids: set[str] = set()
                if by_children:
                    under = f"{head.scope.split(':')[0]}:"
                    for scope in {w.scope for w in self.wants} | {s for s, _x in self.written}:
                        if scope.startswith(under) and scope != head.scope:
                            kids |= self.prints(scope)
                for at in order:
                    if at in self.heads.values() or self.print_at(at) not in wanted:
                        continue
                    below = range(at + 1, _under_head(self.lines, at))
                    if not by_children or any(self.print_at(i) in kids for i in below):
                        self.heads[head.scope] = at
                        break

    def at(self, scope: str) -> int | None:
        """The line that others of this field stand under."""
        if scope.endswith(":head"):
            return self.heads.get(scope)
        parent = next((w.parent for w in self.wants if w.scope == scope), "")
        prints = self.prints(scope)
        found = [i for i in self.region(parent) if self.print_at(i) in prints]
        own = self.own(scope)
        return next((i for i in found if i in own), next(iter(found), None))

    def region(self, parent: str) -> list[int]:
        """The numbers of the lines under that field's line; without one, of all that are not
        under another item's."""
        if not parent:
            return list(range(len(self.lines)))
        at = self.at(parent)
        if at is not None:
            return list(range(at + 1, _under_head(self.lines, at)))
        taken = {
            i
            for scope, x in self.heads.items()
            if scope.split(":")[0] != parent.split(":")[0]
            for i in range(x, _under_head(self.lines, x))
        }
        return [i for i in range(len(self.lines)) if i not in taken]

    def present(self, want: Wanted) -> bool:
        if want.scope == "before":
            part = _section("\n".join(self.lines), BEFORE) or ""
            said = [same_line(x) for x in part.split("\n")]
            return any(x == want.line or x.startswith(f"{want.line} (") for x in said)
        if want.head:
            at = self.heads.get(want.scope)
            return at is not None and (want.by_scope or self.print_at(at) == want.print_)
        return any(same_line(self.lines[i]) == want.line for i in self.region(want.parent))

    def reword(self, want: Wanted, was: str) -> bool:
        """The line of ``was`` as it is wanted now, in its place; only a list line nobody has
        touched, in the field's own part of the page. A box is the owner's, and so is a line
        moved elsewhere (under "Agreed", say)."""
        where = self.region(want.parent)
        if want.head and want.scope in self.heads:
            where = [self.heads[want.scope], *where]
        own = self.own(want.scope)
        for i in where:
            line = self.lines[i]
            ours = i in own and _LISTED.match(line) and not _BOX.match(line)
            if ours and self.print_at(i) == was:
                lead = _ITEM.match(line)
                assert lead is not None
                cr = "\r" if line.endswith("\r") else ""
                self.lines[i] = f"{lead.group()}{want.text.removeprefix('- ')}{cr}"
                self.claim()
                return True
        return False

    def under(self, want: Wanted) -> bool:
        """Put it at the end of what stands under its parent; False: the parent has no line in
        its own part of the page."""
        at = self.at(want.parent)
        if at is None or at not in self.own(want.parent):
            return False
        end = _under_head(self.lines, at)
        cr = "\r" if self.lines[at].endswith("\r") else ""
        self.lines.insert(end, f"{' ' * (_indent(self.lines[at]) + 2)}{want.text}{cr}")
        self.claim()
        return True

    @property
    def body(self) -> str:
        return "\n".join(self.lines)


def taken_out(body: str, content: Content, before: list[Agreement]) -> list[Wanted]:
    """What was put into the page once and is not there any more: the owner removed or reworded
    it, so it is not written again unless they choose it."""
    written = {(s, x) for s, x in content.written}
    wants = _wanted(content, before)
    page = _Page(body, wants, written, content.salt)
    out = {w.id: w for w in wants if w.known(written) and not page.present(w)}
    return list(out.values())


def older_wordings(body: str, content: Content, before: list[Agreement]) -> int:
    """Lines that were reworded in the app and still stand on the page as they were, or as the
    owner changed them there."""
    written = {(s, x) for s, x in content.written}
    wants = _wanted(content, before)
    page = _Page(body, wants, written, content.salt)
    ours = {w.print_ for w in wants} | {x for _s, x in written}
    count = 0
    used: set[int] = set()
    for scope, was in content.older:
        mine = [w for w in wants if w.scope.removesuffix("+") == scope.removesuffix("+")]
        if not mine or was in {w.print_ for w in mine}:
            continue  # the field is empty now, or says that again
        if any(page.print_at(i) == was for i in range(len(page.lines))):
            count += 1
            continue
        # changed there: a list item in its place that the app did not write
        if scope in LINE_FIELDS:
            section = _section(body, ASK if scope == "ask" else AGREE)
            where = [] if section is None else section.split("\n")
            found = [i for i, x in enumerate(page.lines) if x in where]
        else:
            parent = next((w.parent for w in mine if w.scope == scope), mine[0].scope)
            section = _section(body, BRING) or body
            found = page.region(parent) if parent else list(range(len(page.lines)))
            if not parent:
                found = [i for i in found if _indent(page.lines[i]) == 0]
            found = [i for i in found if page.lines[i] in section.split("\n")]
        for i in found:
            line = page.lines[i]
            listed = line.lstrip().startswith(("-", "*", "+"))
            if i not in used and listed and page.print_at(i) not in ours:
                used.add(i)
                count += 1
                break
    return count


def _may(content: Content) -> list[list[str]]:
    again = set(content.again)
    return [[s, x] for s, x in content.written if not {_line_id(s, x), _line_id(s, "")} & again]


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


@dataclass
class Change:
    body: str
    replaced: set[tuple[str, str]]  # written once, now in its new words
    older: list[list[str]]  # reworded, and the old line was not the app's to replace
    wrote: list[tuple[str, str]]  # every line this change put in


def add_to_page(body: str, content: Content, before: list[Agreement]) -> Change:
    """``body`` with what is new for it. A reworded line that nobody touched gets its new words;
    what the note holds is not written again, and neither is what was taken out of it (unless
    chosen once more). Nothing the owner wrote there is changed."""
    written = {(s, x) for s, x in _may(content)}
    wants = _wanted(content, before)
    page = _Page(body, wants, written, content.salt)
    replaced: set[tuple[str, str]] = set()
    older: list[list[str]] = []
    wrote: list[Wanted] = []
    for scope in dict.fromkeys(w.scope for w in wants if w.scope != "before"):
        now = [w for w in wants if w.scope == scope]
        prints = [w.print_ for w in now]
        matched = SequenceMatcher(None, content.seen.get(scope, []), prints, autojunk=False)
        for tag, i1, i2, j1, j2 in matched.get_opcodes():
            if tag != "replace":
                continue
            for was, want in zip(content.seen[scope][i1:i2], now[j1:j2], strict=False):
                if was in prints or (scope, was) not in written:
                    continue
                if page.reword(want, was):
                    replaced.add((scope, was))
                    wrote.append(want)
                elif not want.by_scope:
                    older.append([scope, was])
    body = page.body
    page = _Page(body, wants, written, content.salt)
    missing = [
        w
        for w in (_before_want(a, content.salt) for a in before)
        if not w.known(written) and not page.present(w)
    ]
    if missing:
        body = _put_under(body, BEFORE, "\n".join(dict.fromkeys(w.text for w in missing)))
        wrote += missing
    page = _Page(body, wants, written, content.salt)
    fresh: list[str] = []
    for item in content.items:
        mine = _item_wants(item, content.salt)
        if not mine:
            continue
        head = mine[0]
        lost = page.heads.get(head.scope) is None
        if lost and not head.known(written):
            depth = {head.scope: 0}
            for w in mine:
                depth.setdefault(w.scope, depth[w.parent] + 1 if w.parent else 0)
                fresh.append(f"{'  ' * depth[w.scope]}{w.text}")
            wrote += mine
            continue
        # fields whose line goes in now without the item's: further lines of it stand under it
        began: set[str] = set()
        for w in mine[1:]:
            if w.known(written):
                continue
            if w.parent in began:
                fresh.append(f"  {w.text}")
            elif not lost:
                if page.present(w):
                    continue
                if not page.under(w):
                    fresh.append(w.text)
                    began.add(w.scope)
            elif w.parent == head.scope or not page.under(w):
                # the item's line is gone or was reworded there: what is new stands by itself
                fresh.append(w.text)
                began.add(w.scope)
            wrote.append(w)
    body = page.body
    if fresh:
        body = _put_under(body, BRING, "\n".join(fresh))
    for name, heading in (("ask", ASK), ("agree", AGREE)):
        have = {same_line(x) for x in body.split("\n")}
        add = [
            w for w in _field_wants(content, name) if not w.known(written) and w.line not in have
        ]
        if add:
            body = _put_under(body, heading, "\n".join(dict.fromkeys(w.text for w in add)))
            wrote += add
    return Change(body, replaced, older, [(w.scope, w.print_) for w in wrote])


@dataclass
class Record:
    written: list[list[str]]
    seen: dict[str, list[str]]
    older: list[list[str]]


def now_written(content: Content, before: list[Agreement], change: Change) -> Record:
    """What the page has been given, once ``change.body`` is stored."""
    kept = [(s, x) for s, x in _may(content) if (s, x) not in change.replaced]
    out = dict.fromkeys(kept)
    wants = _wanted(content, before)
    page = _Page(change.body, wants, set(kept), content.salt)
    out |= dict.fromkeys((w.scope, w.print_) for w in wants if page.present(w))
    # also what cannot be found again where it was looked for: it is never written a second time
    out |= dict.fromkeys(change.wrote)
    seen = dict(content.seen)
    for scope in dict.fromkeys(w.scope for w in wants):
        seen[scope] = [w.print_ for w in wants if w.scope == scope]
    older = dict.fromkeys((s, x) for s, x in [*content.older, *change.older])
    return Record([list(x) for x in out], seen, [list(x) for x in older])


def new_page(intro: str, content: Content, before: list[Agreement]) -> Change:
    fresh: list[tuple[str, str]] = [("", intro)]
    if before:
        fresh.append((BEFORE, "\n".join(_before_want(a, content.salt).text for a in before)))
    made = add_to_page(write(fresh), content, [])
    made.body = f"{made.body.rstrip()}\n\n## {AGREED}\n"
    return made
