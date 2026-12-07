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
from dataclasses import dataclass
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
_MON = "(?:" + "|".join(sorted(_MONTHS, key=len, reverse=True)) + r")\.?"
_ORDW = "|".join(sorted([*_ORD_COMPOUND, *_ORD], key=len, reverse=True))
_DAY = rf"(\d{{1,2}})(?:st|nd|rd|th)?|({_ORDW})"
_DATE_ISO = re.compile(r"(?<!\d)(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)")
_DATE_DMY = re.compile(r"(?<![\d.])(\d{1,2})([./])(\d{1,2})\2(\d{4}|\d{2})(?![\d])")
_DATE_DAY_MON = re.compile(
    rf"\b(?:{_DAY})(?:[ \t]+of)?[ \t]+({_MON})(?:,?[ \t]+(\d{{4}}))?(?!\d)", re.I
)
_DATE_MON_DAY = re.compile(rf"\b({_MON})[ \t]+(?:{_DAY})(?!\d)(?:,?[ \t]+(\d{{4}}))?(?!\d)", re.I)
_MONTH_WORD = re.compile(rf"\b({_MON})\b(?:\s+(\d{{4}}))?", re.I)
_PERCENT = re.compile(r"(\d+(?:\.\d+)?)\s*(?:%|percent|per cent)", re.I)
_NUM = re.compile(r"(?<![A-Za-z\d.,@])\d+(?:,\d{3})*(?:[.,]\d+)?")

# a date is a set of alternatives (year or None, month, day)
Date = frozenset[tuple[int | None, int, int]]


def _word_number(m: re.Match[str]) -> str:
    return str(m.group(0))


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

    return pattern.sub(repl, text)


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

    text = _DATE_ISO.sub(iso, text)
    text = _DATE_DMY.sub(dmy, text)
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
    _, rest = parse_dates(_normalise_number_words(strip_cites(text)))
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
_RELATIVE = re.compile(
    r"\b(\d+)\s+(day|week)s?\s+ago\b|\bin\s+(\d+)\s+(day|week)s?\b(?!\s+(?:of|from))", re.I
)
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
    r"dropp?\w*|fell|down by|left|remaining|remain|to go)\b",
    re.I,
)
_DIFF = re.compile(
    r"\b(?:differen\w*|gap|delta|margin|points? (?:of|more|less|higher|lower))\b", re.I
)
_SUM = re.compile(
    r"\b(?:total\w*|in all|altogether|together|combined|sum|overall|across|both|plus|"
    r"adding up|add up|all in)\b",
    re.I,
)
_PCT_OF = re.compile(r"(?:%|percent)\s+of\b", re.I)
_ALL = re.compile(r"\b(?:all|every|each|everything|none|entire|whole|of your|of the)\b", re.I)


@dataclass(frozen=True)
class Q:
    """One quantity: a value and what it counts (percent, minutes, days, count, year)."""

    value: float
    kind: str
    part: bool = False  # the "4" of "4h 30m": matches a claim, never feeds a derivation


@dataclass(frozen=True)
class Figures:
    numbers: frozenset[float]
    dates: tuple[Date, ...]
    times: tuple[frozenset[int], ...]  # alternatives, in minutes since midnight
    percents: frozenset[float] = frozenset()
    quants: tuple[Q, ...] = ()
    groups: tuple[tuple[Q, ...], ...] = ()  # the quantities of each source sentence
    relative: tuple[int, ...] = ()  # "3 days ago" etc., as days back (claims only)
    has_unit_word: bool = False  # the text names minutes/hours somewhere


def _times(text: str) -> tuple[list[frozenset[int]], str]:
    found: list[frozenset[int]] = []

    def repl(m: re.Match[str]) -> str:
        h = int(m.group(1) or m.group(4))
        mi = int(m.group(2) or 0)
        ap = (m.group(3) or m.group(5) or "").lower()
        if h > 24 or mi > 59:
            return m.group(0)
        if ap:
            h = h % 12 + (12 if ap == "p" else 0)
            found.append(frozenset({h * 60 + mi}))
        else:
            alts = {h * 60 + mi}
            if h < 12:
                alts.add((h + 12) * 60 + mi)  # "4:00" may be 16:00
            found.append(frozenset(alts))
        return " "

    return found, _TIME.sub(repl, text)


