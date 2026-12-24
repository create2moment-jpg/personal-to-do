"""Reading what the local model proposes before a conversation (B-180, step 4).

A proposal counts only with the lines it comes from. One that judges or compares a person, guesses
at feelings or reasons, or advises on a staff decision is dropped by a word check in English and
German. That check is a net with holes, not a guarantee: the instruction to the model says the
same, and the owner reads every proposal before it goes anywhere."""

from __future__ import annotations

import json
import re
from collections.abc import Sequence
from datetime import date
from itertools import islice
from typing import Any

from ppos.domain.assistant import strip_think
from ppos.domain.brainstorm import number_doubt, one_line, source_numbers, storable
from ppos.domain.grounding import check_numbers, name_candidates, strip_cites

MOST_QUESTIONS = 5
MOST_FORGOTTEN = 5
MOST_ASKED_BACK = 3
LONGEST = 300
UNTOUCHED_DAYS = 14  # from then on a line that is still open is easily forgotten

_JUDGING = re.compile(
    "|".join(
        [
            # how somebody performs, or is
            r"\bunder-?perform\w*",
            r"\bperform(?:s|ed|ing)? (?:very |so )?(?:well|badly|poorly)\b",
            r"\b(?:poor|weak|bad|low|good|great|excellent|strong) performance\b",
            r"(?:\b(?:his|her|their)|\w['’]s) performance\b",
            r"\b(?:lazy|unreliable|careless|sloppy|incompetent|unprofessional|unmotivated)\b",
            r"\b(?:demotivated|disengaged|incapable|attitude)\b",
            r"\b(?:better|worse|faster|slower|weaker|stronger) than\b",
            # feelings and reasons
            r"\b(?:frustrated|upset|unhappy|stressed|overwhelmed|struggling)\b",
            r"\bburn(?:ed|t)[- ]?out\b",
            r"\b(?:seems?|appears?) (?:to )?(?:be |feel)",
            r"\b(?:probably|presumably) (?:because|feels?|is|was)\b",
            # staff decisions
            r"\b(?:fire|dismiss|sack|demote|promote|replace) (?:him|her|them)\b",
            r"\blet (?:him|her|them) go\b",
            r"\b(?:his|her|their) (?:promotion|salary|bonus|contract)\b",
            r"\b(?:pay rise|salary increase|formal warning|warning letter|improvement plan)\b",
            r"\b(?:dismissal|demotion|layoff)\b",
            # German
            r"\b(?:faul|unzuverlässig|nachlässig|schlampig|inkompetent|unfähig|unmotiviert)\w{0,3}\b",
            r"\b(?:demotiviert|unprofessionell)\w{0,3}\b",
            r"\b(?:schlechte|schwache|gute|starke|mangelhafte)[nrs]? (?:arbeits)?leistung",
            r"\b(?:seine|seiner|ihre|ihrer|deine|deiner) (?:arbeits)?leistung",
            r"\b(?:frustriert|überfordert|gestresst|unzufrieden|ausgebrannt)\b",
            r"\b(?:wirkt|scheint|vermutlich|offenbar) .{0,40}\b(?:zu sein|weil)\b",
            r"\b(?:besser|schlechter|schneller|langsamer|stärker|schwächer) als\b",
            r"\b(?:abmahn\w*|beförder\w*|gehaltserhöhung|gehalt|entlassen|entlassung)\b",
            r"\bkündig(?:en|ung)\b",
        ]
    ),
    re.IGNORECASE,
)
_GERMAN = re.compile(
    r"\b(?:der|die|das|und|ist|nicht|mit|für|wir|du|ich|wie|was|noch|ein|eine|den|dem|zu)\b",
    re.IGNORECASE,
)


def judges(text: str, own: str = "") -> bool:
    """``own``: the owner's words the proposal rewrites: what stands there is theirs to say."""
    theirs = {m[0].casefold() for m in _JUDGING.finditer(own)}
    return any(m[0].casefold() not in theirs for m in _JUDGING.finditer(text))


def doubts(text: str, sources: Sequence[str], known: Sequence[str], today: date) -> str:
    """Numbers, dates and names of a proposal that are in none of its lines, said as the app says
    such doubts, or "". ``known``: names of people and projects on record. German writes every
    noun with a capital, so there only those names are looked for."""
    said = [number_doubt(text, list(sources), today=today)]
    have = {w.casefold() for s in sources for w in re.findall(r"\w+", s)}
    names = set() if len(_GERMAN.findall(text)) >= 2 else name_candidates(text)
    for name in known:
        words = name.split()
        for word in {name, words[0]} if words else ():
            if len(word) > 2 and re.search(rf"\b{re.escape(word)}\b", text):
                names |= {w.casefold() for w in word.split()}
    if gone := sorted(n for n in names if n not in have):
        word = "Name" if len(gone) == 1 else "Names"
        shown = [m[0] for n in gone if (m := re.search(rf"\b{re.escape(n)}\b", text, re.I))]
        said.append(f"{word} not found in the source: {', '.join(shown or gone)}")
    return ". ".join(x for x in said if x)


def lost(text: str, original: str, today: date) -> str:
    """Numbers and dates of the owner's text that a shorter wording no longer says, or ""."""
    gone = check_numbers(original, [text], today=today).missing
    return f"No longer says: {', '.join(gone)}" if gone else ""


def _clean(value: object, longest: int) -> str:
    text = one_line(value, longest)
    return one_line(strip_cites(text), longest).lstrip("-*•> ").strip()


def read_answer(raw: str, *keys: str) -> dict[str, Any] | None:
    """The first JSON object in the answer that has one of ``keys`` as a list. None: unreadable."""
    text = strip_think(raw)
    decoder = json.JSONDecoder()
    for m in islice(re.finditer(r"\{", text), 200):
        try:
            data, _ = decoder.raw_decode(text, m.start())
        except (ValueError, RecursionError):
            continue
        if isinstance(data, dict) and any(isinstance(data.get(k), list) for k in keys):
            return data if storable(data) else None
    return None


def proposals(
    answer: dict[str, Any], key: str, longest: int = LONGEST
) -> list[tuple[str, list[int]]]:
    """(words, numbers of the lines it names) for each entry under ``key``."""
    entries = answer.get(key)
    out = []
    for e in entries[:20] if isinstance(entries, list) else []:
        if isinstance(e, dict) and (text := _clean(e.get("text"), longest)):
            out.append((text, source_numbers(e.get("from"))))
    return out
