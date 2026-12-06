"""Claim-level checks: does the cited source say what the sentence says?

Deliberately lexical, deterministic and explainable — no model involved. A lexical
check can *catch* many unsupported claims (a negation that the source doesn't have, a
number, date or name that isn't there, a role or verdict word nobody wrote) but it can
never *prove* a claim true. So a sentence that passes is only "cites a source and
nothing obviously contradicts it"; the app shows the best-matching source sentence so a
person can verify, and never says a claim is verified.

How a claim is checked (every step has a human-readable reason):

1. It is split into clauses at "and / but / while / so / though / because" and ";".
2. Each clause is compared with the best-matching *sentence* of what it cites (not the
   whole source), plus a second sentence so that a claim spanning two lines can pass.
3. A clause fails when: its negation differs from that sentence; a number (compared by
   value: 03 = 3, "fifty" = 50, "11%" = "11 percent") or a date (parsed from ISO,
   "3 December", "Dec 3rd", "03.12.2026") is not there; a name, role or verdict word
   (Staff, manager, promoted, rejected, accurate, most ...) is not there; an action
   item is owned by someone else; or too many of its content words are missing.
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
# words that carry a verdict, role or direction: these are never excused as "a missing
# word", they must be in the source (or follow from its numbers)
_STRICT = frozenset(
    [
        "staff",
        "principal",
        "senior",
        "junior",
        "manager",
        "director",
        "vp",
        "cto",
        "ceo",
        "cfo",
        "coo",
        "chief",
        "head",
        "skip",
        "intern",
        "promoted",
        "promotion",
        "promise",
        "promised",
        "approved",
        "approve",
        "fired",
        "hired",
        "resigned",
        "demoted",
        "praised",
        "praise",
        "rejected",
        "declined",
        "cancelled",
        "canceled",
        "accurate",
        "accurately",
        "perfect",
        "perfectly",
        "most",
        "mostly",
        "majority",
        "every",
        "all",
        "always",
        "never",
        "entirely",
        "fully",
        "completely",
        "exactly",
        "ahead",
        "behind",
        "exceeded",
        "outperformed",
        "beats",
        "beat",
        "better",
        "worse",
        "faster",
        "slower",
        "replaced",
        "dropped",
        "removed",
        "stop",
        "stopped",
        "halt",
        "pause",
        "paused",
        "abandoned",
        "abandon",
        "scrap",
        "scrapped",
        "delayed",
        "postponed",
        "complete",
        "completed",
        "finished",
        "failed",
        "succeeded",
        "achieved",
        "won",
        "lost",
        "increased",
        "decreased",
        "reduced",
        "improved",
        "excellent",
        "outstanding",
        "great",
        "amazing",
        "flawless",
        "raise",
        "bonus",
        "salary",
        "fired",
        "leadership",
    ]
)
_STRICT_STEMS = frozenset(stem(_EXTRA_IRREGULAR.get(w, w)) for w in _STRICT)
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
_DATE_DAY_MON = re.compile(rf"\b(?:{_DAY})(?:\s+of)?\s+({_MON})(?:,?\s+(\d{{4}}))?(?!\d)", re.I)
_DATE_MON_DAY = re.compile(rf"\b({_MON})\s+(?:{_DAY})(?!\d)(?:,?\s+(\d{{4}}))?(?!\d)", re.I)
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


# --------------------------------------------------------------------------- verification


@dataclass(frozen=True)
class Verdict:
    ok: bool
    reason: str = ""  # why it failed; empty when it passed
    best: str = ""  # the best-matching source sentence (for the person to compare)
    source: int = -1  # index (into the cited texts) of the source it came from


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
        # a verdict word ("done" → complete) is never filler, even if its spelling is a stopword:
        # a source that says "(done)" must be able to back a claim that says it is done
        if s not in _STRICT_STEMS and lw in _STOPWORDS:
            continue
        if lw in _NEGATIONS or len(lw) < 2 or lw in _WEEKDAYS or lw in _MONTHS:
            continue
        if s in _STOPWORDS or s in _LIGHT_STEMS:
            continue
        out.add(s)
    return out


def _orig(text: str, st: str) -> str:
    """The word as the claim wrote it (not its stem), for messages."""
    for w in _WORD.findall(text):
        if _stem(w) == st:
            return str(w)
    return st


def _negated(text: str) -> bool:
    low = text.lower().replace("’", "'")
    return bool(_NEG_NT.search(low)) or bool(_NEGATIONS & set(re.findall(r"[a-z]+", low)))


def _months_of(text: str, dates: list[Date]) -> set[int]:
    _, rest = parse_dates(text)
    out = {
        _MONTHS[m.group(1).lower().rstrip(".")]
        for m in _MONTH_WORD.finditer(rest)
        if m.group(1).lower() != "may" or m.group(1)[:1].isupper()
    }
    for d in dates:
        out |= {x[1] for x in d}
    return out


def _implied(seg_text: str) -> set[str]:
    """Words that follow from a percentage in the sentence (125% of the estimate → over)."""
    out: set[str] = set()
    for m in _PERCENT.finditer(seg_text):
        p = float(m.group(1))
        if p > 105:
            out |= {"took", "longer", "over", "overran", "ran", "exceeded", "above", "more",
                    "higher"}  # fmt: skip
        if p < 95:
            out |= {"under", "shorter", "less", "faster", "below", "quicker", "lower", "fewer"}
        if 90 <= p <= 110:
            out |= {"accurate", "accurately", "close", "target", "precise", "near"}
        if p > 50:
            out |= {"most", "mostly", "majority"}
        if 45 <= p <= 55:
            out |= {"half"}
        if p >= 100:
            out |= {"complete", "completed", "finished", "achieved"}
    return {_stem(w) for w in out}


_ADVICE = re.compile(
    r"^(?:(?:i|we)\s+(?:should|will|want to|need to|could|might|plan to|aim to|'ll|can)\b|"
    r"next time\b|consider\b|try to\b|let[’']s\b)",
    re.I,
)


def _score(
    clause_stems: set[str],
    clause_names: set[str],
    clause_nums: set[str],
    clause_dates: list[Date],
    seg: Seg,
) -> float:
    st = _stems(seg.text)
    seg_names = {w.lower() for w, _ in _words_cased(seg.text)}
    seg_dates, _ = parse_dates(seg.text)
    sc = float(len(clause_stems & st))
    sc += 1.5 * len(clause_names & seg_names)
    sc += 2.0 * len(clause_nums & number_values(seg.text))
    sc += 2.0 * sum(1 for d in clause_dates if _date_matches(d, seg_dates))
    return sc


def _check_clause(
    clause: str, segs: list[Seg], texts: list[str], known: frozenset[str], *, follows: bool
) -> Verdict:
    plain = _plain(clause)
    if not segs:
        return Verdict(False, "there is no cited source to compare with")
    c_dates, c_rest = parse_dates(_normalise_number_words(plain))
    c_stems = _stems(plain)
    c_nums = number_values(plain)
    c_names = name_candidates(plain, known, mid=follows)
    ranked = sorted(
        range(len(segs)),
        key=lambda i: -_score(c_stems, c_names, c_nums, c_dates, segs[i]),
    )
    best = segs[ranked[0]]
    shown = best.text

    def fail(why: str) -> Verdict:
        return Verdict(False, why, shown, best.source)

    ok = Verdict(True, "", shown, best.source)

    ctx = f"{best.title} {best.text}"
    ctx_stems = _stems(ctx)
    pool = set(ctx_stems)
    seen_src = {best.source}
    for i in ranked[
        1:
    ]:  # a claim that draws on several cited sources may use each one's best sentence
        if (
            segs[i].source not in seen_src
            and _score(c_stems, c_names, c_nums, c_dates, segs[i]) > 0
        ):
            seen_src.add(segs[i].source)
            pool |= _stems(segs[i].text)
    if len(ranked) > 1:
        pool |= _stems(segs[ranked[1]].text)
    implied = _implied(ctx)

    advice = bool(_ADVICE.match(plain)) and not c_names and not c_nums and not c_dates
    if advice:
        return ok

    # negation
    if _negated(plain) != _negated(best.text):
        return fail(
            "it says "
            + ("not/never" if _negated(plain) else "the opposite of a negative")
            + " where the source does not"
            if _negated(plain)
            else "the source says no/not/never where this does not"
        )

    # dates
    s_dates, _ = parse_dates(ctx)
    for d in c_dates:
        if not _date_matches(d, s_dates):
            return fail("a date in it is not the date in the source")
    s_months = _months_of(ctx, s_dates)
    c_months = _months_of(c_rest, [])
    if c_months - s_months:
        return fail("a month it names is not in the source")
    weekdays = {w for w in _WEEKDAYS if re.search(rf"\b{w}\b", plain, re.I)}
    if weekdays:
        have = {w for w in _WEEKDAYS if re.search(rf"\b{w}\b", ctx, re.I)}
        for dset in s_dates:
            for y, mth, d_ in dset:
                if y:
                    have.add(_WEEKDAYS[date(y, mth, d_).weekday()])
        if weekdays - have:
            return fail("the weekday it names is not the source's")

    # numbers (by value)
    s_nums = number_values(ctx) | {str(y) for dset in s_dates for x in dset for y in [x[0]] if y}
    missing_nums = c_nums - s_nums
    if missing_nums:
        return fail(f"the number {sorted(missing_nums)[0]} is not in the source sentence")

    # names, roles and who-owns-what
    s_all = {w.lower() for t in texts for w, _ in _words_cased(t)}
    for n in sorted(c_names):
        if n not in s_all:
            return fail(f"“{n.title() if not n.isupper() else n}” is not in the cited source")
    if best.owner and (best.owner == "me" or best.owner in known):
        subj_you = bool(re.search(r"\b(?:you|your|i|my)\b", plain, re.I))
        others = {n for n in c_names if n != best.owner}
        if best.owner == "me" and others and not subj_you:
            return fail("the source gives that action to you, not to someone else")
        if best.owner != "me" and subj_you and best.owner not in {n for n in c_names}:
            return fail(f"the source gives that action to {best.owner.title()}, not to you")

    # verdict / role / direction words must be present (or follow from a percentage)
    want = c_stems - {_stem(n) for n in c_names}
    all_stems = {_stem(w) for w in _WORD.findall(_NEG_NT.sub(" ", plain.lower()))}
    # "most", "never" and the like are stopwords for matching but still verdicts to verify
    strict = {s for s in want | all_stems if s in _STRICT_STEMS} - {_stem(n) for n in c_names}
    lacking = [s for s in strict if s not in pool and s not in implied]
    if lacking:
        return fail(f"“{_orig(plain, lacking[0])}” is not in the source sentence")

    rest = [s for s in want if s not in implied and s not in _STRICT_STEMS]
    present = [s for s in rest if s in pool]
    absent = [s for s in rest if s not in pool]
    total = len(rest) + len(strict)
    if total and not present and not strict and not c_nums and not c_dates:
        return fail("nothing in the source sentence matches what it says")
    if len(absent) > total // 4:
        return fail(f"“{_orig(plain, absent[0])}” is not in the source sentence")
    return ok


def verify(claim: str, cited_texts: list[str], known: frozenset[str] = frozenset()) -> Verdict:
    """Check one sentence against the sources it cites. See the module docstring."""
    segs: list[Seg] = []
    for i, t in enumerate(cited_texts):
        segs += split_segments(t, i)
    names = known | source_names(cited_texts)
    clauses = split_clauses(claim)
    if not clauses:
        return Verdict(True)
    first_best: Verdict | None = None
    for idx, c in enumerate(clauses):
        if is_gap(c):
            continue
        v = _check_clause(c, segs, cited_texts, names, follows=idx > 0)
        if not v.ok:
            return v
        first_best = first_best or v
    return first_best or Verdict(True)


def supported(claim: str, cited_texts: list[str], known: frozenset[str] = frozenset()) -> bool:
    return verify(claim, cited_texts, known).ok


@dataclass(frozen=True)
class Sentence:
    text: str  # including any [n] markers and trailing space, so segments rejoin exactly
    cites: tuple[int, ...]
    status: str  # cited | uncited | unsupported | note
    reason: str = ""  # why it was flagged (unsupported)
    evidence: tuple[tuple[int, str], ...] = ()  # (source number, best-matching source sentence)
