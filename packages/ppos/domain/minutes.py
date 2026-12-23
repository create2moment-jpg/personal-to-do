"""Minutes of a meeting from its note (B-126), without any model.

Taken from the note's headings, checklist lines and marks (B-155). The words of a line are kept as
they are; only its formatting is taken off. The check on a model's proposed summary is here too.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass

from ppos.domain.career import _STOP, stem
from ppos.domain.grounding import number_values, parse_dates
from ppos.domain.note_marks import split
from ppos.domain.notes import front_matter_end
from ppos.domain.task_links import BOX, task_ids
from ppos.domain.text_format import code_in, words_only
from ppos.domain.wikilinks import parse_links

_HEADING = re.compile(r"(?:[ \t]*>)*[ \t]{0,3}(#{1,6})[ \t]+(.*)")
_ITEM = re.compile(r"(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$))?")
_HAS_ITEM = re.compile(r"(?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]")
_BOXED = re.compile(r"\\?\[([ xX])\\?\](?:[ \t]+|$)")
_MARKS = re.compile(r"(?:\{(?:important|decision|(?:question|follow up)(?: done)?)\}[ \t]*)+")
_TASK = re.compile(r"[ \t]*(?<!!)\[task\]\(#/task/[A-Za-z0-9_-]+\)")
_CODE = re.compile(r"(`+)(.+?)\1")
_WIKI = re.compile(r"!?\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]")
_IMAGE = re.compile(r"!\[([^\]]*)\]\([^)]*\)")
_LINK = re.compile(r"\[([^\]]+)\]\(([^)\s]*)[^)]*\)")
_PAIRS = tuple(
    re.compile(p)
    for p in (
        r"\*\*(?=\S)(.+?)(?<=\S)\*\*",
        r"(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)",
        r"~~(?=\S)(.+?)(?<=\S)~~",
        r"==(?=\S)(.+?)(?<=\S)==",
        r"(?<![\w*])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![\w*])",
        r"(?<!\w)_(?=[^\s_])(.+?)(?<=[^\s_])_(?!\w)",
    )
)
_ESCAPED = re.compile(r"\\([\\`*_{}\[\]()#+\-.!|<>~$])")
_RULE = re.compile(r"[ \t]*(?:\|?[ \t:|-]{3,}|[-*_](?:[ \t]*[-*_]){2,}[ \t]*)$")

DECISION_HEADINGS = ("decision", "decisions")
OPEN_HEADINGS = (
    "action",
    "actions",
    "action items",
    "follow up",
    "follow ups",
    "follow-ups",
    "next steps",
    "open point",
    "open points",
    "open questions",
    "to do",
    "to dos",
    "todo",
    "todos",
)


def _plain(text: str) -> str:
    text = _IMAGE.sub(r"\1", _TASK.sub("", words_only(text)))
    text = _WIKI.sub(lambda m: m.group(2) or m.group(1), text)
    # a link keeps its address: it may be the point of the line
    text = _LINK.sub(
        lambda m: m[1] if m[2].startswith("#") or m[1] == m[2] else f"{m[1]} ({m[2]})", text
    )
    for pair in _PAIRS:
        text = pair.sub(r"\1", text)
    return _ESCAPED.sub(r"\1", text)


def words(text: str) -> str:
    """The words of a line without its formatting. What is in code stays as written."""
    out: list[str] = []
    last = 0
    for code in _CODE.finditer(text):
        out += [_plain(text[last : code.start()]), code[2]]
        last = code.end()
    out.append(_plain(text[last:]))
    return " ".join("".join(out).split())


@dataclass(frozen=True)
class Line:
    text: str  # words only
    raw: str  # after the list mark, box and marks, as written
    section: str  # "decisions", "open" or ""
    box: str  # "", " " or "x"
    marks: tuple[tuple[str, bool], ...]  # (kind, done)
    names: tuple[str, ...]  # title keys of the [[links]]
    tasks: tuple[str, ...]

    @property
    def decision(self) -> bool:
        return any(k == "decision" for k, _ in self.marks) or self.section == "decisions"

    @property
    def open(self) -> bool:
        """Still to be done or answered."""
        asked = [done for k, done in self.marks if k in ("question", "follow up")]
        if self.box == "x" or (asked and all(asked)):
            return False
        if asked or (self.box == " " and not self.decision):
            return True
        return self.section == "open"


def read_lines(body: str) -> list[Line]:
    """Every line with words that is no heading, with the section it stands in. A wrapped line
    of a list item is part of the item. Code blocks are left out."""
    code = code_in(body)
    front = front_matter_end(body)
    items: list[tuple[str, str]] = []  # (section, line)
    section, level = "", 0
    joinable = False
    in_code = 0
    at = 0
    for line in body.split("\n"):
        start, at = at, at + len(line) + 1
        # our format tags go first: a mark inside a centred or coloured line is read too
        line = words_only(line.rstrip("\r"))
        while in_code < len(code) and code[in_code][1] <= start:
            in_code += 1
        fenced = in_code < len(code) and code[in_code][0] <= start
        if start < front or fenced or not line.strip() or _RULE.match(line):
            joinable = False
            continue
        if heading := _HEADING.match(line):
            depth, name = len(heading[1]), words(heading[2]).rstrip(":").casefold()
            found = (
                "decisions"
                if name in DECISION_HEADINGS
                else "open"
                if name in OPEN_HEADINGS
                else ""
            )
            if found or not section or depth <= level:
                section, level = found, depth
            joinable = False
            continue
        if joinable and line[:1] in " \t" and not _HAS_ITEM.match(line):
            items[-1] = (items[-1][0], f"{items[-1][1].rstrip(chr(92))} {line.strip()}")
            continue
        items.append((section, line))
        joinable = _HAS_ITEM.match(line) is not None or BOX.match(line) is not None
    return [read for s, x in items if (read := _read(s, x)) is not None]


def _read(section: str, line: str) -> Line | None:
    prefix = _ITEM.match(line)
    rest = line[prefix.end() if prefix else 0 :]
    box = ""
    if found := _BOXED.match(rest):
        box = "x" if found[1] != " " else " "
        rest = rest[found.end() :]
    marks: list[tuple[str, bool]] = []
    if found := _MARKS.match(rest):
        marks = split(tuple(re.findall(r"\{([a-z ]+)\}", found[0])))
        rest = rest[found.end() :]
    if rest.lstrip().startswith("|"):  # a table row: its cells
        rest = " · ".join(c.strip() for c in rest.strip().strip("|").split("|") if c.strip())
    text = words(rest)
    if not text:
        return None
    return Line(
        text,
        rest,
        section,
        box,
        tuple(marks),
        tuple(link.key for link in parse_links(rest)),
        tuple(task_ids(rest)),
    )


# --------------------------------------------------------------------------- until when

_MONTH = (
    r"(?:january|february|march|april|may|june|july|august|september|october|november|december"
    r"|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\b\.?"
)
_DAY = r"(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b"
_DATE = (
    rf"(?:\d{{4}}-\d\d-\d\d|\d{{1,2}}(?:st|nd|rd|th)?[ \t]+{_MONTH}(?:[ \t]+\d{{4}})?"
    rf"|{_MONTH}[ \t]+\d{{1,2}}(?!\d)(?:st|nd|rd|th)?(?:,?[ \t]+\d{{4}})?"
    rf"|(?:next[ \t]+)?{_DAY}|tomorrow\b|(?:the[ \t]+)?end of (?:the )?(?:week|month|year)\b)"
)
_UNTIL = re.compile(rf"\b(?:by|until|due|before)\b:?[ \t]+(?:the[ \t]+)?({_DATE})", re.I)


def until(text: str) -> str:
    """The "by ..." of a line, in its own words; "" when it names none."""
    found = _UNTIL.search(text)
    return found[1] if found else ""


# --------------------------------------------------------------------------- the text


@dataclass(frozen=True)
class OpenLine:
    text: str
    who: tuple[str, ...]
    until: str


def escape(text: str) -> str:
    """So that Markdown shows the words as they are."""
    return re.sub(r"([\\`*_\[\]<>~])", r"\\\1", text)


def render(
    title: str,
    date: str,
    people: list[str],
    decisions: list[str],
    open_lines: list[OpenLine],
) -> str:
    out = [f"# {escape(title)}", f"Date: {date}"]
    if people:
        out.append(f"People: {escape(', '.join(people))}")
    out.append("## Decisions")
    out.append("\n".join(f"- {escape(d)}" for d in decisions) or "None noted.")
    out.append("## Open points")
    rows = []
    for o in open_lines:
        said = [", ".join(o.who)] if o.who else []
        said += [f"until {o.until}"] if o.until else []
        rows.append(f"- {escape(o.text)}" + (f" ({escape('; '.join(said))})" if said else ""))
    out.append("\n".join(rows) or "None noted.")
    return "\n\n".join(out) + "\n"


# --------------------------------------------------------------------------- a proposed summary

_STARTERS = frozenset(
    "a after all also an and are as at both but for from in it next no of on open our so "  # noqa: SIM905
    "team that the their there these they this those to was we were with meeting".split()
)
_WORD = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)*")
_WHEN = frozenset(
    "today tonight tomorrow yesterday week weeks month months quarter year monday tuesday "  # noqa: SIM905
    "wednesday thursday friday saturday sunday".split()
)
_DECIDED = re.compile(
    r"\b(?:decid|decision|agree|approv|confirm|chose|chosen|sign(?:ed)? off)", re.I
)
_NOT = re.compile(r"\b(?:no|not|never|none|without|cannot)\b|n['’]t\b", re.I)
_CITE = re.compile(r"\[(\d{1,4}(?:[ \t]*,[ \t]*\d{1,4})*)\]")
MOST_SENTENCES = 6


@dataclass(frozen=True)
class Proposed:
    text: str
    based_on: tuple[int, ...]  # line numbers, from 1


def _backed(text: str, cited: list[Line], around: str, known: Iterable[str]) -> bool:
    """Whether nothing in the sentence is absent from the lines it names (plus the meeting's
    title and people). It cannot tell that the sentence is right: that is why it is shown with
    its lines, for the person to take or drop."""
    said = " ".join(line.text for line in cited)
    there = f"{said}\n{around}".casefold()
    have = set(_WORD.findall(there))
    found = [w.casefold() for w in _WORD.findall(text)]
    for word, low in zip(_WORD.findall(text), found, strict=True):
        named = word[0].isupper() and low not in _STARTERS and not _DECIDED.match(word)
        if (named or low in _WHEN) and low not in have:
            return False
    lower = text.casefold()
    for name in known:  # a person written without a capital
        if re.search(rf"(?<!\w){re.escape(name)}(?!\w)", lower) and name not in there:
            return False
    if not number_values(text) <= number_values(there):
        return False
    dates, _ = parse_dates(text)
    have_dates, _ = parse_dates(there)
    if any(d not in have_dates for d in dates):
        return False
    if _DECIDED.search(text) and not (any(c.decision for c in cited) or _DECIDED.search(said)):
        return False
    if bool(_NOT.search(text)) != bool(_NOT.search(said)):
        return False
    stems = {stem(w) for w in have}
    content = [stem(w) for w in found if len(w) > 2 and w not in _STOP and w not in _STARTERS]
    return 2 * sum(w in stems for w in content) >= len(content)


def read_summary(
    answer: str, lines: list[Line], around: str, known: Iterable[str]
) -> tuple[list[Proposed], int]:
    """The sentences of a model's answer that hold up, and how many were left out."""
    keys = [k.casefold() for k in known]
    out: list[Proposed] = []
    left = 0
    for row in answer.splitlines():
        numbers = [int(n) for c in _CITE.findall(row) for n in c.split(",")]
        text = " ".join(_CITE.sub("", re.sub(r"^[ \t]*(?:[-*•]|\d+[.)])[ \t]+", "", row)).split())
        text = re.sub(r"[ \t]+([.,;:!?])", r"\1", text)
        if not text or text.endswith(":"):
            continue
        cited = sorted({n for n in numbers if 1 <= n <= len(lines)})
        if (
            not cited
            or len(cited) != len(set(numbers))
            or len(out) >= MOST_SENTENCES
            or not _backed(text, [lines[n - 1] for n in cited], around, keys)
        ):
            left += 1
            continue
        out.append(Proposed(text, tuple(cited)))
    return out, left
