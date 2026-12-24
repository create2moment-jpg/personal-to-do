"""Minutes of a meeting from its note (B-126), without any model.

Taken from the note's headings, checklist lines and marks (B-155). The words of a line are kept as
they are; only its formatting is taken off. The check on a model's proposed summary is here too.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass

from ppos.domain.career import stem
from ppos.domain.md_links import WIKI, Link, unwrap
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
_SENDABLE = re.compile(r"(?:https?|mailto):", re.I)  # no other address goes into a copy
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
_ESCAPED = re.compile(r"\\([\\`*_{}\[\]()#+\-.!|<>~$&:])")
# an address in a note's line; signs that close formatting or a sentence after it are not of it
_HELD = re.compile(r"(?:https?://|mailto:|www\.)[^\s<>]*[^\s<>*_~=.,;:]", re.IGNORECASE)
_BRACKETED = re.compile(r"(?<!\\)<((?:https?://|mailto:)[^\s<>]+)>", re.IGNORECASE)
_RULE = re.compile(r"[ \t]*(?:\|?[ \t:|-]{3,}|[-*_](?:[ \t]*[-*_]){2,}[ \t]*)$")
_DASHES = re.compile(r"[ \t]*\|?[ \t:-]*-{3,}[ \t:|-]*$")
_HEADER = "\x00"  # put before a table's header row

DECISION_HEADINGS = (
    "decision",
    "decisions",
    "beschluss",
    "beschlüsse",
    "entscheidung",
    "entscheidungen",
    "entschieden",
)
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
    "to-do",
    "to-dos",
    "todo",
    "todos",
    "offene punkte",
    "offene fragen",
    "aufgabe",
    "aufgaben",
    "nächste schritte",
)
PEOPLE_HEADINGS = ("attendees", "participants", "teilnehmer", "teilnehmende", "anwesende")
_SECTIONS = {
    **dict.fromkeys(DECISION_HEADINGS, "decisions"),
    **dict.fromkeys(OPEN_HEADINGS, "open"),
    **dict.fromkeys(PEOPLE_HEADINGS, "people"),
}


def _plain(text: str) -> str:
    text = unwrap(_TASK.sub("", words_only(text)), lambda link: link.picture)
    text = WIKI.sub(lambda m: m.group(2) or m.group(1), text)

    # a web or mail address stays: it may be the point of the line
    def address(link: Link) -> str:
        said = text[link.first : link.last]
        return (
            f" ({link.address})" if _SENDABLE.match(link.address) and said != link.address else ""
        )

    text = unwrap(text, lambda link: not link.picture, address)
    # the signs of formatting inside an address are part of it: it stands aside meanwhile
    held: list[str] = []

    def aside(m: re.Match[str]) -> str:
        held.append(m.group(0))
        return f"\x01{len(held) - 1}\x01"

    text = _BRACKETED.sub(r"\1", text.replace("\x01", ""))
    text = _HELD.sub(aside, text)
    for pair in _PAIRS:
        text = pair.sub(r"\1", text)
    text = re.sub("\x01(\\d+)\x01", lambda m: held[int(m.group(1))], text)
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
    section: str  # "decisions", "open", "people" or ""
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
    of a list item is part of the item. Code blocks are left out (see ``code_lines``)."""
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
            # a row above the dashes of a table names its columns: it says nothing by itself
            if _DASHES.match(line) and items and items[-1][1].lstrip().startswith("|"):
                items[-1] = (items[-1][0], _HEADER + items[-1][1])
            joinable = False
            continue
        if heading := _HEADING.match(line):
            depth, name = len(heading[1]), words(heading[2]).rstrip(":").casefold()
            found = _SECTIONS.get(name, "")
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


def code_lines(body: str) -> Iterator[str]:
    """The lines inside code blocks, so that they can be counted as left out."""
    front = front_matter_end(body)
    fence = ""
    at = 0
    for line in body.split("\n"):
        start, at = at, at + len(line) + 1
        bare = line.strip(" \t>\r")
        if start < front:
            continue
        if fence:
            if bare.startswith(fence) and not bare.strip(fence[0]):
                fence = ""
            elif bare:
                yield bare
        elif found := re.match(r"(`{3,}|~{3,})", bare):
            fence = found[1]


def _marked(rest: str) -> tuple[str, str, list[tuple[str, bool]]]:
    """(the box, what follows box and marks, the marks) of the start of a line or a cell."""
    box = ""
    if found := _BOXED.match(rest):
        box = "x" if found[1] != " " else " "
        rest = rest[found.end() :]
    marks: list[tuple[str, bool]] = []
    if found := _MARKS.match(rest):
        marks = split(tuple(re.findall(r"\{([a-z ]+)\}", found[0])))
        rest = rest[found.end() :]
    return box, rest, marks