def _num(raw: str) -> float | None:
    s = raw.replace(",", "") if re.fullmatch(r"\d{1,3}(?:,\d{3})+", raw) else raw.replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def _scan(text: str, *, is_claim: bool) -> tuple[list[Q], list[int]]:
    """Quantities of ``text`` (dates and times already removed) and, for a claim, its
    "N days ago" / "in N days" phrases as days back."""
    t = _HALF_HOUR.sub("30 minutes", text)
    t = _HOUR_AND_HALF.sub("90 minutes", t)
    t = _AN_HOUR.sub("60 minutes", t)
    rel: list[int] = []
    out: list[Q] = []

    def take(rx: re.Pattern[str], make: Callable[[re.Match[str]], list[Q]]) -> None:
        nonlocal t

        def repl(m: re.Match[str]) -> str:
            out.extend(make(m))
            return " "

        t = rx.sub(repl, t)

    if is_claim:

        def back(m: re.Match[str]) -> str:
            n, unit = (m.group(1), m.group(2)) if m.group(1) else (m.group(3), m.group(4))
            days = int(n) * (7 if unit.lower() == "week" else 1)
            rel.append(days if m.group(1) else -days)
            return " "

        t = _RELATIVE.sub(back, t)

    def hm(m: re.Match[str]) -> list[Q]:
        hours = float(m.group(1) or m.group(3))
        mins = float(m.group(2) or m.group(4) or 0)
        qs = [Q(round(hours * 60 + mins, 4), "minutes")]
        if mins:
            qs += [Q(round(hours * 60, 4), "minutes", True), Q(mins, "minutes", True)]
        return qs

    take(_HM, hm)
    take(_MIN, lambda m: [Q(float(m.group(1)), "minutes")])
    take(
        _DAYS,
        lambda m: [Q(float(m.group(1)) * (7 if m.group(2).lower().startswith("w") else 1), "days")],
    )
    take(_PERCENT, lambda m: [Q(float(m.group(1)), "percent")])
    for raw in _NUM.findall(t):
        v = _num(raw)
        if v is None:
            continue
        year = float(v).is_integer() and _YEAR_LIKE.fullmatch(str(int(v))) and "," not in raw
        out.append(Q(v, "year" if year else "count"))
    return out, rel


def figures(
    text: str, *, is_claim: bool = False, with_groups: bool = True, derive: bool = True
) -> Figures:
    """Quantities (dates and times set apart) in ``text``, normalised by value and unit."""
    t = strip_cites(text)
    if is_claim:  # "one meeting" is a quantity, "one of the teams" is not
        t = _ONE_COUNT.sub("1 ", t)
        t = _ONE_ANY.sub("o_ne", t)
    t = _RATIO_11.sub(" ", t)
    t = _normalise_number_words(t)
    dates, t = parse_dates(t)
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


def _values(f: Figures, kind: str) -> list[float]:
    return [x.value for x in f.quants if x.kind == kind and not x.part]


def _derive(q: Q, have: list[Figures], claim: str, claim_q: list[Q]) -> str | None:
    """The arithmetic that gives ``q`` from the cited sources, or None. Needs a cue."""
    more, less = bool(_MORE.search(claim)), bool(_LESS.search(claim))
    diff, summing = bool(_DIFF.search(claim)), bool(_SUM.search(claim))
    cue = more or less or diff
    v, kind = q.value, q.kind
    tol = 0.5 if float(v).is_integer() else 0.051

    if kind == "percent":
        pcts = {x for f in have for x in _values(f, "percent")}
        for x in sorted(pcts):
            if (more or diff) and x > 100 and _close(v, x - 100):
                return f"{_fmt(x, 'percent')} − 100% = {_fmt(v, 'percent')}"
            if (less or diff) and x < 100 and _close(v, 100 - x):
                return f"100% − {_fmt(x, 'percent')} = {_fmt(v, 'percent')}"
        if cue:
            for f in have:
                for g in f.groups:
                    ps = sorted({x.value for x in g if x.kind == "percent" and not x.part})
                    for a in ps:
                        for b in ps:
                            if a > b and _close(v, a - b):
                                return (
                                    f"{_fmt(a, 'percent')} − {_fmt(b, 'percent')} = "
                                    f"{_fmt(v, 'percent')}"
                                )
        for f in have:
            for g in f.groups:
                cs = sorted({x.value for x in g if x.kind == "count" and x.value > 0})
                for a in cs:
                    for b in cs:
                        if a == b:
                            continue
                        if more and a > b and abs((a / b - 1) * 100 - v) <= tol:
                            return f"{a:g} ÷ {b:g} − 1 ≈ {_fmt(v, 'percent')}"
                        if less and a < b and abs((1 - a / b) * 100 - v) <= tol:
                            return f"1 − {a:g} ÷ {b:g} ≈ {_fmt(v, 'percent')}"
                        if _PCT_OF.search(claim) and abs(a / b * 100 - v) <= tol:
                            return f"{a:g} ÷ {b:g} ≈ {_fmt(v, 'percent')}"
        if v in (0.0, 100.0) and _ALL.search(claim):
            return f"all or none of them = {_fmt(v, 'percent')}"
        return None

    if kind not in ("minutes", "days", "count"):
        return None
    per_source = [_values(f, kind) for f in have]
    if cue:  # a difference of two quantities of the same unit in one source sentence
        for f in have:
            for g in f.groups:
                vs = sorted({x.value for x in g if x.kind == kind and not x.part})
                for a in vs:
                    for b in vs:
                        if a > b and _close(v, a - b):
                            return f"{_fmt(a, kind)} − {_fmt(b, kind)} = {_fmt(v, kind)}"
                        if (
                            kind == "count"
                            and 0 < b < a <= 1.0001
                            and _close(v, (a - b) * 100, 0.51)
                        ):
                            return f"({a:g} − {b:g}) × 100 = {v:g} points"  # 0.73 − 0.62
    # a sum of two quantities of two different cited sources; or of one source when the claim
    # itself lists both addends
    listed = {x.value for x in claim_q if x is not q and x.kind in (kind, "count")}
    for i, xs in enumerate(per_source):
        for j, ys in enumerate(per_source):
            if j < i:
                continue
            for a in xs:
                for b in ys:
                    if j == i and not (a != b and a in listed and b in listed):
                        continue
                    if _close(v, a + b) and (j == i or summing or (a in listed and b in listed)):
                        return f"{_fmt(a, kind)} + {_fmt(b, kind)} = {_fmt(v, kind)}"
    return None


