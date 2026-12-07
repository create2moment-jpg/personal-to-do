"""Structural checks on an answer's citations and numbers.

A word-matching check cannot tell a correct sentence from a fabricated one (measured on
unseen cases it was wrong both ways), so this module no longer renders a verdict on what
a sentence *says*. It reports only what can be established reliably:

- a factual sentence with no valid citation ("uncited");
- a citation to a source that does not exist ("invalid citation");
- a number, date or time in the sentence that appears in none of the cited sources, after
  normalising (03 = 3, "fifty" = 50, "11 percent" = 11%, date formats, "4 pm" = 16:00) and
  allowing simple derived values (X% vs 100% - X%, the sum, difference or ratio of two
  numbers the sources contain, hours vs minutes).

Nothing is ever called supported or verified. For every cited source the best-matching
source sentence is returned so the person can read it next to the claim.
"""

from __future__ import annotations

import contextlib
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import date, timedelta

from ppos.domain.career import _STOP, stem

# --------------------------------------------------------------------------- citations

_ONE = r"\^?[A-Za-z]?\d{1,3}"
CITE_ANY = re.compile(
    rf"\[(?:{_ONE})(?:\s*[,;]\s*(?:{_ONE}))*\]|\(\s*sources?\s+\d{{1,3}}(?:\s*[,&]\s*\d{{1,3}})*\s*\)",
    re.I,
)
_CITE_NUMS = re.compile(r"\d{1,3}")


def cite_numbers(text: str) -> list[int]:
    """Source numbers cited in ``text`` — [5], [1, 5], [1][5], [^5], (source 5)."""
    out: list[int] = []
    for m in CITE_ANY.finditer(text):
        if re.search(r"[A-Za-z]\d", m.group(0).replace("source", "")) and not m.group(
            0
        ).lower().startswith("(source"):
            continue  # [S1]-style codes belong to review drafts
        out += [int(x) for x in _CITE_NUMS.findall(m.group(0))]
    return out


def strip_cites(text: str) -> str:
    return CITE_ANY.sub(" ", text)


# --------------------------------------------------------------------------- vocabulary

_STOP_EXTRA = frozenset(
    [
        "i",
        "me",
        "my",
        "mine",
        "we",
        "us",
        "am",
        "been",
        "being",
        "had",
        "did",
        "doing",
        "about",
        "after",
        "before",
        "up",
        "out",
        "if",
        "so",
        "how",
        "just",
        "there",
        "here",
        "s",
        "t",
        "one",
        "also",
        "still",
        "yet",
        "even",
        "only",
        "both",
        "each",
        "some",
        "any",
        "such",
        "own",
        "same",
    ]
)
_STOPWORDS = _STOP | _STOP_EXTRA
# words that say nothing about the records
_LIGHT = frozenset(
    {
        "from", "your", "records", "according", "based", "sources", "source", "record",
        "notes", "note", "tasks", "task", "found", "mentioned", "shows", "show", "said", "says",
        "also", "however", "therefore", "overall", "summary", "decided", "decide", "decision",
        "decisions", "agreed", "chose", "choose", "planned", "plan", "showed", "shown", "noted",
        "work", "worked", "working", "time", "plus", "using", "used", "via", "week", "month",
        "period", "thing", "things", "way", "team", "kind", "like", "got", "get", "made", "make",
        "spent", "spend", "latest", "recent", "currently", "now", "today", "last", "next",
        "main", "key", "ones",
    }
)  # fmt: skip
_LIGHT_STEMS = frozenset(stem(w) for w in _LIGHT)
_EXTRA_IRREGULAR = {
    "met": "meet", "kept": "keep", "took": "take", "taken": "take", "chose": "choose",
    "chosen": "choose", "gave": "give", "given": "give", "told": "tell", "saw": "see",
    "went": "go", "began": "begin", "won": "win", "lost": "lose", "sent": "send",
    "held": "hold", "found": "find", "spoke": "speak", "got": "get", "said": "say",
    "against": "vs", "finished": "complete", "finish": "complete", "done": "complete",
    "finishing": "complete", "versus": "vs", "estimates": "estimate", "estimated": "estimate",
    "cancelled": "cancel", "canceled": "cancel", "benchmarks": "benchmark",
}  # fmt: skip
_NEGATIONS = frozenset(
    {"not", "no", "never", "none", "nothing", "neither", "nor", "without", "cannot", "cant"}
)
_NEG_NT = re.compile(r"\b\w+n[’']t\b", re.I)
_WORD = re.compile(r"[A-Za-z][A-Za-z0-9]*")
_VERSION = re.compile(r"\bv\d+(?:\.\d+)*\b", re.I)

# a capitalised word that is not a name
_COMMON_CAPS = frozenset(
    [
        "I",
        "The",
        "A",
        "An",
        "You",
        "Your",
        "This",
        "That",
        "These",
        "Those",
        "It",
        "Its",
        "He",
        "She",
        "They",
        "We",
        "There",
        "Here",
        "Yes",
        "No",
        "In",
        "On",
        "At",
        "For",
        "From",
        "With",
        "And",
        "But",
        "Or",
        "So",
        "If",
        "As",
        "Also",
        "However",
        "Today",
        "Tomorrow",
        "Yesterday",
        "Task",
        "Tasks",
        "Goal",
        "Goals",
        "Note",
        "Notes",
        "Meeting",
        "Meetings",
        "Call",
        "Calls",
        "Review",
        "Reviews",
        "Person",
        "Source",
        "Sources",
        "Dr",
        "Mr",
        "Mrs",
        "Ms",
        "Prof",
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
        "Sunday",
        "Next",
        "Last",
        "Why",
        "How",
        "What",
        "When",
        "Where",
        "Who",
    ]
)

# --------------------------------------------------------------------------- numbers, dates

_ONES = {
    w: i
    for i, w in enumerate(
        [
            "zero",
            "one",
            "two",
            "three",
            "four",
            "five",
            "six",
            "seven",
            "eight",
            "nine",
            "ten",
            "eleven",
            "twelve",
            "thirteen",
            "fourteen",
            "fifteen",
            "sixteen",
            "seventeen",
            "eighteen",
            "nineteen",
            "twenty",
        ]
    )
}
_TENS = {
    w: 10 * (i + 2)
    for i, w in enumerate(
        ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
    )
}
_ORD = {
    "first": 1, "second": 2, "third": 3, "fourth": 4, "fifth": 5, "sixth": 6, "seventh": 7,
    "eighth": 8, "ninth": 9, "tenth": 10, "eleventh": 11, "twelfth": 12, "thirteenth": 13,
    "fourteenth": 14, "fifteenth": 15, "sixteenth": 16, "seventeenth": 17, "eighteenth": 18,
    "nineteenth": 19, "twentieth": 20, "thirtieth": 30,
}  # fmt: skip
_ORD_COMPOUND = {f"twenty-{k}": 20 + v for k, v in _ORD.items() if v < 10} | {
    f"twenty {k}": 20 + v for k, v in _ORD.items() if v < 10
}
_ORD_COMPOUND |= {"thirty-first": 31, "thirty first": 31}
_MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6, "july": 7,
    "august": 8, "september": 9, "october": 10, "november": 11, "december": 12,
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "sept": 9,
    "oct": 10, "nov": 11, "dec": 12,
}  # fmt: skip
_WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
_MON = "(?:" + "|".join(sorted(_MONTHS, key=len, reverse=True)) + r")(?![A-Za-z])\.?"
_ORDW = "|".join(sorted([*_ORD_COMPOUND, *_ORD], key=len, reverse=True))
_DAY = rf"(\d{{1,2}})(?:st|nd|rd|th)?|({_ORDW})"
_DATE_ISO = re.compile(r"(?<!\d)(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)")
_DATE_DMY = re.compile(r"(?<![\d.])(\d{1,2})([./])(\d{1,2})\2(\d{4}|\d{2})(?![\d])")
_DATE_DAY_MON = re.compile(
    rf"\b(?:{_DAY})(?:[ \t]+of)?[ \t]+({_MON})(?:,?[ \t]+(\d{{4}}))?(?!\d)", re.I
)
_DATE_MON_DAY = re.compile(rf"\b({_MON})[ \t]+(?:{_DAY})(?!\d)(?:,?[ \t]+(\d{{4}}))?(?!\d)", re.I)
# "15 to 17 March 2027", "15-17 March", "March 15 to 17, 2027": both ends are dates. The month
# (and year) is spelled out for the first end too, so neither is left as a loose number.
_RANGE_SEP = r"[ \t]*(?:-|–|—|to|through|until)[ \t]*"
_DATE_RANGE_DM = re.compile(
    rf"\b(\d{{1,2}})(?:st|nd|rd|th)?{_RANGE_SEP}(?:the[ \t]+)?(\d{{1,2}})(?:st|nd|rd|th)?"
    rf"(?:[ \t]+of)?[ \t]+({_MON})(?:,?[ \t]+(\d{{4}}))?(?!\d)",
    re.I,
)
_DATE_RANGE_MD = re.compile(
    rf"\b({_MON})[ \t]+(\d{{1,2}})(?:st|nd|rd|th)?{_RANGE_SEP}(\d{{1,2}})(?:st|nd|rd|th)?"
    rf"(?![\d:])(?:,?[ \t]+(\d{{4}}))?(?!\d)",
    re.I,
)
_MONTH_WORD = re.compile(rf"\b({_MON})\b(?:\s+(\d{{4}}))?", re.I)
_PERCENT = re.compile(r"(\d+(?:\.\d+)?)\s*(?:%|percent|per cent)", re.I)
_NUM = re.compile(r"(?<![A-Za-z\d.,@])\d+(?:,\d{3})*(?:[.,]\d+)?")

# a date is a set of alternatives (year or None, month, day)
Date = frozenset[tuple[int | None, int, int]]


# "€5.3k", "$12k", "9.6k USD", "12k euros": an amount in thousands. Written out as a plain
# number so the source's "€5,300" and the claim's "€5.3k" are the same figure. Only beside a
# currency: a bare "5k" may be a distance or a count.
_CUR_AFTER = r"(?=\s*(?:€|\$|£|eur\b|euros?\b|usd\b|dollars?\b|gbp\b|pounds?\b))"
_KILO = re.compile(
    rf"(?P<pre>[€$£]\s?)(?P<a>\d+(?:\.\d+)?)\s?k\b|(?<![\w.,])(?P<b>\d+(?:\.\d+)?)\s?k\b{_CUR_AFTER}",
    re.I,
)