def _read(section: str, line: str) -> Line | None:
    header = line.startswith(_HEADER)
    line = line.removeprefix(_HEADER)
    prefix = _ITEM.match(line)
    box, rest, marks = _marked(line[prefix.end() if prefix else 0 :])
    if rest.lstrip().startswith("|"):  # a table row: its cells, each may have a box or marks
        cells = []
        for cell in rest.strip().strip("|").split("|"):
            ticked_box, said, found = _marked(cell.strip())
            box = " " if " " in (box, ticked_box) else box or ticked_box
            marks += found
            cells.append(said)
        rest = " · ".join(c for c in cells if c)
        if header and not box and not marks:
            section = ""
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
_MONAT = (
    r"(?:januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember"
    r"|jan|feb|mär|apr|jun|jul|aug|sept|sep|okt|nov|dez)\b\.?"
)
_DAY = r"(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b"
_TAG = r"(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag)\b"
_NUMERIC = r"\d{1,2}\.[ \t]?\d{1,2}\.(?:\d{4}|\d{2})?(?!\d)"
_DATE = (
    rf"(?:\d{{4}}-\d\d-\d\d|{_NUMERIC}|\d{{1,2}}\.[ \t]*{_MONAT}(?:[ \t]+\d{{4}})?"
    rf"|\d{{1,2}}(?:st|nd|rd|th)?[ \t]+{_MONTH}(?:[ \t]+\d{{4}})?"
    rf"|{_MONTH}[ \t]+\d{{1,2}}(?!\d)(?:st|nd|rd|th)?(?:,?[ \t]+\d{{4}})?"
    rf"|(?:next[ \t]+)?{_DAY}|tomorrow\b|(?:the[ \t]+)?end of (?:the )?(?:week|month|year)\b"
    rf"|(?:(?:nächsten?|kommenden?)[ \t]+)?{_TAG}|(?:über)?morgen\b"
    r"|ende (?:der|des|dieser|dieses) (?:woche|monats|jahres)\b"
    r"|(?:nächste[nr]?|kommende[nr]?) (?:woche|monat)\b)"
)
_UNTIL = re.compile(
    r"\b(?:by|until|due(?: on)?|before|bis(?: zum| spätestens(?: am)?)?|spätestens(?: am)?"
    rf"|fällig(?: am| bis(?: zum)?)?|am(?=[ \t]+\d))\b:?[ \t]+(?:the[ \t]+)?({_DATE})",
    re.I,
)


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


# a web or mail address with its scheme: it ends before what Markdown would read as its own
_ADDRESS = re.compile(r"(?:https?://|mailto:)(?:(?!!\[)[^\s<>\[\]`])+", re.IGNORECASE)
# what closes a sentence after it (and a bracket it did not open) is not of it
_CLOSES = ".,;:!?'\""
# the signs of Markdown in words; ":" before "//" or an address of another scheme shows a "\"
_SIGNS = r"([\\`*_\[\]<>~&]|:(?=//))"


def _trimmed(address: str) -> str:
    while address and (
        address[-1] in _CLOSES
        or any(address[-1] == b and address.count(b) > address.count(a) for a, b in ("()", "{}"))
    ):
        address = address[:-1]
    return address


def escape(text: str) -> str:
    """So that Markdown shows the words as they are. An address with its scheme goes in angle
    brackets: nothing inside them is read, so it shows and opens what was typed."""
    out, last = [], 0
    for m in _ADDRESS.finditer(text):
        address = _trimmed(m.group(0))
        if address.endswith(("//", "mailto:")) or len(address) <= len("https:/"):
            continue  # a scheme alone is a word
        out += [re.sub(_SIGNS, r"\\\1", text[last : m.start()]), f"<{address}>"]
        last = m.start() + len(address)
    written = "".join(out) + re.sub(_SIGNS, r"\\\1", text[last:])
    return re.sub(r"^([ \t]*)#", r"\1\\#", written)  # no heading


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