def _direct(q: Q, have: list[Figures], claim_has_unit: bool) -> bool:
    """Does a cited source state this quantity, in the same unit?"""
    qs = [x for f in have for x in f.quants]
    if any(x.kind == q.kind and _close(q.value, x.value) for x in qs):
        return True
    if q.kind == "percent":  # 73% from 0.73 is a change of unit, not arithmetic
        return any(_close(q.value, x.value * 100) for x in qs if x.kind == "count")
    if q.kind == "count":
        if any(_close(q.value, x.value / 100) for x in qs if x.kind == "percent"):
            return True  # "a factor of 1.25" from 125%
        if any(_close(q.value, x.value) for x in qs if x.kind == "year"):
            return True  # an id such as INFRA-2291 that looks like a year in the source
        # "45 for Index sharding and 60 for ...": a bare number in a sentence about minutes
        return claim_has_unit and any(_close(q.value, x.value) for x in qs if x.kind == "minutes")
    if q.kind == "year":
        if any(_close(q.value, x.value) for x in qs if x.kind == "count"):
            return True
        return any(hy == q.value for f in have for d in f.dates for hy, _, _ in d)
    return False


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


def check_numbers(
    claim: str, cited_texts: list[str], extra: str = "", today: date | None = None
) -> NumberCheck:
    """Numbers, dates and times of the claim found in none of the cited sources, and the
    arithmetic behind each derived number that was accepted."""
    plain = strip_cites(claim)
    want = figures(plain, is_claim=True)
    have = [figures(t) for t in [*cited_texts, extra] if t]
    missing: list[str] = []
    derived: list[str] = []
    have_dates = [d for f in have for d in f.dates]
    for d in want.dates:
        if not _date_matches(d, have_dates):
            y, mo, dy = sorted(d, key=lambda x: (x[0] is None, x))[0]
            missing.append(f"{dy:02d}/{mo:02d}" + (f"/{y}" if y else ""))
    for tm in want.times:
        if not any(tm & h for f in have for h in f.times):
            m = min(tm)
            missing.append(f"{m // 60:02d}:{m % 60:02d}")
    for back in want.relative:  # "3 days ago": resolve against today, compare with the dates
        label = f"{abs(back)} days {'ago' if back > 0 else 'from now'}"
        if today is None:
            missing.append(label)
            continue
        target = today - timedelta(days=back)
        key: Date = frozenset({(target.year, target.month, target.day)})
        hit = _date_matches(key, list(want.dates) or have_dates)
        if not hit:
            missing.append(label)
    missing += _weekday_mismatches(plain, have, today)
    claim_q = [x for x in want.quants if not x.part]
    for q in sorted(claim_q, key=lambda x: (x.kind, x.value)):
        if _direct(q, have, want.has_unit_word):
            continue
        how = _derive(q, have, plain, claim_q)
        if how:
            derived.append(how)
        else:
            missing.append(_fmt(q.value, q.kind) if q.kind != "count" else f"{q.value:g}")
    return NumberCheck(list(dict.fromkeys(missing)), list(dict.fromkeys(derived)))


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
    if checked.missing:
        label = "Number" if len(checked.missing) == 1 else "Numbers"
        return Verdict(
            False,
            f"{label} not found in the source: {', '.join(checked.missing)}",
            best_t,
            best_i,
            evidence,
            derived,
        )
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