def _kilos(text: str) -> str:
    def repl(m: re.Match[str]) -> str:
        raw = m.group("a") or m.group("b")
        value = round(float(raw) * 1000, 3)
        shown = str(int(value)) if value == int(value) else f"{value:g}"
        return f"{m.group('pre') or ''}{shown}"

    return _KILO.sub(repl, text)


def _word_number(m: re.Match[str]) -> str:
    return str(m.group(0))


# "fifty thousand dollars" / "4 thousand euros" / "2.5 million" / "a thousand": an amount
# with a scale word, written out as a plain number so it equals the source's "$50,000".
# ("two hundred and fifty thousand" arrives here as "200 and 50 thousand".)
_SCALE = {"thousand": 1_000, "million": 1_000_000, "billion": 1_000_000_000}
_SCALED = re.compile(
    r"(?<![\w.,])(?:(?P<h>\d{3})\s+and\s+(?P<t>\d{1,2})|(?P<n>\d+(?:\.\d+)?|o_?ne|an?))[\s-]+"
    r"(?P<w>thousand|million|billion)\b",
    re.I,
)


def _scales(text: str) -> str:
    def repl(m: re.Match[str]) -> str:
        if m.group("h"):
            base = float(int(m.group("h")) + int(m.group("t")))
        else:
            raw = m.group("n").lower()
            base = 1.0 if raw[0] in "oa" else float(raw)
        value = round(base * _SCALE[m.group("w").lower()], 3)
        return str(int(value)) if value == int(value) else f"{value:g}"

    return _SCALED.sub(repl, text)


def _normalise_number_words(text: str) -> str:
    """Spelled-out numbers → digits ("fifty" 50, "twenty-one" 21, "two-hour" 2-hour)."""
    tens = "|".join(_TENS)
    ones = "|".join(w for w in _ONES if _ONES[w] < 10 and w != "zero")
    pattern = re.compile(rf"\b(?:({tens})(?:[- ]({ones}))?|{'|'.join(_ONES)})\b", re.I)

    def repl(m: re.Match[str]) -> str:
        w = m.group(0).lower()
        if m.group(1):
            return str(_TENS[m.group(1).lower()] + (_ONES[m.group(2).lower()] if m.group(2) else 0))
        return str(_ONES[w])

    return _scales(pattern.sub(repl, text))


def _add_date(out: list[Date], year: int | None, month: int, day: int) -> None:
    out.append(frozenset({(year, month, day)}))


def parse_dates(text: str) -> tuple[list[Date], str]:
    """(dates found, text with the dates blanked out). Month-first/day-first both handled."""
    found: list[Date] = []

    def iso(m: re.Match[str]) -> str:
        _add_date(found, int(m.group(1)), int(m.group(2)), int(m.group(3)))
        return " "

    def dmy(m: re.Match[str]) -> str:
        a, b, y = int(m.group(1)), int(m.group(3)), int(m.group(4))
        y += 2000 if y < 100 else 0
        if m.group(2) == ".":
            found.append(frozenset({(y, b, a)}))
        else:  # 3/12/2026 is ambiguous: accept either reading
            found.append(frozenset({(y, b, a), (y, a, b)}))
        return " "

    def day_val(g_num: str | None, g_word: str | None) -> int:
        return (
            int(g_num)
            if g_num
            else (_ORD_COMPOUND.get((g_word or "").lower()) or _ORD[(g_word or "").lower()])
        )

    def day_mon(m: re.Match[str]) -> str:
        mon = _MONTHS[m.group(3).lower().rstrip(".")]
        found.append(
            frozenset(
                {(int(m.group(4)) if m.group(4) else None, mon, day_val(m.group(1), m.group(2)))}
            )
        )
        return " "

    def mon_day(m: re.Match[str]) -> str:
        mon = _MONTHS[m.group(1).lower().rstrip(".")]
        found.append(
            frozenset(
                {(int(m.group(4)) if m.group(4) else None, mon, day_val(m.group(2), m.group(3)))}
            )
        )
        return " "

    def range_dm(m: re.Match[str]) -> str:
        year = f" {m.group(4)}" if m.group(4) else ""
        return f"{m.group(1)} {m.group(3)}{year} {m.group(2)} {m.group(3)}{year}"

    def range_md(m: re.Match[str]) -> str:
        year = f" {m.group(4)}" if m.group(4) else ""
        return f"{m.group(1)} {m.group(2)}{year} {m.group(1)} {m.group(3)}{year}"

    text = _DATE_ISO.sub(iso, text)
    text = _DATE_DMY.sub(dmy, text)
    text = _DATE_RANGE_DM.sub(range_dm, text)
    text = _DATE_RANGE_MD.sub(range_md, text)
    text = _DATE_DAY_MON.sub(day_mon, text)
    text = _DATE_MON_DAY.sub(mon_day, text)
    return [d for d in found if _valid(d)], text


def _valid(d: Date) -> bool:
    for y, mth, day in d:
        try:
            date(y or 2000, mth, day)
            return True
        except ValueError:
            continue
    return False


def _date_matches(want: Date, have: list[Date]) -> bool:
    for w in want:
        for h in have:
            for hy, hm, hd in h:
                if (hm, hd) == (w[1], w[2]) and (w[0] is None or hy is None or w[0] == hy):
                    return True
    return False


def number_values(text: str) -> set[str]:
    """Numbers by value ("03" = "3", "fifty" = "50", "11%" = "11 percent"), dates excluded."""
    _, rest = parse_dates(_normalise_number_words(_hundreds(_kilos(strip_cites(text)))))
    rest = _VERSION.sub(" ", rest)
    out: set[str] = set()
    for raw in _NUM.findall(rest):
        s = (
            raw.replace(",", "")
            if re.fullmatch(r"\d{1,3}(?:,\d{3})+", raw)
            else raw.replace(",", ".")
        )
        try:
            out.add(f"{float(s):g}")
        except ValueError:
            continue
    return out


def numbers(text: str) -> set[str]:  # kept for callers that only need the values
    return number_values(text)


# --------------------------------------------------------------------------- sentences

_ABBREV = frozenset(
    [
        "vs",
        "e.g",
        "i.e",
        "dr",
        "mr",
        "mrs",
        "ms",
        "prof",
        "etc",
        "approx",
        "inc",
        "ltd",
        "jr",
        "sr",
        "st",
        "fig",
        "cf",
        "ca",
        "no.",
        "est",
        "dept",
    ]
)
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")
_BULLET = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s+")


def _is_boundary(before: str, after: str) -> bool:
    """False when the full stop belongs to an abbreviation, an initial or a number."""
    if before.endswith("\n") or not before.rstrip().endswith((".", "!", "?")):
        return True
    word = re.split(r"\s", before.rstrip())[-1].lower().rstrip(".!?")
    if before.rstrip().endswith("."):
        if word.strip("([\"'") in _ABBREV or re.fullmatch(r"(?:[a-z]\.)+[a-z]?", word + "."):
            return False
        if re.fullmatch(r"[a-z]", word) and word != "i":
            return False  # an initial: "J. Smith"
        if (
            re.fullmatch(r"\d{1,2}", word)
            and not after[:1].isupper()
            and (not before.strip().replace(word + ".", "").strip() or after[:1].islower())
        ):
            return False
    return not after[:1].islower()


def split_sentences(text: str) -> list[str]:
    """Split keeping every character, so the pieces concatenate back to ``text``."""
    parts: list[str] = []
    last = 0
    for m in _SENTENCE_END.finditer(text):
        after = text[m.end() :]
        if "\n" not in m.group(0) and not _is_boundary(text[last : m.start() + 1], after):
            continue
        parts.append(text[last : m.end()])
        last = m.end()
    if last < len(text):
        parts.append(text[last:])
    # a citation that landed on its own after the full stop belongs to the sentence before
    merged: list[str] = []
    for p in parts:
        if merged and not strip_cites(p).strip() and CITE_ANY.search(p):
            merged[-1] += p
        else:
            merged.append(p)
    return merged


def _plain(text: str) -> str:
    return re.sub(r"[*_`]", "", _BULLET.sub("", strip_cites(text))).strip()


def _words_cased(text: str) -> list[tuple[str, int]]:
    return [(m.group(0), m.start()) for m in _WORD.finditer(text)]


def _starts_clause(text: str, pos: int) -> bool:
    before = text[:pos].rstrip()
    if not before:
        return True
    if before[-1] in ".!?":
        prev = re.split(r"\s", before)[-1].lower().rstrip(".!?")
        return prev not in _ABBREV and not re.fullmatch(r"[a-z]", prev)
    return before[-1] in "\"'“‘(-—•#[" or before.endswith("**")


def name_candidates(
    text: str, known: frozenset[str] = frozenset(), *, mid: bool = False
) -> set[str]:
    """Capitalised words that name someone or something: Priya, Staff, ADR, BM25, CTO.

    A word at the very start counts only when it is a known name (the first word of
    nearly every sentence is capitalised). ``mid`` says the text is itself a clause that
    follows another one, so its first word counts too.
    """
    out: set[str] = set()
    plain = _plain(text)
    for w, pos in _words_cased(plain):
        if w in _COMMON_CAPS or w.lower() in _MONTHS or w.lower() in _WEEKDAYS:
            continue
        caps = (w[0].isupper() and len(w) > 1) and (not w.isupper() or len(w) >= 2)
        if not caps:
            continue
        if _starts_clause(plain, pos) and not mid:
            if w.lower() in known or (w.isupper() and len(w) >= 2):
                out.add(w.lower())
            continue
        out.add(w.lower())
    return out


def source_names(sources: Iterable[str]) -> frozenset[str]:
    """Names seen in the sources (capitalised words that are not just sentence starters)."""
    out: set[str] = set()
    for s in sources:
        for seg in split_segments(s):
            out |= name_candidates(seg.text)
        for line in s.splitlines()[:1]:
            words = line.split()
            if 0 < len(words) <= 3 and all(w[:1].isupper() for w in words):
                out |= {w.lower() for w in words if w not in _COMMON_CAPS}
    return frozenset(out)


