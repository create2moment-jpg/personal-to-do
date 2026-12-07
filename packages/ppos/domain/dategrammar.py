"""The one date-and-time grammar of Personal OS.

Quick capture (``@fri``, ``due:dec 20``), the inline "Add" rows (they go through capture) and the
command menu (``move X to next mon``, ``timebox X 2pm fri``) all read dates here, so a phrase that
works in one place works in all of them:

    today · tomorrow · mon..sun · 2026-12-01 · dec 15 · dec 15th · dec 15 2027 · 15.12 · 15.12.2027
    next week (the Monday) · next mon (that weekday of next week) · in 3 days · in 2 weeks
    9am · 14:00 · 9:30pm · at 3pm · noon   (a start time, after or before the day)
    eod (today) · eow (the last working day of the week; next week's once this week's are over)
"""

from __future__ import annotations

import re
from datetime import date, timedelta

WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
_MONTH_NAMES = (
    "january", "february", "march", "april", "may", "june", "july", "august",
    "september", "october", "november", "december",
)  # fmt: skip
_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
_CLOCK_RE = re.compile(r"^(\d{1,2})(?::([0-5]\d))?(am|pm)?$")
_YEAR_RE = re.compile(r"^(20\d{2})$")
TIMEISH_RE = re.compile(
    r"^(\d{1,2}:\d{1,2}\w*|\d{1,2}(am|pm)\w*|\d{4}\w*)$"
)  # looks like a time or year


def resolve_day(word: str, today: date) -> date | None:
    word = word.lower()
    if word == "today":
        return today
    if word in ("tomorrow", "tmr", "tmrw"):
        return today + timedelta(days=1)
    if word[:3] in WEEKDAYS and len(word) <= 9:
        target = WEEKDAYS.index(word[:3])
        delta = (target - today.weekday()) % 7 or 7  # always the *next* such day
        return today + timedelta(days=delta)
    try:
        return date.fromisoformat(word)
    except ValueError:
        return None


def deadline_day(word: str, today: date, last_workday: int = 4) -> date | None:
    """eod / eow (and "end of day" / "end of the week"): the day a deadline phrase means.

    ``last_workday`` is the weekday index (0 = Monday) of the workspace's last working day."""
    w = " ".join(word.lower().split())
    if w in ("eod", "end of day", "end of the day"):
        return today
    if w in ("eow", "end of week", "end of the week"):
        last = today - timedelta(days=today.weekday()) + timedelta(days=last_workday)
        return last if last >= today else last + timedelta(days=7)
    return None


def clock_time(word: str) -> str | None:
    """'14:00', '9:30', '9am', '2pm', '9:30pm', 'noon' -> 'HH:MM'. A bare number is not a time."""
    if word.lower() == "noon":
        return "12:00"
    m = _CLOCK_RE.match(word.lower())
    if not m or not (m.group(2) or m.group(3)):
        return None
    hour, minute, half = int(m.group(1)), int(m.group(2) or 0), m.group(3)
    if half:
        if not 1 <= hour <= 12:
            return None
        hour = hour % 12 + (12 if half == "pm" else 0)
    elif hour > 23:
        return None
    return f"{hour:02d}:{minute:02d}"


def _on_or_after(month: int, day: int, today: date) -> date | None:
    """The next occurrence of month/day (this year, else next); None for an impossible date."""
    for year in (today.year, today.year + 1):
        try:
            d = date(year, month, day)
        except ValueError:
            return None
        if d >= today:
            return d
    return None


def _weekday_index(word: str) -> int | None:
    return WEEKDAYS.index(word[:3]) if word[:3] in WEEKDAYS and len(word) <= 9 else None


def date_phrase(
    word: str, rest: list[str], today: date, allow_time: bool = True, last_workday: int = 4
) -> tuple[date, str | None, int] | None:
    """A date written with one or more words: ``word`` is the first (without its ``@`` / ``due:``)
    and ``rest`` the tokens after it.

    Returns (day, start time, tokens used including the first): ``@next week`` (the Monday),
    ``@next mon``, ``@in 3 days``, ``@dec 15`` / ``@dec 15 2027``, ``@15.12`` / ``@15.12.2027``,
    a weekday or ISO date, each optionally followed by a start time (``14:00``, ``9am``,
    ``at 3pm``) when ``allow_time``.
    """
    word = word.lower()
    nxt = [r.lower() for r in rest]
    day: date | None = None
    used = 1
    if word in ("eod", "eow"):
        day = deadline_day(word, today, last_workday)
    elif word == "next" and nxt[:1] == ["week"]:
        day, used = today + timedelta(days=7 - today.weekday()), 2
    elif word == "next" and nxt and (idx := _weekday_index(nxt[0])) is not None:
        day, used = today - timedelta(days=today.weekday()) + timedelta(days=7 + idx), 2
    elif (
        word == "in"
        and len(nxt) >= 2
        and nxt[0].isdigit()
        and (unit := nxt[1].rstrip("s")) in ("day", "week")
    ):
        day, used = today + timedelta(days=int(nxt[0]) * (7 if unit == "week" else 1)), 3
    elif m := re.fullmatch(r"(\d{1,2})\.(\d{1,2})\.?(\d{4})?", word):
        try:
            if m.group(3):
                day = date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
            else:
                day = _on_or_after(int(m.group(2)), int(m.group(1)), today)
        except ValueError:
            day = None
    elif (
        len(word) >= 3
        and word[:3] in _MONTHS
        and any(name.startswith(word) for name in _MONTH_NAMES)
        and nxt
        and (dm := re.fullmatch(r"(\d{1,2})(?:st|nd|rd|th)?", nxt[0]))
    ):
        month_no, dom = _MONTHS.index(word[:3]) + 1, int(dm.group(1))
        used = 2
        if len(nxt) > 1 and (ym := _YEAR_RE.match(nxt[1])):
            used = 3
            try:
                day = date(int(ym.group(1)), month_no, dom)
            except ValueError:
                day = None
        else:
            day = _on_or_after(month_no, dom, today)
    else:
        day = resolve_day(word, today)
    if day is None:
        return None
    start: str | None = None
    if allow_time:
        at = used - 1 < len(rest) and rest[used - 1].lower() == "at"
        i = used - 1 + (1 if at else 0)
        if i < len(rest) and (t := clock_time(rest[i])):
            start, used = t, i + 2
    return day, start, used


def parse_when(
    text: str, today: date, last_workday: int = 4
) -> tuple[date | None, str | None] | None:
    """A whole phrase that is only a day and/or a start time (``dec 15``, ``next mon``, ``9am``,
    ``2pm fri``, ``at 3pm tomorrow``). Returns (day, start) or None when anything is left over."""
    tokens = [t for t in text.replace(",", " ").split() if t]
    day: date | None = None
    start: str | None = None
    i = 0
    while i < len(tokens):
        low = tokens[i].lower().lstrip("@")
        if low == "at" and i + 1 < len(tokens) and clock_time(tokens[i + 1]):
            low = tokens[i + 1].lower()
            i += 1
        if (t := clock_time(low)) and start is None:
            start = t
            i += 1
        elif day is None and (
            p := date_phrase(
                low, tokens[i + 1 :], today, allow_time=False, last_workday=last_workday
            )
        ):
            day = p[0]
            i += p[2]
        else:
            return None
    return (day, start) if day or start else None
