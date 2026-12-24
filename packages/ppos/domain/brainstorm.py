"""Reading what the local model proposes for a board (B-060): only numbers it was given count, and
what cannot be traced back to a sticky is left out."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date
from itertools import islice
from typing import Any

from ppos.domain.assistant import strip_think
from ppos.domain.grounding import check_numbers, strip_cites

MAX_THEMES = 12
MAX_POINTS = 20
MAX_STARTS = 200  # places in an answer where the list may begin


@dataclass(frozen=True)
class Theme:
    name: str
    numbers: list[int]


@dataclass(frozen=True)
class Idea:
    text: str
    numbers: list[int]  # the notes it builds on, may be empty


@dataclass(frozen=True)
class SummaryPoint:
    text: str
    numbers: list[int]
    flag: str | None = None  # "Number not found in the source: 40"


@dataclass
class Themes:
    themes: list[Theme] = field(default_factory=list)
    unknown: int = 0  # numbers the model made up


@dataclass
class Summary:
    points: list[SummaryPoint] = field(default_factory=list)
    dropped: list[tuple[str, str]] = field(default_factory=list)  # (text, why)


def answer_list(raw: str, key: str) -> list[Any] | None:
    """The list under ``key`` in the model's answer; a bare list counts too. None: unreadable."""
    text = strip_think(raw)
    decoder = json.JSONDecoder()
    for m in islice(re.finditer(r"[{\[]", text), MAX_STARTS):
        try:
            data, _ = decoder.raw_decode(text, m.start())
        except json.JSONDecodeError:
            continue
        except (ValueError, RecursionError):  # a number or a nesting beyond all reason
            return None
        found = None
        if isinstance(data, dict) and isinstance(data.get(key), list):
            found = list(data[key])
        elif isinstance(data, list) and all(isinstance(i, dict) for i in data):
            found = data
        if found is not None:
            return found if storable(found) else None
    return None


def storable(data: object) -> bool:
    """No half characters and no zero bytes: they could be neither stored nor sent."""
    try:
        text = json.dumps(data, ensure_ascii=False)
        text.encode()
    except (UnicodeEncodeError, RecursionError):
        return False
    return "\\u0000" not in text


def one_line(value: Any, limit: int) -> str:
    text = " ".join(value.split()) if isinstance(value, str) else ""
    return text if len(text) <= limit else f"{text[: limit - 1].rstrip()}…"


def source_numbers(value: Any) -> list[int]:
    out: list[int] = []
    for v in value if isinstance(value, list) else [value]:
        if isinstance(v, bool) or not isinstance(v, (int, str)):
            continue
        m = re.fullmatch(r"\s*\[?#?(\d{1,6})\]?\s*", str(v))
        if m and int(m.group(1)) not in out:
            out.append(int(m.group(1)))
    return out


def _same(text: str) -> str:
    return " ".join(re.findall(r"\w+", text.casefold()))


def parse_themes(raw: str, allowed: set[int]) -> Themes | None:
    """Each number in the first theme that names it; themes with the same name become one."""
    entries = answer_list(raw, "themes")
    if entries is None:
        return None
    out = Themes()
    taken: set[int] = set()
    by_name: dict[str, Theme] = {}
    for e in entries:
        if not isinstance(e, dict):
            continue
        name, numbers = one_line(e.get("name"), 80), source_numbers(e.get("notes"))
        out.unknown += sum(n not in allowed for n in numbers)
        mine = [n for n in numbers if n in allowed and n not in taken]
        if not _same(name) or not mine:
            continue
        theme = by_name.get(_same(name))
        if theme is None:
            if len(out.themes) >= MAX_THEMES:
                continue
            theme = by_name[_same(name)] = Theme(name, [])
            out.themes.append(theme)
        theme.numbers.extend(mine)
        taken.update(mine)
    return out


def parse_ideas(raw: str, texts: Mapping[int, str], count: int) -> list[Idea] | None:
    """New ideas only: what is already on the board, or was suggested twice, is left out."""
    entries = answer_list(raw, "ideas")
    if entries is None:
        return None
    seen = {_same(t) for t in texts.values()}
    out: list[Idea] = []
    for e in entries:
        text = one_line(e.get("text") if isinstance(e, dict) else e, 300)
        same = _same(text)
        if not same or same in seen or len(out) >= count:
            continue
        seen.add(same)
        based = source_numbers(e.get("from")) if isinstance(e, dict) else []
        out.append(Idea(text, [n for n in based if n in texts]))
    return out


def number_doubt(
    text: str, sources: list[str], context: str = "", today: date | None = None
) -> str:
    """What to say beside a proposal whose numbers or dates are not in its sources, or ""."""
    checked = check_numbers(text, sources, context, today)
    flags = []
    if gone := checked.missing:
        word = "Number" if len(gone) == 1 else "Numbers"
        flags.append(f"{word} not found in the source: {', '.join(gone)}")
    if checked.problems:
        flags.append(f"Check the figures: {'; '.join(checked.problems)}")
    return ". ".join(flags)


def parse_summary(
    raw: str, texts: Mapping[int, str], context: str = "", today: date | None = None
) -> Summary | None:
    """The same rules as for a drafted review: a point that names no note, or one that does not
    exist, is dropped with the reason; a figure found in none of its notes is flagged."""
    entries = answer_list(raw, "points")
    if entries is None:
        return None
    out = Summary()
    for e in entries[:MAX_POINTS]:
        if not isinstance(e, dict):
            continue
        text = one_line(e.get("text"), 600)
        text = one_line(strip_cites(text), 600)
        if not text:
            continue
        numbers = source_numbers(e.get("from"))
        unknown = [n for n in numbers if n not in texts]
        if not numbers:
            out.dropped.append((text, "names no sticky it is based on"))
        elif unknown:
            out.dropped.append((text, f"names a sticky that does not exist ({unknown[0]})"))
        else:
            flag = number_doubt(text, [texts[n] for n in numbers], context, today)
            out.points.append(SummaryPoint(text, numbers, flag or None))
    return out