_GAP = re.compile(
    r"(?:records?|notes?|sources?|documents?|tasks?)\s+(?:do(?:es)?n[’']t|do(?:es)? not|doesnt)\s+"
    r"(?:mention|say|contain|show|include|have|cover|specify)"
    r"|couldn[’']t find|could not find|can[’']t find|cannot find|no (?:record|mention|information|"
    r"data|evidence|details?) (?:of|about|on|for)|not in your records|nothing in your "
    r"(?:records|notes)|no information|(?:isn[’']t|is not) (?:in|recorded)",
    re.I,
)
NO_ANSWER = _GAP
_LEAD_INS = frozenset(
    [
        "yes",
        "no",
        "sure",
        "okay",
        "ok",
        "here",
        "note",
        "answer",
        "summary",
        "thanks",
        "hello",
        "hi",
        "done",
        "overall",
        "however",
        "also",
    ]
)
_RHETORICAL_Q = re.compile(
    r"^(?:did|do|were|was|have|had|are|is) you (?:know|aware|remember)", re.I
)


def is_gap(text: str) -> bool:
    """An honest "your records don't say" — it claims nothing about the records."""
    return bool(_GAP.search(text))


def is_factual(sentence: str, known: frozenset[str] = frozenset()) -> bool:
    """Questions, headings and lead-ins make no claim about the records.

    But anything that names a person or contains a number is a claim, however short
    and however it ends or starts ("Priya disagreed.", "# Priya approved it").
    """
    plain = _plain(sentence)
    if not plain:
        return False
    heading = plain.startswith("#")
    plain = plain.lstrip("# ").strip()
    if not plain:
        return False
    words = re.findall(r"[A-Za-z0-9]{2,}", plain)
    has_digit = bool(re.search(r"\d", plain))
    has_name = bool(name_candidates(plain, known))
    if plain.endswith("?"):
        return bool(_RHETORICAL_Q.search(plain)) or has_digit or has_name
    if plain.endswith(":") or heading:
        return has_digit or has_name
    if len(words) >= 3:
        return True
    if has_digit or has_name:
        return True
    return len(words) == 2 and words[0].lower() not in _LEAD_INS


# --------------------------------------------------------------------------- segments


@dataclass(frozen=True)
class Seg:
    source: int  # index into the cited texts
    text: str
    title: str  # the title of the source it came from (first line)
    owner: str = ""  # "(me)" / "(Marcus)" at the end of an action item


_SPLIT_BODY = re.compile(r"\s+-\s+|\s*•\s*|\s+#{1,6}\s+|\s*\[[ xX]\]\s*|;\s+|\s+—\s+")


def split_segments(text: str, source: int = 0) -> list[Seg]:
    """The sentences/bullets/lines of one source."""
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    title = lines[0] if len(lines) > 1 else ""
    out: list[Seg] = []
    for line in lines:
        for chunk in _SPLIT_BODY.split(line):
            for sent in split_sentences(chunk):
                s = sent.strip()
                if not s or not re.search(r"\w", s):
                    continue
                m = re.search(r"\(([^()]{1,30})\)\s*\.?$", s)
                owner = m.group(1).strip().lower() if m else ""
                out.append(Seg(source, s, title, owner if re.fullmatch(r"[a-z]+", owner) else ""))
    return out


# --------------------------------------------------------------------------- clauses

_CLAUSE_SPLIT = re.compile(
    r"\s*;\s+|,?\s+\b(?:and|but|while|whereas|although|though|yet|because)\b\s+|,\s+so\s+|\s+so\s+(?=\w+\s+was\b)",
    re.I,
)
_FINITE = re.compile(
    r"\b(?:is|are|was|were|will|has|have|had|did|does|can|could|should|would|may|might|must)\b|\w{3,}ed\b",
    re.I,
)


def split_clauses(text: str) -> list[str]:
    """Split a sentence at and / but / while / so / though when both sides could stand alone."""
    plain = _plain(text)
    pieces: list[str] = []
    last = 0
    for m in _CLAUSE_SPLIT.finditer(plain):
        left, right = plain[last : m.start()], plain[m.end() :]
        nxt = _CLAUSE_SPLIT.search(right)
        right_head = right[: nxt.start()] if nxt else right
        if re.match(r"\s*(?:between|both)\b", left, re.I):
            continue
        # only a verb-led or sentence-like right side starts a new clause ("Priya and Marcus")
        if len(left.split()) < 3 or not (
            len(right_head.split()) >= 4 or _FINITE.search(right_head)
        ):
            continue
        pieces.append(left)
        last = m.end()
    pieces.append(plain[last:])
    return [p.strip(" ,.") for p in pieces if p.strip(" ,.")]


# --------------------------------------------------------------------------- numbers check
#
# A number in a claim is "found" when a cited source states it, in the same unit. A *derived*
# number (a difference, a sum, a percentage of two numbers) is accepted only when the sentence
# itself signals arithmetic ("more than", "in total", "25% longer") and the units agree; the
# arithmetic is then shown next to the sentence so the person checks a derivation, not a pass.

_TIME = re.compile(
    r"(?<![\d:.])(\d{1,2}):(\d{2})(?!\d)(?:\s*([ap])\.?m\b\.?)?|(?<![\d:.])(\d{1,2})\s*([ap])\.?m\b\.?",
    re.I,
)
_RATIO_11 = re.compile(r"\b1:1\b")
_YEAR_LIKE = re.compile(r"(?:19|20)\d\d")
_N = r"(\d+(?:\.\d+)?)"
_HM = re.compile(
    rf"{_N}\s*h(\d{{2}})\b"  # 1h45
    rf"|{_N}\s*(?:h|hrs?|hours?)\b\.?\s*(?:(?:and\s*)?(\d{{1,2}})\s*(?:m|mins?|minutes?)\b)?",
    re.I,
)
_MIN = re.compile(rf"{_N}[\s-]*(?:m|mins?|minutes?)\b", re.I)
_DAYS = re.compile(rf"{_N}[\s-]*(days?|weeks?)\b", re.I)
_HALF_HOUR = re.compile(r"\bhalf[\s-]+(?:an?\s+)?hour\b", re.I)
_HOUR_AND_HALF = re.compile(r"\b(?:an?|1)\s+hours?\s+and\s+(?:a\s+)?half\b", re.I)
_AN_HOUR = re.compile(r"\b(?:an|a)\s+hour\b", re.I)
_COUNT_NOUN = (
    r"(?:meeting|call|task|goal|skill|team|note|person|people|project|review|item|source|step|"
    r"point|session|time|hour|minute|day|week|month|year|document|page|decision)s?"
)
_ONE_COUNT = re.compile(rf"\b(?:a\s+single|one)\s+(?={_COUNT_NOUN}\b)", re.I)
_ONE_ANY = re.compile(r"\bone\b", re.I)
_AGO_N = r"(\d+|an?|o_?ne)"
_RELATIVE = re.compile(
    rf"\b{_AGO_N}\s+(day|week|fortnight)s?\s+ago\b|"
    rf"\bin\s+{_AGO_N}\s+(day|week|fortnight)s?\b(?!\s+(?:of|from))",
    re.I,
)
_LAST_WEEKDAY = re.compile(r"\blast\s+(" + "|".join(_WEEKDAYS) + r")\b", re.I)
_UNIT_DAYS = {"day": 1, "week": 7, "fortnight": 14}
_UNIT_WORD = re.compile(r"\b(?:minutes?|mins?|hours?|hrs?)\b|\d\s*[hm]\b", re.I)

# words that make a sentence arithmetic ("25% longer", "5h more than estimated", "17 in all")
_MORE = re.compile(
    r"\b(?:more|longer|higher|greater|larger|bigger|above|over|exceed\w*|overran|overrun|ahead|"
    r"slower|better|beat|beats|increase\w*|grew|grown|rose|gain\w*|improv\w*|lift\w*|up by|"
    r"too (?:long|high|many|much|big|low|short|small|few)|under-?estimat\w*)\b",
    re.I,
)
_LESS = re.compile(
    r"\b(?:less|fewer|shorter|lower|smaller|under|below|behind|short of|faster|worse|decreas\w*|"
    r"dropp?\w*|fell|down by|left|remaining|remain|to go|trail\w*|lagg?\w*)\b",
    re.I,
)
_DIFF = re.compile(
    r"\b(?:differen\w*|gap|delta|margin|points? (?:of|more|less|higher|lower))\b", re.I
)
_SUM = re.compile(
    r"\b(?:total\w*|in all|altogether|together|combined|sum|overall|across|both|plus|"
    r"adding up|add up|added up|adds up|amounts? to|came to|comes to|all in)\b",
    re.I,
)
_PCT_OF = re.compile(r"(?:%|percent)\s+of\b|\b(?:half|quarter)\s+of\b", re.I)
_APPROX = re.compile(
    r"\b(?:about|around|roughly|approximately|approx|nearly|almost|circa)\b|[≈~]", re.I
)
_AVG = re.compile(r"\b(?:averag\w*|mean|per|each|apiece)\b", re.I)
_MINUS = re.compile(
    r"\b(?:outside|excluding|except|without|minus|net of|not counting|apart from|other than|"
    r"after (?:removing|subtracting)|not in)\b",
    re.I,
)
_APART = re.compile(
    r"\b(?:apart|between|later|earlier|before|after|since|gap|separat\w+|passed|elapsed|interval)\b",
    re.I,
)
_END_CUE = re.compile(
    r"\b(?:end\w*|finish\w*|until|till|wrap\w*|over by|done by|through)\b|\d\s*(?:to|–|-|—)\s*\d",
    re.I,
)
_ALL = re.compile(r"\b(?:all|every|each|everything|none|entire|whole|of your|of the)\b", re.I)


@dataclass(frozen=True)
class Q:
    """One quantity: a value and what it counts (percent, minutes, days, count, year)."""

    value: float
    kind: str
    part: bool = False  # the "4" of "4h 30m": matches a claim, never feeds a derivation
    label: str = ""  # a claim's own words for it ("half", "once"), quoted when it is not found
    near: tuple[str, ...] = ()  # stems of the words beside it in the source, closest first


@dataclass(frozen=True)
class Rel:
    """A day the claim names relative to today: ``back`` days ago (negative: ahead), give or take
    ``slack`` days (a loose "a week ago"), or the last ``weekday`` (this one or the week before)."""

    back: int
    words: str
    slack: int = 0
    weekday: int | None = None


@dataclass(frozen=True)
class Figures:
    numbers: frozenset[float]
    dates: tuple[Date, ...]
    times: tuple[frozenset[int], ...]  # alternatives, in minutes since midnight
    percents: frozenset[float] = frozenset()
    quants: tuple[Q, ...] = ()
    groups: tuple[tuple[Q, ...], ...] = ()  # the quantities of each source sentence
    relative: tuple[Rel, ...] = ()  # "3 days ago", "yesterday", "last Friday"
    has_unit_word: bool = False  # the text names minutes/hours somewhere
    month_days: frozenset[int] = frozenset()  # "the 14th": a day of some month, no month named