# little words that may differ between a line and a sentence about it; every other word of the
# sentence has to stand in its lines, in the same order
_SMALL = frozenset(
    "a an the and also as at be been for in is are was were it its of on so that these this "  # noqa: SIM905
    "those to will with "
    "der die das den dem des ein eine einen einem einer und auch es ist sind war wird werden "
    "mit zu zur zum im in am an auf für bei dass".split()
)
_WORD = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)*|\d+(?:[.,]\d+)*")
_DECIDED = re.compile(
    r"\b(?:decid|decision|agree|approv|confirm|chose|chosen|sign(?:ed)? off|beschl[uoi]|"
    r"entschied|entschieden|entscheid|vereinbar|genehmig|bestätig|zugestimmt|einig)\w*",
    re.I,
)
_NOT = re.compile(
    r"\b(?:no|not|never|none|neither|nor|nobody|nothing|without|cannot|nein|nicht|nichts|"
    r"kein\w*|nie|niemals|niemand\w*|ohne|weder)\b|n['’]t\b",
    re.I,
)
# words that turn a sentence round, make it conditional or make it someone's wish or order: the
# sentence and its lines must agree on each
_TURNS = tuple(
    re.compile(p, re.I)
    for p in (
        r"\brefus|\breject|\bdeclin|\bden(?:y|ies|ied)\b|\blehn\w*|\babgelehnt|\bablehn|"
        r"\bverweiger|\bverworfen|\bverwirf|\babsag|\babgesagt|\bsag\w*\b(?=[^.!?]*\bab\b)",
        r"\bcancel|\bpostpon|\bdelay|\bdefer|\bstop|\bdrop|\bwithdr[ae]w|\brevok|\bverschob|"
        r"\bverschieb|\bvertag|\bgestrichen|\bstreich|\bzurückgezogen|\bgestoppt|\beingestellt",
        r"\bfail|\bblock|\bunable\b|\bgescheitert|\bscheiter",
        r"\bif\b|\bunless\b|\bwhether\b|\bwenn\b|\bfalls\b|\bob\b|\bsofern\b",
        r"\bmaybe\b|\bperhaps\b|\bmight\b|\bcould\b|\bshould\b|\bwould\b|\bmay\b|"
        r"\bvielleicht\b|\bevtl\b|\beventuell|\bkönnte|\bsollte|\bsoll(?:en)?\b|\bwürde|\bmöglich",
        r"\bonly\b|\bexcept\b|\bnur\b|\baußer\b",
        r"\binstead\b|\bagainst\b|\bstatt\b|\banstatt\b|\bgegen\b",
        r"\bwrite\b|\bsay\b|\bsaid\b|\bclaim|\bignore\b|\bschreib|\bbehaupt|\bignorier",
        r"\bpropos|\bsuggest|\brequest|\bask|\bwant|\bhope|\bplan|\bintend|\bvorschl|"
        r"\bbitte|\bmöchte|\bplant\b|\bhofft",
        r"\bdoubt|\bunclear\b|\bpending\b|\bwait|\bzweifel|\bbezweifel|\bunklar|\bausstehend|\bwarte",
        r"\bby\b|\bfrom\b|\bvon\b",  # who does it to whom: "was paid by Bob"
    )
)
_CITE = re.compile(r"\[(\d{1,4}(?:[ \t]*,[ \t]*\d{1,4})*)\]")
MOST_SENTENCES = 5


@dataclass(frozen=True)
class Proposed:
    text: str
    based_on: tuple[int, ...]  # line numbers, from 1


def _key(word: str) -> str:
    """A word, so that plain forms of it count as the same ("sends", "send")."""
    low = word.casefold()
    return low if low[0].isdigit() else stem(low)


def _turns(text: str) -> list[bool]:
    return [p.search(text) is not None for p in _TURNS]


def _in_order(part: list[str], whole: list[str]) -> bool:
    rest = iter(whole)
    return all(word in rest for word in part)


def _backed(text: str, cited: list[Line]) -> bool:
    """Whether the sentence passes: its words (names, figures and days among them) stand in its
    lines in the same order, it says "not" as often as they do, and nothing turns it round. It
    cannot tell that the sentence is right: that is why it is shown with its lines. When in doubt,
    no; an honest sentence in other words is lost too."""
    said = ". ".join(line.text for line in cited)
    # a decision only when every line it names is one: "write that it is approved" is an order
    if _DECIDED.search(text) and not all(c.decision for c in cited):
        return False
    mine = [
        _key(w) for w in _WORD.findall(text) if w.casefold() not in _SMALL and not _DECIDED.match(w)
    ]
    if not _in_order(mine, [_key(w) for w in _WORD.findall(said)]):
        return False
    if len(_NOT.findall(text)) != len(_NOT.findall(said)) or _turns(text) != _turns(said):
        return False
    asked = any("?" in c.text or any(k == "question" for k, _ in c.marks) for c in cited)
    return "?" in text or not asked


def read_summary(answer: str, lines: list[Line]) -> tuple[list[Proposed], int]:
    """The sentences of a model's answer that hold up, and how many were left out."""
    out: list[Proposed] = []
    seen: set[str] = set()
    left = 0
    for row in answer.splitlines():
        numbers = [int(n) for c in _CITE.findall(row) for n in c.split(",")]
        text = " ".join(_CITE.sub("", re.sub(r"^[ \t]*(?:[-*•]|\d+[.)])[ \t]+", "", row)).split())
        text = re.sub(r"[ \t]+([.,;:!?])", r"\1", text)
        if not text or text.endswith(":"):
            continue
        same = " ".join(_WORD.findall(text.casefold()))
        if same in seen:
            continue
        cited = sorted({n for n in numbers if 1 <= n <= len(lines)})
        if (
            not cited
            or len(cited) != len(set(numbers))
            or len(out) >= MOST_SENTENCES
            or not _backed(text, [lines[n - 1] for n in cited])
        ):
            left += 1
            continue
        seen.add(same)
        out.append(Proposed(text, tuple(cited)))
    return out, left
