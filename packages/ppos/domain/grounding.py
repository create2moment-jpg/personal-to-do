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

import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date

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
_NUM = re.compile(r"(?<![A-Za-z\d.,])\d+(?:,\d{3})*(?:[.,]\d+)?")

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

_TIME = re.compile(
    r"(?<![\d:.])(\d{1,2}):(\d{2})(?!\d)(?:\s*([ap])\.?m\b\.?)?|(?<![\d:.])(\d{1,2})\s*([ap])\.?m\b\.?",
    re.I,
)
_RATIO_11 = re.compile(r"\b1:1\b")
_HM = re.compile(r"(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*(?:and\s*)?(\d+)\s*m", re.I)
_YEAR_LIKE = re.compile(r"(?:19|20)\d\d")
_ONE_WORD = re.compile(r"\bone\b", re.I)


@dataclass(frozen=True)
class Figures:
    numbers: frozenset[float]
    dates: tuple[Date, ...]
    times: tuple[frozenset[int], ...]  # alternatives, in minutes since midnight
    percents: frozenset[float] = frozenset()  # the numbers written as a percentage
    groups: tuple[frozenset[float], ...] = ()  # numbers of each sentence (for derived values)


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


def figures(
    text: str, *, is_claim: bool = False, with_groups: bool = True, derive: bool = True
) -> Figures:
    """Numbers (dates and times set apart) in ``text``, normalised by value."""
    t = strip_cites(text)
    t = _RATIO_11.sub(" ", t)
    if is_claim:
        t = _ONE_WORD.sub(" ", t)  # "one of the teams" is not a quantity
    t = _normalise_number_words(t)
    dates, t = parse_dates(t)
    times, t = _times(t)
    t = _VERSION.sub(" ", t)
    pct = {float(m.group(1)) for m in _PERCENT.finditer(t)}
    nums: set[float] = set()
    for raw in _NUM.findall(t):
        s = (
            raw.replace(",", "")
            if re.fullmatch(r"\d{1,3}(?:,\d{3})+", raw)
            else raw.replace(",", ".")
        )
        try:
            nums.add(float(s))
        except ValueError:
            continue
    if derive and not is_claim:
        for m in _HM.finditer(t):
            total = float(m.group(1)) * 60 + float(m.group(2))
            nums |= {total, round(total / 60, 2)}
    groups: tuple[frozenset[float], ...] = ()
    if not is_claim and with_groups:
        sets = (
            figures(sg.text, with_groups=False, derive=False).numbers for sg in split_segments(text)
        )
        groups = tuple(g for g in sets if len(g) > 1)
    return Figures(frozenset(nums), tuple(dates), tuple(times), frozenset(pct), groups)


def _close(a: float, b: float) -> bool:
    return abs(a - b) < 0.005


def number_found(
    n: float,
    pool: frozenset[float],
    groups: tuple[frozenset[float], ...] = (),
    percent: bool = False,
    source_percents: frozenset[float] = frozenset(),
) -> bool:
    """Is ``n`` a number of the sources, or simply derived from them?

    Derived: 100 - X and X - 100 for a source percentage X, hours vs minutes, and
    the sum, difference or ratio of two numbers of the *same source sentence* (28h 40m
    against 23h gives 5h 40m and 125%). A percentage is compared as people round it.
    """
    if any(_close(n, s) for s in pool):
        return True
    for s in source_percents:  # 125% in the source: "25% longer", "a factor of 1.25"
        if _close(n, 100 - s) or _close(n, s - 100) or _close(n, s / 100):
            return True
    for s in pool:
        if _close(n, s * 60) or _close(n, s / 60):
            return True
    tol = 0.5 if float(n).is_integer() else 0.051
    for g in groups:
        for a in g:
            for b in g - {a}:
                if _close(n, a + b) or _close(n, abs(a - b)):
                    return True
                if not b:
                    continue
                if _close(n, a / b) or (
                    percent
                    and any(
                        abs(v - n) <= tol
                        for v in (a / b * 100, (a / b - 1) * 100, (1 - a / b) * 100)
                    )
                ):
                    return True
    return False


def missing_numbers(claim: str, cited_texts: list[str], extra: str = "") -> list[str]:
    """Numbers, dates and times in the claim found in none of the cited sources."""
    want = figures(claim, is_claim=True)
    if not (want.numbers or want.dates or want.times):
        return []
    have = [figures(t) for t in [*cited_texts, extra] if t]
    pool = frozenset(n for f in have for n in f.numbers)
    groups = tuple(g for f in have for g in f.groups)
    pcts = frozenset(p for f in have for p in f.percents)
    dates = [d for f in have for d in f.dates]
    times = [x for f in have for x in f.times]
    out: list[str] = []
    for d in want.dates:
        if not _date_matches(d, dates):
            y, mo, dy = sorted(d, key=lambda x: (x[0] is None, x))[0]
            out.append(f"{dy:02d}/{mo:02d}" + (f"/{y}" if y else ""))
    for tm in want.times:
        if not any(tm & h for h in times):
            m = min(tm)
            out.append(f"{m // 60:02d}:{m % 60:02d}")
    for n in sorted(want.numbers):
        if float(n).is_integer() and _YEAR_LIKE.fullmatch(str(int(n))):
            continue  # a bare year is not worth flagging
        if not number_found(n, pool, groups, n in want.percents, pcts):
            out.append(f"{n:g}")
    return out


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
) -> Verdict:
    """Structural check of one sentence against the sources it cites (see the docstring).

    ``context`` is extra text numbers may come from without being cited (a review's
    period label and dates).
    """
    ranked = best_sentences(claim, cited_texts, known)
    evidence = tuple((i, t) for i, t, _ in ranked)
    best_i, best_t, _ = max(ranked, key=lambda x: x[2], default=(-1, "", 0.0))
    gone = missing_numbers(claim, cited_texts, context)
    if gone:
        label = "Number" if len(gone) == 1 else "Numbers"
        return Verdict(
            False, f"{label} not found in the source: {', '.join(gone)}", best_t, best_i, evidence
        )
    return Verdict(True, "", best_t, best_i, evidence)


@dataclass(frozen=True)
class Sentence:
    text: str  # including any [n] markers and trailing space, so segments rejoin exactly
    cites: tuple[int, ...]
    status: str  # cited | uncited | invalid_citation | number_missing | note
    reason: str = ""  # why it was flagged
    evidence: tuple[tuple[int, str], ...] = ()  # (source number, best-matching source sentence)