_ORD_DAY = re.compile(r"\b(\d{1,2})(?:st|nd|rd|th)\b", re.I)
# "2 in the morning", "10 at night", "3 o'clock": the clock time, as digits the rest understands
_IN_THE = re.compile(
    r"(?<![\d:.])(\d{1,2})(?::(\d{2}))?\s*(?:o['’]?clock\s*)?(?:in\s+the|at)\s+"
    r"(morning|afternoon|evening|night)\b",
    re.I,
)
_OCLOCK = re.compile(r"(?<![\d:.])(\d{1,2})\s*o['’]?clock\b", re.I)
# "between 2 and 4 am", "3 to 5 pm": the meridiem belongs to both ends
_AM_RANGE = re.compile(
    r"(?<![\d:.])(\d{1,2})\s*(?:and|to|–|-)\s*(\d{1,2})\s*([ap])\.?m\b\.?(?!\w)", re.I
)
# a hedge before a time: "after 2", "just before 9", "around 4"
_AFTER_HEDGE = re.compile(r"\b(?:after|past)\s*$", re.I)
_BEFORE_HEDGE = re.compile(r"\b(?:before|nearly|almost|just\s+under|until|by)\s*$", re.I)
_ABOUT_HEDGE = re.compile(
    r"\b(?:about|around|roughly|approximately|approx|circa)\s*$|[≈~]\s*$", re.I
)
_HEDGE_WINDOW = 45  # minutes: "a little after two" is 02:14, not 02:00


def _clock_words(text: str) -> str:
    def part(m: re.Match[str]) -> str:
        h, mi, word = int(m.group(1)), m.group(2) or "00", m.group(3).lower()
        if h > 12:
            return m.group(0)
        pm = word in ("afternoon", "evening") or (word == "night" and h >= 6)
        return f"{h}:{mi} {'pm' if pm else 'am'}"

    text = _IN_THE.sub(part, text)
    text = _AM_RANGE.sub(
        lambda m: f"{m.group(1)} {m.group(3)}m and {m.group(2)} {m.group(3)}m", text
    )
    return _OCLOCK.sub(lambda m: f"{m.group(1)}:00", text)


_SPOKEN_TIME = re.compile(
    r"\b(?:(half|(?:a\s+)?quarter)\s+(past|to)\s+(\d{1,2})\b|noon|midday|midnight)(?!\s*:)", re.I
)


def _times(text: str) -> tuple[list[frozenset[int]], str]:
    found: list[frozenset[int]] = []
    text = _clock_words(text)

    def hedged(alts: set[int], before: str) -> frozenset[int]:
        """A time with a hedge ("a little after two") stands for the stretch around it."""
        if _AFTER_HEDGE.search(before):
            span = range(0, _HEDGE_WINDOW + 1)
        elif _BEFORE_HEDGE.search(before):
            span = range(-_HEDGE_WINDOW, 1)
        elif _ABOUT_HEDGE.search(before):
            span = range(-_HEDGE_WINDOW // 2, _HEDGE_WINDOW // 2 + 1)
        else:
            return frozenset(alts)
        return frozenset((a + d) % 1440 for a in alts for d in span)

    def repl(m: re.Match[str]) -> str:
        h = int(m.group(1) or m.group(4))
        mi = int(m.group(2) or 0)
        ap = (m.group(3) or m.group(5) or "").lower()
        if h > 24 or mi > 59:
            return m.group(0)
        before = text[max(0, m.start() - 24) : m.start()]
        if ap:
            h = h % 12 + (12 if ap == "p" else 0)
            found.append(hedged({h * 60 + mi}, before))
        else:
            alts = {h * 60 + mi}
            if h < 12:
                alts.add((h + 12) * 60 + mi)  # "4:00" may be 16:00
            found.append(hedged(alts, before))
        return " "

    def spoken(m: re.Match[str]) -> str:  # "noon", "a quarter to 3", "half past 2"
        word = m.group(0).lower()
        if m.group(1):
            h = int(m.group(3))
            if not 1 <= h <= 12:
                return m.group(0)
            mins = 30 if m.group(1).lower() == "half" else 15
            total = h * 60 + mins if m.group(2).lower() == "past" else h * 60 - mins
            found.append(frozenset({total % 1440, (total + 720) % 1440}))
        elif word == "midnight":
            found.append(frozenset({0}))
        else:
            found.append(frozenset({720}))
        return " "

    return found, _SPOKEN_TIME.sub(spoken, _TIME.sub(repl, text))


def _num(raw: str) -> float | None:
    s = raw.replace(",", "") if re.fullmatch(r"\d{1,3}(?:,\d{3})+", raw) else raw.replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


_TOKEN = re.compile(r"\d+(?:[.,]\d+)?[A-Za-z%]*|[A-Za-z][A-Za-z0-9@+']*|[.,;:!?\x00]")
_UNIT_TOKENS = frozenset(
    {"min", "mins", "minute", "minutes", "h", "hr", "hrs", "hour", "hours", "day", "days",
     "week", "weeks", "percent", "points", "point", "pts", "m", "x"}
)  # fmt: skip
_BOUNDARY = "\x00"
_CONNECTIVES = frozenset(
    {"against", "versus", "vs", "than", "over", "under", "from", "into", "between", "and", "or"}
)  # between two quantities: they end a label


_ROW_BREAK = re.compile(r"\|\s*\||-{3,}|\n")


def _near(text: str, start: int, end: int) -> tuple[str, ...]:
    """Stems of the words that name the quantity at ``text[start:end]`` ("hybrid 0.73": hybrid),
    the closest first: up to two content words before it (across a table's "|" but never across
    punctuation or another number) and the one right after it."""
    out: list[str] = []
    before = text[max(0, start - 48) : start]
    cut = max((m.end() for m in _ROW_BREAK.finditer(before)), default=0)  # not past a table row
    for m in reversed(list(_TOKEN.finditer(before[cut:]))):
        tok = m.group(0)
        low = tok.lower()
        if not tok[0].isalpha() or low in _STOPWORDS or low in _CONNECTIVES:
            break
        if low in _UNIT_TOKENS:
            continue
        out.append(_stem(low))
        if len(out) == 2:
            break
    after = re.match(r"\s*([A-Za-z][A-Za-z0-9@+']*)", text[end : end + 40])
    if after:
        low = after.group(1).lower()
        if low not in _STOPWORDS and low not in _UNIT_TOKENS:
            out.append(_stem(low))
    return tuple(x for x in dict.fromkeys(out) if x not in _LIGHT_STEMS)


_ONCE_CONJ = r"(?!\s+(?:the|a|an|it|they|you|we|he|she|this|that|your|there|all|i|every)\b)"
_OF_THE = r"(?:of|the|your|these|those|my|our)\b"
_WORD_QUANT: tuple[tuple[re.Pattern[str], float, str, str], ...] = (
    (re.compile(r"\btwice\b", re.I), 2, "count", "twice"),
    (re.compile(r"\bthrice\b", re.I), 3, "count", "three times"),
    (re.compile(rf"(?<!\bat )\bonce\b{_ONCE_CONJ}", re.I), 1, "count", "once"),
    (re.compile(r"\b(?:a|one)\s+dozen\b", re.I), 12, "count", "a dozen"),
    (re.compile(r"\ba\s+couple\s+of\b", re.I), 2, "count", "a couple of"),
    (re.compile(r"\ba\s+pair\s+of\b", re.I), 2, "count", "a pair of"),
    (re.compile(rf"\bhalf\s+(?={_OF_THE})", re.I), 50, "percent", "half"),
    (re.compile(rf"\b(?:a\s+|o_?ne\s+)?quarter\s+(?={_OF_THE})", re.I), 25, "percent", "a quarter"),
    (re.compile(rf"\b(?:three|3)\s+quarters\s+(?={_OF_THE})", re.I), 75, "percent", "3 quarters"),
)  # fmt: skip
# "the fourth quarter of 2026", "last quarter": a period, not a fraction
_PERIOD_QUARTER = re.compile(
    r"\b(?:first|second|third|fourth|1st|2nd|3rd|4th|last|next|this|previous|current|each|every)"
    r"\s+quarter\b",
    re.I,
)
_AT_LEAST: tuple[tuple[re.Pattern[str], float, str], ...] = (
    (re.compile(r"\bdozens\s+of\b", re.I), 24, "dozens of"),
    (re.compile(r"\bhundreds\s+of\b", re.I), 200, "hundreds of"),
    (re.compile(r"\bthousands\s+of\b", re.I), 2000, "thousands of"),
)
_AS = r"(?:long|much|many|big|large|high|often|fast|slow|short|tall|wide|heavy|good|bad)"
_RATIO = re.compile(
    rf"\b(twice|thrice|double|triple|half|(\d+(?:\.\d+)?)\s+times)\s+as\s+{_AS}\b"
    r"|\b(\d+(?:\.\d+)?)\s+times\s+(?:longer|more|bigger|larger|higher|faster|slower|shorter)\b"
    r"|\b(twice|double|triple)\s+the\s+(?:length|size|time|duration|amount|number)\b",
    re.I,
)
_RATIO_WORD = {"twice": 2.0, "double": 2.0, "thrice": 3.0, "triple": 3.0, "half": 0.5}
_DOZENS = re.compile(r"\b(\d+)\s+dozen\b", re.I)
_YESTERDAY = re.compile(r"\byesterday\b", re.I)
_TOMORROW = re.compile(r"\btomorrow\b", re.I)


_AND_A_HALF = re.compile(
    r"\b(\d+(?:\.\d+)?|o_?ne|an?)(?:\s+and\s+a\s+half|-and-a-half)\s+(hours?|hrs?|days?|weeks?|minutes?)\b",
    re.I,
)
_QUARTER_HOUR = re.compile(r"\b(?:(\d+|o_?ne|an?)\s+)?quarters?\s+of\s+an\s+hour\b", re.I)


def _and_a_half(m: re.Match[str]) -> str:  # "2 and a half hours" -> "2.5 hours"
    raw = m.group(1).lower()
    n = float(raw) if raw[0].isdigit() else 1.0
    return f"{n + 0.5:g} {m.group(2)}"


def _quarter_hour(m: re.Match[str]) -> str:  # "three quarters of an hour" -> "45 minutes"
    raw = (m.group(1) or "1").lower()
    return f"{(int(raw) if raw.isdigit() else 1) * 15} minutes"


def _scan(text: str, *, is_claim: bool) -> tuple[list[Q], list[Rel]]:
    """Quantities of ``text`` (dates and times already removed) and, for a claim, its
    "N days ago" / "in N days" / "yesterday" phrases as (days back, the claim's words)."""
    t = _AND_A_HALF.sub(_and_a_half, text)
    t = _QUARTER_HOUR.sub(_quarter_hour, t)
    t = _HALF_HOUR.sub("30 minutes", t)
    t = _HOUR_AND_HALF.sub("90 minutes", t)
    t = _AN_HOUR.sub("60 minutes", t)
    rel: list[Rel] = []
    out: list[Q] = []

    def take(
        rx: re.Pattern[str], make: Callable[[re.Match[str], tuple[str, ...]], list[Q]]
    ) -> None:
        nonlocal t
        cur = t

        def repl(m: re.Match[str]) -> str:
            out.extend(make(m, _near(cur, m.start(), m.end())))
            return f" {_BOUNDARY} "

        t = rx.sub(repl, t)

    if is_claim:

        def back(m: re.Match[str]) -> str:
            g = [x for x in m.groups() if x is not None]
            n = int(g[0]) if g[0].isdigit() else 1
            days = n * _UNIT_DAYS[g[1].lower()]
            slack = 1 if g[1].lower() != "day" else 0  # "a week ago" is not meant to the day
            ahead = m.group(0).lower().startswith("in ")
            rel.append(Rel(-days if ahead else days, m.group(0).strip(), slack))
            return " "

        t = _RELATIVE.sub(back, t)
        for m in _LAST_WEEKDAY.finditer(t):
            rel.append(Rel(0, m.group(0).lower(), 0, _WEEKDAYS.index(m.group(1).lower())))
        t = _LAST_WEEKDAY.sub(" ", t)
        for rx, back_days in ((_YESTERDAY, 1), (_TOMORROW, -1)):
            for m in rx.finditer(t):
                rel.append(Rel(back_days, m.group(0).lower()))
            t = rx.sub(" ", t)

        def word_quant(m: re.Match[str], value: float, kind: str, label: str) -> str:
            out.append(Q(value, kind, label=label))
            return " "

        def dozens(m: re.Match[str]) -> str:
            return word_quant(m, int(m.group(1)) * 12.0, "count", m.group(0))

        t = _PERIOD_QUARTER.sub(" ", t)

        def ratio(m: re.Match[str]) -> str:
            head = (m.group(1) or m.group(4) or "").lower()
            if m.group(2) or m.group(3):  # "3 times as long", "3 times longer"
                value = float(m.group(2) or m.group(3))
            else:
                value = _RATIO_WORD[head]
            out.append(Q(value, "ratio", label=" ".join(m.group(0).split()).lower()))
            return " "

        t = _RATIO.sub(ratio, t)
        for rx_al, floor, label_al in _AT_LEAST:

            def at_least(m: re.Match[str], v: float = floor, lb: str = label_al) -> str:
                out.append(Q(v, "atleast", label=lb))
                return " "

            t = rx_al.sub(at_least, t)
        t = _DOZENS.sub(dozens, t)
        for rx, value, kind, label in _WORD_QUANT:

            def sub(m: re.Match[str], v: float = value, k: str = kind, lb: str = label) -> str:
                return word_quant(m, v, k, lb)

            t = rx.sub(sub, t)

    def hm(m: re.Match[str], near: tuple[str, ...]) -> list[Q]:
        hours = float(m.group(1) or m.group(3))
        mins = float(m.group(2) or m.group(4) or 0)
        qs = [Q(round(hours * 60 + mins, 4), "minutes", near=near)]
        if mins:
            qs += [Q(round(hours * 60, 4), "minutes", True), Q(mins, "minutes", True)]
        return qs

    take(_HM, hm)
    take(_MIN, lambda m, nr: [Q(float(m.group(1)), "minutes", near=nr)])
    take(
        _DAYS,
        lambda m, nr: [
            Q(float(m.group(1)) * (7 if m.group(2).lower().startswith("w") else 1), "days", near=nr)
        ],
    )
    take(_PERCENT, lambda m, nr: [Q(float(m.group(1)), "percent", near=nr)])
    for m in _NUM.finditer(t):
        raw = m.group(0)
        v = _num(raw)
        if v is None:
            continue
        year = float(v).is_integer() and _YEAR_LIKE.fullmatch(str(int(v))) and "," not in raw
        out.append(Q(v, "year" if year else "count", near=_near(t, m.start(), m.end())))
    return out, rel


_SMALL_WORDS = {w: v for w, v in _ONES.items() if 0 < v < 10}
_HUNDRED = re.compile(
    r"\b(?:(\d+)|(an?|one|" + "|".join(_SMALL_WORDS) + r"))\s+hundred\b(?:\s+and\s+(\d{1,2})\b)?"
    r"|\b(top|first|last|next)\s+hundred\b",
    re.I,
)


def _hundreds(text: str) -> str:
    """ "two hundred" -> 200, "a hundred and 5" -> 105, "the top hundred" -> the top 100."""

    def repl(m: re.Match[str]) -> str:
        if m.group(4):
            return f"{m.group(4)} 100"
        word = (m.group(2) or "").lower()
        n = int(m.group(1)) if m.group(1) else _SMALL_WORDS.get(word, 1)
        return str(n * 100 + (int(m.group(3)) if m.group(3) else 0))

    return _HUNDRED.sub(repl, text)


def figures(
    text: str, *, is_claim: bool = False, with_groups: bool = True, derive: bool = True
) -> Figures:
    """Quantities (dates and times set apart) in ``text``, normalised by value and unit."""
    t = strip_cites(text)
    if is_claim:  # "one meeting" is a quantity, "one of the teams" is not
        t = _ONE_COUNT.sub("1 ", t)
        t = _ONE_ANY.sub("o_ne", t)
    t = _RATIO_11.sub(" ", t)
    t = _hundreds(_kilos(t))
    t = _normalise_number_words(t)
    dates, t = parse_dates(t)
    month_days = frozenset(int(d) for d in _ORD_DAY.findall(t))
    times, t = _times(t)
    t = _VERSION.sub(" ", t)
    quants, rel = _scan(t, is_claim=is_claim)
    groups: tuple[tuple[Q, ...], ...] = ()
    if not is_claim and with_groups:
        sets = (
            figures(sg.text, with_groups=False, derive=False).quants for sg in split_segments(text)
        )
        groups = tuple(g for g in sets if len(g) > 1)
    return Figures(
        frozenset(q.value for q in quants),
        tuple(dates),
        tuple(times),
        frozenset(q.value for q in quants if q.kind == "percent"),
        tuple(quants),
        groups,
        tuple(rel),
        bool(_UNIT_WORD.search(t)),
        month_days,
    )


def _close(a: float, b: float, tol: float = 0.005) -> bool:
    return abs(a - b) < tol


def _fmt(v: float, kind: str) -> str:
    if kind == "percent":
        return f"{v:g}%"
    if kind == "minutes":
        h, m = divmod(round(v), 60)
        return f"{h}h {m}m" if h and m else (f"{h}h" if h else f"{m} min")
    if kind == "days":
        return f"{v:g} day{'' if v == 1 else 's'}"
    return f"{v:g}"


@dataclass(frozen=True)
class NumberCheck:
    missing: list[str]
    derived: list[str]  # the arithmetic of each accepted derived number, "125% − 100% = 25%"
    problems: list[str] = field(default_factory=list)  # derived from other values than compared


def _values(f: Figures, kind: str) -> list[float]:
    return [x.value for x in f.quants if x.kind == kind and not x.part]


@dataclass(frozen=True)
class Ctx:
    """What a derivation may use besides the numbers: the claim's words in order, the cited
    sources' titles, how many sources are cited, and whether the claim says "about"."""

    order: tuple[str, ...]  # stems of the claim's words, in order
    titles: tuple[frozenset[str], ...]  # stems of each cited source's title line
    n_cited: int
    approx: bool
    sections: tuple[tuple[frozenset[str], int], ...] = ()  # (heading stems, items) of the sources
    words: frozenset[str] = frozenset()  # every stem of the claim, filler words too
    counted: frozenset[str] = frozenset()  # what the sources count ("2 meetings": meeting)
    at: tuple[tuple[str, int], ...] = ()  # (stem, offset) of the claim's words
    cue_at: int = -1  # offset of the first "more"/"less" word of the claim


@dataclass(frozen=True)
class Cand:
    """One way a number could have been worked out: the larger operand and the smaller one."""

    how: str
    big: frozenset[str]  # stems naming the larger operand in its source
    small: frozenset[str]
    others: frozenset[str]  # stems naming the other numbers beside them
    shown: str = ""  # "hybrid and bm25", for the message


_POSSESSIVE = re.compile(r"['’]s\b")
_FAR = 100_000  # an offset after everything else in a sentence
_COMPARED_LEAD = re.compile(
    r"^\W*(?:as\s+)?(?:compared\s+(?:with|to)|in\s+comparison\s+(?:with|to)|relative\s+to|"
    r"versus|vs\.?|against)\b[^,;:]*,",
    re.I,
)


def _lead_end(text: str) -> int:
    """Where a leading "Compared with X," ends (0 when the sentence does not start so)."""
    m = _COMPARED_LEAD.match(text)
    return m.end() if m else 0


def _claim_positions(text: str, *, light: bool = True) -> tuple[tuple[str, int], ...]:
    """(stem, offset) of each word of ``text`` (single letters too: "k = 60")."""
    out: list[tuple[str, int]] = []
    # "Hybrid's recall" names hybrid: drop the possessive, keeping every offset where it was
    plain = _POSSESSIVE.sub(lambda m: " " * len(m.group(0)), text.replace("-", " "))
    lead_end = _lead_end(text)
    for m in re.finditer(r"[A-Za-z][A-Za-z0-9@+']*", plain):
        lw = m.group(0).lower()
        if lw in _STOPWORDS or lw in _NEGATIONS or lw in _UNIT_TOKENS or lw in _MONTHS:
            continue
        st = _stem(lw)
        if st not in _LIGHT_STEMS or not light:
            # "Compared with BM25, hybrid is higher": what follows "compared with" is the
            # yardstick, said before the subject; count it as said after (as "than BM25" is)
            out.append((st, m.start() + (_FAR if m.start() < lead_end else 0)))
    return tuple(out)


def _claim_order(text: str, *, light: bool = True) -> tuple[str, ...]:
    """Stems of the words of ``text`` in order."""
    return tuple(st for st, _ in _claim_positions(text, light=light))


def _title_stems(source: str) -> frozenset[str]:
    lines = [ln.strip() for ln in source.splitlines() if ln.strip()]
    return frozenset(_claim_order(lines[0])) if len(lines) > 1 else frozenset()


def _judge(c: Cand, ctx: Ctx, more: bool, less: bool) -> str:
    """ "ok", "operands" (the sentence names another value of the same table or sentence) or
    "direction" (the larger one is said to be less, or the smaller one more)."""
    words = set(ctx.order)
    hits_big, hits_small = words & c.big, words & c.small
    if words & (c.others - c.big - c.small):
        return "operands"
    if more == less or not (hits_big or hits_small):
        return "ok"
    first = {st: pos for st, pos in reversed(ctx.at)}  # first offset of each stem
    big_at = min((first[w] for w in hits_big if w in first), default=None)
    small_at = min((first[w] for w in hits_small if w in first), default=None)
    if big_at is not None and small_at is not None:
        subject_big = big_at < small_at
        # Both are named: the direction is certain only when the cue stands between them
        # ("hybrid is higher than BM25"). Anything else ("hybrid and BM25 are both higher") is
        # not a claim about which is which: say nothing about direction.
        lo, hi = sorted((big_at, small_at))
        if not lo < ctx.cue_at < hi:
            return "ok"
    else:  # one side named: before the cue it is the subject, after it ("under the estimate")
        named_at = big_at if big_at is not None else small_at
        before_cue = named_at is not None and named_at < ctx.cue_at
        subject_big = (big_at is not None) == before_cue
    if (subject_big and less) or (not subject_big and more):
        return "direction"
    return "ok"


def _near_ok(v: float, x: float, tol: float, ctx: Ctx) -> bool:
    """Equal within ``tol``; with "about" in the claim, within 5% of the source's value."""
    return abs(v - x) <= tol or (ctx.approx and abs(v - x) <= 0.05 * abs(x))


def _sum_or_diff(
    q: Q, have: list[Figures], claim: str, claim_q: list[Q], ctx: Ctx, cue: bool, summing: bool
) -> list[Cand]:
    """Sums and differences of two quantities of the same unit (``q``'s own)."""
    v, kind = q.value, q.kind
    tol = 0.5 if float(v).is_integer() else 0.0051
    out: list[Cand] = []
    listed = {x.value for x in claim_q if x is not q and x.kind in (kind, "count")}
    if cue:  # a difference inside one source sentence ...
        for f in have:
            for g in f.groups:
                vs = sorted({x.value for x in g if x.kind == kind and not x.part})
                for a in vs:
                    for b in vs:
                        qa = next(x for x in g if x.value == a and x.kind == kind)
                        qb = next(x for x in g if x.value == b and x.kind == kind)
                        others = frozenset().union(
                            *(
                                frozenset(x.near[:1])
                                for x in g
                                if x not in (qa, qb) and x.value not in (a, b)
                            )
                        )
                        if a > b and _near_ok(v, a - b, tol, ctx):
                            how = f"{_fmt(a, kind)} − {_fmt(b, kind)} = {_fmt(v, kind)}"
                            out.append(Cand(how, frozenset(qa.near), frozenset(qb.near), others))
                        elif (
                            kind == "count"
                            and 0 < b < a <= 1.0001
                            and _close(v, (a - b) * 100, 0.51)
                        ):
                            how = f"({a:g} − {b:g}) × 100 = {v:g} points"  # 0.73 − 0.62
                            out.append(Cand(how, frozenset(qa.near), frozenset(qb.near), others))
        # ... or between two sources: the claim names both (their titles, or the two numbers)
        per = [[x for x in f.quants if x.kind == kind and not x.part] for f in have]
        for i, qs_i in enumerate(per):
            for j, qs_j in enumerate(per):
                if i == j:
                    continue
                for qa in qs_i:
                    for qb in qs_j:
                        if qa.value > qb.value and _near_ok(v, qa.value - qb.value, tol, ctx):
                            named = (qa.value in listed and qb.value in listed) or bool(
                                ctx.titles[i] & set(ctx.order) and ctx.titles[j] & set(ctx.order)
                            )
                            if named:
                                a_, b_ = _fmt(qa.value, kind), _fmt(qb.value, kind)
                                how = f"{a_} − {b_} = {_fmt(v, kind)}"
                                out.append(Cand(how, ctx.titles[i], ctx.titles[j], frozenset()))
        # the same source, two segments, both numbers written in the claim
        for f in have:
            vals = sorted(set(_values(f, kind)))
            for hi in vals:
                for lo in vals:
                    if hi > lo and hi in listed and lo in listed and _near_ok(v, hi - lo, tol, ctx):
                        how = f"{_fmt(hi, kind)} − {_fmt(lo, kind)} = {_fmt(v, kind)}"
                        out.append(Cand(how, frozenset(), frozenset(), frozenset()))
    # a sum of two quantities of two different cited sources; or of one source when the claim
    # itself lists both addends
    per_source = [_values(f, kind) for f in have]
    for i, vals_i in enumerate(per_source):
        for j, vals_j in enumerate(per_source):
            if j < i:
                continue
            for x_a in vals_i:
                for x_b in vals_j:
                    if j == i and not (x_a != x_b and x_a in listed and x_b in listed):
                        continue
                    if _near_ok(v, x_a + x_b, tol, ctx) and (
                        j == i or summing or (x_a in listed and x_b in listed)
                    ):
                        how = f"{_fmt(x_a, kind)} + {_fmt(x_b, kind)} = {_fmt(x_a + x_b, kind)}"
                        out.append(Cand(how, frozenset(), frozenset(), frozenset()))
    return out


def _average(q: Q, have: list[Figures], claim: str, ctx: Ctx) -> str | None:
    """A mean of the sources' values ("averaged 52.5 minutes") or a total per item."""
    if not _AVG.search(claim):
        return None
    v, kind = q.value, q.kind
    tol = 0.5 if float(v).is_integer() else 0.0051
    per = [sorted(set(_values(f, kind))) for f in have]
    singles = [xs[0] for xs in per if len(xs) == 1]
    if len(singles) == len(per) and len(per) >= 2:
        mean = sum(singles) / len(singles)
        if _near_ok(v, mean, tol, ctx):
            parts = " + ".join(_fmt(x, kind) for x in singles)
            return f"({parts}) ÷ {len(singles)} = {_fmt(mean, kind)}"
    for i, xs in enumerate(per):
        for j, ys in enumerate(per):
            if j <= i:
                continue
            for a in xs:
                for b in ys:
                    if _near_ok(v, (a + b) / 2, tol, ctx):
                        return f"({_fmt(a, kind)} + {_fmt(b, kind)}) ÷ 2 = {_fmt(v, kind)}"
    counts = sorted({x for f in have for x in _values(f, "count") if x >= 2})
    totals = sorted({x for f in have for x in _values(f, kind)})
    for tot in totals:
        for n in counts:
            if _near_ok(v, tot / n, tol, ctx):
                return f"{_fmt(tot, kind)} ÷ {n:g} = {_fmt(tot / n, kind)}"
    return None


def _ratio(q: Q, have: list[Figures]) -> str | None:
    """ "Twice as long": two values of one unit in the sources whose ratio is that."""
    want = q.value
    wants = (
        [want] if re.search(r"\bas\b", q.label) or want <= 1 else [want, want + 1]
    )  # "3 times longer"
    for kind in ("minutes", "days", "percent", "count"):
        vals = sorted({v for f in have for v in _values(f, kind) if v > 0})
        for hi in vals:
            for lo in vals:
                if hi <= lo and want >= 1:
                    continue
                if lo <= hi and want < 1:
                    continue
                for w in wants:
                    if abs((hi / lo) - w) <= 0.02 * w:
                        return f"{_fmt(hi, kind)} ÷ {_fmt(lo, kind)} = {w:g}"
    return None


def _days_apart(q: Q, have: list[Figures], claim: str) -> str | None:
    """ "Three days apart, 30 November and 3 December": the days between two dates."""
    if q.kind != "days" or not _APART.search(claim):
        return None
    found = sorted({(y, mo, d) for f in have for dt in f.dates for y, mo, d in dt if y})
    for i, (y1, m1, d1) in enumerate(found):
        for y2, m2, d2 in found[i + 1 :]:
            try:
                gap = abs((date(y2, m2, d2) - date(y1, m1, d1)).days)
            except ValueError:
                continue
            if gap == round(q.value):
                return f"{d1:02d}/{m1:02d} → {d2:02d}/{m2:02d} = {gap} days"
    return None


def _counted(q: Q, ctx: Ctx, claim: str) -> str | None:
    """ "Only one task is blocked [3]", "both meetings": a count that equals what is cited, or
    the items of a list the sources hold under a heading the claim names."""
    if q.kind != "count" or not float(q.value).is_integer() or q.value < 1:
        return None
    n = int(q.value)
    if ctx.counted & ctx.words:
        return None  # the sources state a count of this very thing: it must match that
    if n == ctx.n_cited:
        return f"counted {n} cited source{'s' if n != 1 else ''}"
    for heading, items in ctx.sections:
        if items == n and heading & ctx.words:
            return f"counted {n} listed items"
    return None


def _derive(
    q: Q, have: list[Figures], claim: str, claim_q: list[Q], ctx: Ctx
) -> tuple[str | None, str | None]:
    """(the arithmetic that gives ``q`` from the cited sources, why it was refused).

    Needs a cue in the sentence ("more than", "in total", "per"); then the operands must be
    the values the sentence compares: if it names another value of the same table or sentence,
    or says it the other way round ("less" for the larger one), the number is refused.
    """
    more, less = bool(_MORE.search(claim)), bool(_LESS.search(claim))
    diff, summing = bool(_DIFF.search(claim)), bool(_SUM.search(claim))
    cue = more or less or diff or bool(_MINUS.search(claim))
    v, kind = q.value, q.kind
    tol = 0.5 if float(v).is_integer() else 0.051

    if kind == "percent":
        pcts = {x for f in have for x in _values(f, "percent")}
        for x in sorted(pcts):
            if (more or diff) and x > 100 and _close(v, x - 100):
                return f"{_fmt(x, 'percent')} − 100% = {_fmt(v, 'percent')}", None
            if (less or diff) and x < 100 and _close(v, 100 - x):
                return f"100% − {_fmt(x, 'percent')} = {_fmt(v, 'percent')}", None
        cands: list[Cand] = []
        if cue:
            for f in have:
                for g in f.groups:
                    ps = sorted({x.value for x in g if x.kind == "percent" and not x.part})
                    for a in ps:
                        for b in ps:
                            if a > b and _close(v, a - b):
                                pa, pb, pv = (
                                    _fmt(a, "percent"),
                                    _fmt(b, "percent"),
                                    _fmt(v, "percent"),
                                )
                                how = f"{pa} − {pb} = {pv}"
                                cands.append(Cand(how, frozenset(), frozenset(), frozenset()))
        for f in have:
            for g in f.groups:
                cs = [x for x in g if x.kind in ("count", "minutes") and x.value > 0 and not x.part]
                for qa in cs:
                    for qb in cs:
                        a, b = qa.value, qb.value
                        if a == b:
                            continue
                        # the other rows' own names (words only one row has, not a column
                        # header): naming one of them means the sentence is about another pair
                        counts: dict[str, int] = {}
                        for row in cs:
                            for w in set(row.near):
                                counts[w] = counts.get(w, 0) + 1
                        others = frozenset(
                            w
                            for row in cs
                            if row not in (qa, qb)
                            for w in row.near[:2]
                            if counts[w] == 1
                        )
                        how = ""
                        if qa.kind != qb.kind:
                            continue
                        if more and a > b and _near_ok(v, (a / b - 1) * 100, tol, ctx):
                            how = f"{a:g} ÷ {b:g} − 1 ≈ {_fmt(v, 'percent')}"
                        elif less and a < b and _near_ok(v, (1 - a / b) * 100, tol, ctx):
                            how = f"1 − {a:g} ÷ {b:g} ≈ {_fmt(v, 'percent')}"
                        elif _PCT_OF.search(claim) and _near_ok(v, a / b * 100, tol, ctx):
                            how = f"{a:g} ÷ {b:g} ≈ {_fmt(v, 'percent')}"
                        if how:
                            big, small = (qa, qb) if qa.value > qb.value else (qb, qa)
                            cands.append(
                                Cand(how, frozenset(big.near), frozenset(small.near), others)
                            )
        if cands:
            return _pick(cands, ctx, more, less)
        if v in (0.0, 100.0) and _ALL.search(claim):
            return f"all or none of them = {_fmt(v, 'percent')}", None
        return None, None

    if kind == "ratio":
        return _ratio(q, have), None
    if kind not in ("minutes", "days", "count"):
        return None, None
    why: str | None = None
    cands = _sum_or_diff(q, have, claim, claim_q, ctx, cue, summing)
    if cands:
        picked, why = _pick(cands, ctx, more, less)
        if picked:
            return picked, None
    avg = _average(q, have, claim, ctx)
    if avg:
        return avg, None
    gap = _days_apart(q, have, claim)
    if gap:
        return gap, None
    counted = _counted(q, ctx, claim)
    if counted:
        return counted, None
    return None, why


def _pick(cands: list[Cand], ctx: Ctx, more: bool, less: bool) -> tuple[str | None, str | None]:
    refused: list[str] = []
    for c in cands:
        verdict = _judge(c, ctx, more, less)
        if verdict == "ok":
            return c.how, None
        refused.append(f"{c.how} ({verdict})")
    first = cands[0]
    if _judge(first, ctx, more, less) == "direction":
        return None, f"{first.how} — the sentence says it the other way round"
    return None, f"{first.how} compares other values than the sentence names"


def _direct(q: Q, have: list[Figures], claim_has_unit: bool, approx: bool = False) -> bool:
    """Does a cited source state this quantity, in the same unit? With "about" in the claim,
    a value within 5% of one the source states counts."""
    qs = [x for f in have for x in f.quants]
    if q.kind == "atleast":  # "hundreds of queries": some count in the sources is that large
        return any(x.kind == "count" and not x.part and x.value >= q.value for x in qs)
    if q.kind == "ratio":
        return False  # a ratio is worked out between two values (see ``_ratio``)
    if any(x.kind == q.kind and _close(q.value, x.value) for x in qs):
        return True
    if approx and any(
        x.kind == q.kind and not x.part and abs(q.value - x.value) <= 0.05 * abs(x.value)
        for x in qs
    ):
        return True
    if q.kind == "percent":  # 73% from 0.73 is a change of unit, not arithmetic
        return any(_close(q.value, x.value * 100) for x in qs if x.kind == "count")
    if q.kind == "count":
        if any(_close(q.value, x.value / 100) for x in qs if x.kind == "percent"):
            return True  # "a factor of 1.25" from 125%
        if any(_close(q.value, x.value) for x in qs if x.kind == "year"):
            return True  # an id such as INFRA-2291 that looks like a year in the source
        # "45 for Index sharding and 60 for ...": a bare number in a sentence about minutes
        # ("14.5 hours of the 189": the second is hours too)
        return claim_has_unit and any(
            _close(q.value, x.value) or _close(q.value, x.value / 60)
            for x in qs
            if x.kind == "minutes" and not x.part
        )
    if q.kind == "year":
        if any(_close(q.value, x.value) for x in qs if x.kind == "count"):
            return True
        return any(hy == q.value for f in have for d in f.dates for hy, _, _ in d)
    return False


_FULL_MONTHS = {k: v for k, v in _MONTHS.items() if len(k) > 4 or k in ("june", "july", "may")}
_MONTH_CAP = re.compile(
    r"(?<![\w-])(" + "|".join(k.capitalize() for k in _FULL_MONTHS) + r")(?![\w-])(?!\s+\d)"
)
_MONTH_LEAD = re.compile(
    r"\b(?:in|of|for|during|since|until|by|from|to|every|last|next|this|early|late|mid|end|"
    r"before|after|through|throughout|and|or)\s+$",
    re.I,
)


def _source_months(texts: list[str], dates: list[Date]) -> set[int] | None:
    """The months the sources speak of; None when a source covers a whole year ("year 2026")."""
    months = {mo for d in dates for _, mo, _ in d}
    for t in texts:
        if re.search(r"\byear\s+\d{4}\b|\bannual\w*\b|\bthis year\b", t, re.I):
            return None
        months |= {int(m) for m in re.findall(r"\b\d{4}-(0[1-9]|1[0-2])(?!\d|-\d)", t)}
        for q in re.findall(r"\b\d{4}-?Q([1-4])\b", t, re.I):
            months |= set(range(3 * int(q) - 2, 3 * int(q) + 1))
        months |= {v for k, v in _MONTHS.items() if re.search(rf"\b{k}\b", t, re.I) and len(k) > 3}
    return months


def _month_mismatches(plain: str, texts: list[str], dates: list[Date]) -> list[str]:
    """A month named alone ("your goal for January") that none of the cited sources is about."""
    _, rest = parse_dates(_normalise_number_words(plain))
    named = [
        m
        for m in _MONTH_CAP.finditer(rest)
        if m.group(1) != "May" or _MONTH_LEAD.search(rest[: m.start()])
    ]
    if not named:
        return []
    have = _source_months(texts, dates)
    if have is None:
        return []
    return [m.group(1) for m in named if _MONTHS[m.group(1).lower()] not in have]


def _weekday_mismatches(claim: str, have: list[Figures], today: date | None) -> list[str]:
    """A weekday written beside a date must be that date's weekday."""
    bad: list[str] = []
    for m in re.finditer(r"\b(" + "|".join(_WEEKDAYS) + r")\b", claim, re.I):
        want = _WEEKDAYS.index(m.group(1).lower())
        after = claim[m.end() : m.end() + 26]
        before = claim[max(0, m.start() - 26) : m.start()]
        part = ""
        if re.match(rf"[\s,.-]*(?:the\s+)?(?:\d|{_MON})", after, re.I):
            part = after
        elif re.search(rf"(?:\d{{4}}|\d{{1,2}}(?:st|nd|rd|th)?|{_MON})[\s,.-]*$", before, re.I):
            part = before
        if not part:
            continue
        dates, _ = parse_dates(_normalise_number_words(part))
        if len(dates) != 1:
            continue
        ok = False
        for y, mo, d in dates[0]:
            years = (
                {y}
                if y
                else {
                    hy
                    for f in have
                    for h in f.dates
                    for hy, hm, hd in h
                    if hy and (hm, hd) == (mo, d)
                }
                or {(today or date.today()).year}
            )
            for yy in years:
                with contextlib.suppress(ValueError):
                    ok = ok or date(yy, mo, d).weekday() == want
        if not ok:
            shown = " ".join(part.split()[:2]).strip(",.")
            bad.append(f"{m.group(1).capitalize()} {shown}".strip())
    return bad


_WEEKDAY_ABBR = re.compile(
    r"\b(mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?s?\b", re.I
)
_WEEKDAY_ANY = re.compile(r"\b(" + "|".join(_WEEKDAYS) + r")s?\b", re.I)
# repetition, or a day counted from today: not checked against the sources' weekdays
_WEEKDAY_SKIP = re.compile(
    r"\b(?:yesterday|today|tomorrow|tonight|ago|from now|every|each|weekly|usually|typically|"
    r"always|"
    r"normally|generally|mostly|often|used to)\b|\blast\s+(?:" + "|".join(_WEEKDAYS) + r")\b",
    re.I,
)


def _bare_weekday_mismatches(
    claim: str, texts: list[str], have: list[Figures], today: date | None
) -> list[str]:
    """A weekday named with no date ("the review was on Thursday") must be a weekday the sources
    give: the weekday of one of their dates, or a weekday they name. Silent when the sources have
    no weekday at all (nothing to compare with) and for repeating or relative phrasing."""
    if _WEEKDAY_SKIP.search(claim):
        return []
    allowed: set[int] = set()
    for t in texts:
        for m in _WEEKDAY_ANY.finditer(t):
            allowed.add(_WEEKDAYS.index(m.group(1).lower()))
        for m in _WEEKDAY_ABBR.finditer(t):
            allowed.add([w[:3] for w in _WEEKDAYS].index(m.group(1).lower()[:3]))
    year = (today or date.today()).year
    for f in have:
        for d in f.dates:
            for y, mo, dy in d:
                with contextlib.suppress(ValueError):
                    allowed.add(date(y or year, mo, dy).weekday())
    if not allowed:
        return []
    bad: list[str] = []
    for m in _WEEKDAY_ANY.finditer(claim):
        after = claim[m.end() : m.end() + 26]
        before = claim[max(0, m.start() - 26) : m.start()]
        if re.match(rf"[\s,.-]*(?:the\s+)?(?:\d|{_MON})", after, re.I) or re.search(
            rf"(?:\d{{4}}|\d{{1,2}}(?:st|nd|rd|th)?|{_MON})[\s,.-]*$", before, re.I
        ):
            continue  # a dated weekday: see _weekday_mismatches
        if _WEEKDAYS.index(m.group(1).lower()) not in allowed:
            bad.append(m.group(1).capitalize())
    return bad


def _section_counts(texts: list[str]) -> tuple[tuple[frozenset[str], int], ...]:
    """Lists the sources hold under a heading: ("decisions", 2) for "## Decisions - A - B"."""
    out: list[tuple[frozenset[str], int]] = []
    for text in texts:
        for part in re.split(r"(?:^|\s)#{1,6}\s+", text):
            m = re.match(r"([A-Za-z][A-Za-z ]{1,30}?)\s+-\s+(.*)", part.strip(), re.S)
            if m:
                items = [i for i in re.split(r"\s+-\s+", m.group(2)) if i.strip()]
                out.append((frozenset(_claim_order(m.group(1), light=False)), len(items)))
    return tuple(out)


def _end_times(tm: frozenset[int], cited_texts: list[str], plain: str) -> str | None:
    """A time that is a start plus a length in the same source sentence ("16:00, 30 min": 16:30)
    — accepted only where the sentence is about when something ended."""
    if not _END_CUE.search(plain):
        return None
    for text in cited_texts:
        for seg in split_segments(text):
            f = figures(seg.text, with_groups=False, derive=False)
            mins = sorted({x.value for x in f.quants if x.kind == "minutes" and not x.part})
            for start in f.times:
                for st in start:
                    for length in mins:
                        end = (st + int(length)) % (24 * 60)
                        if end in tm:
                            return (
                                f"{st // 60:02d}:{st % 60:02d} + {_fmt(length, 'minutes')} = "
                                f"{end // 60:02d}:{end % 60:02d}"
                            )
    return None


def check_numbers(
    claim: str, cited_texts: list[str], extra: str = "", today: date | None = None
) -> NumberCheck:
    """Numbers, dates and times of the claim found in none of the cited sources, and the
    arithmetic behind each derived number that was accepted."""
    plain = strip_cites(claim)
    want = figures(plain, is_claim=True)
    texts = [t for t in [*cited_texts, extra] if t]
    have = [figures(t) for t in texts]
    cue_m = _MORE.search(plain) or _LESS.search(plain)
    ctx = Ctx(
        _claim_order(plain),
        tuple(_title_stems(t) for t in texts),
        len([t for t in cited_texts if t]),
        bool(_APPROX.search(plain)),
        _section_counts(texts),
        frozenset(_claim_order(plain, light=False)),
        frozenset(
            _stem(_stem(w.lower()))
            for t in texts
            for _, w in re.findall(r"\b(\d{1,3})\s+([A-Za-z]{3,})", t)
            if w.lower() not in _UNIT_TOKENS and w.lower() not in _MONTHS
        ),
        _claim_positions(plain),
        cue_m.start() if cue_m else -1,
    )
    missing: list[str] = []
    derived: list[str] = []
    problems: list[str] = []
    have_dates = [d for f in have for d in f.dates]
    for d in want.dates:
        if not _date_matches(d, have_dates):
            y, mo, dy = sorted(d, key=lambda x: (x[0] is None, x))[0]
            missing.append(f"{dy:02d}/{mo:02d}" + (f"/{y}" if y else ""))
    for tm in want.times:
        if any(tm & h for f in have for h in f.times):
            continue
        ended = _end_times(tm, texts, plain)
        if ended:
            derived.append(ended)
        else:
            m = min(tm)
            missing.append(f"{m // 60:02d}:{m % 60:02d}")
    for r in want.relative:  # "3 days ago": resolve against today, compare with dates
        if today is None:
            if r.weekday is None and (
                "ago" in r.words or "from now" in r.words or r.words[0].isdigit()
            ):
                missing.append(r.words)  # "3 days ago" with no calendar to compare it to
            continue  # "yesterday": without today's date there is nothing to check it against
        if r.weekday is not None:  # "last Wednesday": the latest one, or the week before's
            first = (today.weekday() - r.weekday) % 7 or 7
            backs = [first, first + 7]
        else:
            backs = [r.back]
        key: Date = frozenset(
            (t.year, t.month, t.day)
            for b in backs
            for k in range(-r.slack, r.slack + 1)
            for t in (today - timedelta(days=b + k),)
        )
        hit = _date_matches(key, list(want.dates) or have_dates)
        if not hit:
            missing.append(r.words)
    missing += _weekday_mismatches(plain, have, today)
    missing += _bare_weekday_mismatches(plain, texts, have, today)
    missing += _month_mismatches(plain, texts, have_dates)
    source_days = {hd for d in have_dates for _, _, hd in d}
    claim_q = [
        x
        for x in want.quants
        # "the 14th": a day of some date in the sources (never stricter than a plain 14)
        if not x.part
        and not (x.kind == "count" and x.value in want.month_days and int(x.value) in source_days)
    ]
    for q in sorted(claim_q, key=lambda x: (x.kind, x.value)):
        if _direct(q, have, want.has_unit_word, ctx.approx):
            continue
        how, why = _derive(q, have, plain, claim_q, ctx)
        if how:
            derived.append(how)
        elif why:
            problems.append(f"{q.label or _fmt(q.value, q.kind)}: {why}")
        else:
            missing.append(
                q.label or (_fmt(q.value, q.kind) if q.kind != "count" else f"{q.value:g}")
            )
    return NumberCheck(
        list(dict.fromkeys(missing)), list(dict.fromkeys(derived)), list(dict.fromkeys(problems))
    )


def missing_numbers(
    claim: str, cited_texts: list[str], extra: str = "", today: date | None = None
) -> list[str]:
    """Numbers, dates and times in the claim found in none of the cited sources."""
    return check_numbers(claim, cited_texts, extra, today).missing


# --------------------------------------------------------------------------- best source sentence


@dataclass(frozen=True)
class Verdict:
    """Structural result. ``ok`` is False only when a number is not in any cited source.

    It never means a claim is true: ``best``/``evidence`` are what to read next to it.
    """

    ok: bool
    reason: str = ""
    best: str = ""  # the best-matching source sentence overall
    source: int = -1  # index (into the cited texts) of the source it came from
    evidence: tuple[tuple[int, str], ...] = ()  # (index into cited texts, best sentence) each
    derived: tuple[str, ...] = ()  # arithmetic behind accepted derived numbers


def _stem(w: str) -> str:
    w = w.lower()
    return stem(_EXTRA_IRREGULAR.get(w, w))


def _stems(text: str) -> set[str]:
    """Content stems: no stopwords, filler, numbers, dates or version codes."""
    _, rest = parse_dates(_normalise_number_words(strip_cites(text)))
    rest = _VERSION.sub(" ", rest).replace("-", " ").replace("’", "'")
    rest = _NEG_NT.sub(" ", rest)
    out: set[str] = set()
    for w in _WORD.findall(rest):
        lw = w.lower()
        s = _stem(lw)
        if lw in _STOPWORDS or lw in _NEGATIONS or len(lw) < 2 or lw in _WEEKDAYS:
            continue
        if lw in _MONTHS or s in _STOPWORDS or s in _LIGHT_STEMS:
            continue
        out.add(s)
    return out


def _score(claim_stems: set[str], claim_names: set[str], claim_nums: Figures, seg: Seg) -> float:
    st = _stems(seg.text)
    seg_names = {w.lower() for w, _ in _words_cased(seg.text)}
    seg_fig = figures(seg.text)
    sc = float(len(claim_stems & st))
    sc += 1.5 * len(claim_names & seg_names)
    sc += 2.0 * len(claim_nums.numbers & seg_fig.numbers)
    sc += 2.0 * sum(1 for d in claim_nums.dates if _date_matches(d, list(seg_fig.dates)))
    return sc


def best_sentences(
    claim: str, cited_texts: list[str], known: frozenset[str] = frozenset()
) -> list[tuple[int, str, float]]:
    """For each cited source, the sentence that shares most with the claim (ranking only)."""
    plain = _plain(claim)
    c_stems = _stems(plain)
    c_names = name_candidates(plain, known, mid=True)
    c_fig = figures(plain, is_claim=True)
    out: list[tuple[int, str, float]] = []
    for i, text in enumerate(cited_texts):
        segs = split_segments(text, i)
        if not segs:
            continue
        # a heading line is the source's title; prefer the body when the scores tie
        scored = [(_score(c_stems, c_names, c_fig, sg), -k, sg) for k, sg in enumerate(segs)]
        top = max(scored, key=lambda x: (x[0], x[1]))
        out.append((i, top[2].text, top[0]))
    return out


def verify(
    claim: str,
    cited_texts: list[str],
    known: frozenset[str] = frozenset(),
    context: str = "",
    today: date | None = None,
) -> Verdict:
    """Structural check of one sentence against the sources it cites (see the docstring).

    ``context`` is extra text numbers may come from without being cited (a review's
    period label and dates).
    """
    ranked = best_sentences(claim, cited_texts, known)
    evidence = tuple((i, t) for i, t, _ in ranked)
    best_i, best_t, _ = max(ranked, key=lambda x: x[2], default=(-1, "", 0.0))
    checked = check_numbers(claim, cited_texts, context, today)
    derived = tuple(checked.derived)
    if checked.missing or checked.problems:
        reasons: list[str] = []
        if checked.missing:
            label = "Number" if len(checked.missing) == 1 else "Numbers"
            reasons.append(f"{label} not found in the source: {', '.join(checked.missing)}")
        if checked.problems:
            reasons.append("Worked out from other values — check: " + "; ".join(checked.problems))
        return Verdict(False, ". ".join(reasons), best_t, best_i, evidence, derived)
    return Verdict(True, "", best_t, best_i, evidence, derived)


@dataclass(frozen=True)
class Sentence:
    text: str  # including any [n] markers and trailing space, so segments rejoin exactly
    cites: tuple[int, ...]
    status: str  # cited | uncited | invalid_citation | number_missing | note
    reason: str = ""  # why it was flagged
    evidence: tuple[tuple[int, str], ...] = ()  # (source number, best-matching source sentence)
    derived: tuple[str, ...] = ()  # arithmetic behind a derived number, "125% − 100% = 25%"
    shared: bool = False  # cited only by a citation that ends the paragraph (counted as uncited)
