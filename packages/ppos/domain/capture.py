"""Deterministic quick-capture parser.

Grammar (tokens may appear anywhere, order-independent):

    #tag            add a tag
    !1 .. !4        priority
    ~30m / ~2h      estimate (also ~1h30m)
    @today @tomorrow @mon..@sun @2026-12-01   schedule for a day
    @next week · @in 3 days · @dec 15 · @dec 15 2027 · @15.12 · @15.12.2027
    @mon 14:00 · @tomorrow 9am · @9:30pm      (a time also timeboxes the task)
    due:2026-12-01  due date; takes the same dates as @ (due:fri, due:dec 20, due:next week)
    +project-name   project hint (resolved by the application layer)
    idea: ...       prefix → goes to the Ideas inbox as a note
    note: ...       prefix → general note
    call: ...       prefix → log a call: ``call: Priya, Marcus / ADR review ~30m #topic @14:00``
                    (people before "/", purpose after; without "/" the first word is the person;
                    ~duration, #topic, @HH:MM start — default: just ended)
    meeting: ...    prefix (also ``mtg:``) → add a meeting, once or recurring:
                    ``meeting: Planning @mon @10:00 ~1h30 every 2 weeks with Ana, Ben #team``
                    repeats: daily · weekdays · weekly · monthly · every 2 weeks ·
                    every mon,thu · until 2027-03-01 · 10 times; people: ``with A, B``
                    or ``A, B / title``; ``on fri`` without a repeat means next Friday

The LLM-based capture (Phase 5) may *propose* richer structure, but this
parser is the deterministic baseline that always works offline.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, timedelta
from enum import Enum

from ppos.domain.meetings import Recurrence
from ppos.domain.tasks import Priority
from ppos.shared.errors import ValidationError


class CaptureKind(str, Enum):
    TASK = "task"
    IDEA = "idea"
    NOTE = "note"
    CALL = "call"
    MEETING = "meeting"


@dataclass
class ParsedCapture:
    kind: CaptureKind
    title: str
    tags: list[str] = field(default_factory=list)
    priority: Priority = Priority.P4
    estimate_minutes: int | None = None
    scheduled_date: date | None = None
    due_date: date | None = None
    project_hint: str | None = None
    people: list[str] = field(default_factory=list)
    start_time: str | None = None  # HH:MM for calls and meetings
    recurrence: Recurrence | None = None  # meetings only
    unparsed: list[str] = field(default_factory=list)  # @tokens a task capture did not understand


_WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
_EST_RE = re.compile(r"^~(?:(\d+)h)?(?:(\d+)m)?$")
_PREFIX_RE = re.compile(r"^\s*(idea|note|task|call|meeting|mtg)\s*:\s*", re.IGNORECASE)
_HHMM_RE = re.compile(r"^@([01]?\d|2[0-3]):([0-5]\d)$")


def resolve_day(word: str, today: date) -> date | None:
    word = word.lower()
    if word == "today":
        return today
    if word in ("tomorrow", "tmr", "tmrw"):
        return today + timedelta(days=1)
    if word[:3] in _WEEKDAYS and len(word) <= 9:
        target = _WEEKDAYS.index(word[:3])
        delta = (target - today.weekday()) % 7 or 7  # always the *next* such day
        return today + timedelta(days=delta)
    try:
        return date.fromisoformat(word)
    except ValueError:
        return None


_MONTH_NAMES = (
    "january", "february", "march", "april", "may", "june", "july", "august",
    "september", "october", "november", "december",
)  # fmt: skip
_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
_TIME_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")
_CLOCK_RE = re.compile(r"^(\d{1,2})(?::([0-5]\d))?(am|pm)?$")
_YEAR_RE = re.compile(r"^(20\d{2})$")
_TIMEISH_RE = re.compile(
    r"^(\d{1,2}:\d{1,2}\w*|\d{1,2}(am|pm)\w*|\d{4}\w*)$"
)  # looks like a time or year


def clock_time(word: str) -> str | None:
    """'14:00', '9:30', '9am', '2pm', '9:30pm' -> 'HH:MM'. A bare number is not a time."""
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


def _date_phrase(
    word: str, rest: list[str], today: date, allow_time: bool = True
) -> tuple[date, str | None, int] | None:
    """A date written with one or more words: ``word`` is the first (without its ``@`` / ``due:``)
    and ``rest`` the tokens after it. One grammar serves ``@`` and ``due:``.

    Returns (day, start time, tokens used including the first): ``@next week`` (the Monday),
    ``@in 3 days``, ``@dec 15`` / ``@dec 15 2027``, ``@15.12`` / ``@15.12.2027``, a weekday or
    ISO date, each optionally followed by a start time (``14:00``, ``9am``) when ``allow_time``.
    """
    word = word.lower()
    nxt = [r.lower() for r in rest]
    day: date | None = None
    used = 1
    if word == "next" and nxt[:1] == ["week"]:
        day, used = today + timedelta(days=7 - today.weekday()), 2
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
    if allow_time and len(rest) > used - 1 and (t := clock_time(rest[used - 1])):
        start, used = t, used + 1
    return day, start, used


def parse_capture(text: str, today: date) -> ParsedCapture:
    kind = CaptureKind.TASK
    prefix = _PREFIX_RE.match(text)
    if prefix:
        word = prefix.group(1).lower()
        kind = CaptureKind("meeting" if word == "mtg" else word)
        text = text[prefix.end() :]

    if kind == CaptureKind.CALL:
        return _parse_call(text)
    if kind == CaptureKind.MEETING:
        return _parse_meeting(text, today)

    repeat: Recurrence | None = None
    if kind == CaptureKind.TASK:
        text, repeat = _task_repeat(text)

    result = ParsedCapture(kind=kind, title="")
    words: list[str] = []
    tokens = text.split()
    skip = 0
    after_date = -1  # index of the token right after a date phrase
    for i, token in enumerate(tokens):
        if skip:
            skip -= 1
            continue
        lower = token.lower()
        if kind != CaptureKind.TASK:
            # Notes/ideas keep their text verbatim except for tags.
            if token.startswith("#") and len(token) > 1:
                result.tags.append(token[1:])
            words.append(token)
            continue
        is_due = lower.startswith("due:")
        if (is_due or lower.startswith("@")) and (
            phrase := _date_phrase(
                token[4:] if is_due else token[1:], tokens[i + 1 :], today, not is_due
            )
        ):
            day, start, used = phrase
            if is_due:
                result.due_date = day
            else:
                result.scheduled_date = day
                result.start_time = start or result.start_time
            skip = used - 1
            after_date = i + used
        elif lower.startswith("@") and (t := clock_time(lower[1:])):
            result.start_time = t
        elif token.startswith("#") and len(token) > 1:
            result.tags.append(token[1:])
        elif re.fullmatch(r"![1-4]", token):
            result.priority = Priority(int(token[1]))
        elif (m := _EST_RE.match(lower)) and (m.group(1) or m.group(2)):
            result.estimate_minutes = int(m.group(1) or 0) * 60 + int(m.group(2) or 0)
        elif token.startswith("+") and len(token) > 1:
            result.project_hint = token[1:].replace("-", " ").replace("_", " ")
        else:
            if (lower.startswith("@") and len(token) > 1) or lower.startswith("due:"):
                result.unparsed.append(token)  # left in the title, and flagged to the user
            elif i == after_date and _TIMEISH_RE.match(lower):
                # A time or year right after a date that the date did not take (``@dec 15 25:00``):
                # keep it visible instead of leaving a half-understood date behind.
                result.unparsed.append(token)
            words.append(token)
    result.title = " ".join(words).strip()
    result.recurrence = repeat
    return result


def _task_repeat(text: str) -> tuple[str, Recurrence | None]:
    """Explicit 'every …' phrases only, so a title like 'Write daily report' stays intact."""
    patterns: list[tuple[str, object]] = [
        (r"\bevery\s+(\d{1,2})\s+(day|week|month)s?\b", "n"),
        (r"\bevery\s+weekday\b", Recurrence("weekly", 1, (0, 1, 2, 3, 4))),
        (rf"\bevery\s+({_DAYS})\b", "days"),
        (r"\bevery\s+day\b", Recurrence("daily")),
        (r"\bevery\s+week\b", Recurrence("weekly")),
        (r"\bevery\s+month\b", Recurrence("monthly")),
    ]
    for pattern, what in patterns:
        m = re.search(pattern, text, re.IGNORECASE)
        if not m:
            continue
        rest = (text[: m.start()] + " " + text[m.end() :]).strip()
        if what == "n":
            freq = {"day": "daily", "week": "weekly", "month": "monthly"}[m.group(2).lower()]
            return rest, Recurrence(freq, int(m.group(1)))
        if what == "days":
            return rest, Recurrence("weekly", 1, _weekdays(m.group(1)))
        assert isinstance(what, Recurrence)
        return rest, what
    return text, None


def _parse_call(text: str) -> ParsedCapture:
    result = ParsedCapture(kind=CaptureKind.CALL, title="")
    words: list[str] = []
    for token in text.split():
        if token.startswith("#") and len(token) > 1:
            result.tags.append(token[1:])
        elif (m := _EST_RE.match(token.lower())) and (m.group(1) or m.group(2)):
            result.estimate_minutes = int(m.group(1) or 0) * 60 + int(m.group(2) or 0)
        elif m2 := _HHMM_RE.match(token):
            result.start_time = f"{int(m2.group(1)):02d}:{m2.group(2)}"
        else:
            words.append(token)
    rest = " ".join(words)
    if "/" in rest:
        who, _, purpose = rest.partition("/")
        result.people = [p.strip() for p in who.split(",") if p.strip()]
        result.title = purpose.strip()
    elif words:
        result.people = [words[0].strip(",")]
        result.title = " ".join(words[1:])
    return result


_DAY = (  # real weekday names only ("month" is not "mon")
    r"(?:mon(?:day)?|tues?(?:day)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?"
    r"|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b"
)
_DAYS = rf"{_DAY}(?:\s*(?:,|\band\b|&)\s*{_DAY})*"


def _weekdays(spec: str) -> tuple[int, ...]:
    return tuple(_WEEKDAYS.index(d[:3]) for d in re.findall(_DAY, spec.lower()))


def _parse_meeting(text: str, today: date) -> ParsedCapture:
    """``meeting:`` capture — phrases first (repeat, end, people), then tokens."""
    result = ParsedCapture(kind=CaptureKind.MEETING, title="")

    def take(pattern: str) -> re.Match[str] | None:
        nonlocal text
        m = re.search(pattern, text, re.IGNORECASE)
        if m:
            text = (text[: m.start()] + " " + text[m.end() :]).strip()
        return m

    freq: str | None = None
    interval = 1
    days: tuple[int, ...] = ()
    if m := take(r"\bevery\s+(\d{1,2})\s+(day|week|month)s?\b"):
        interval, freq = (
            int(m.group(1)),
            {"day": "daily", "week": "weekly", "month": "monthly"}[m.group(2).lower()],
        )
    if take(r"\b(?:every\s+)?weekdays?\b|\bevery\s+weekday\b"):
        freq, days = "weekly", (0, 1, 2, 3, 4)
    elif m := take(rf"\bevery\s+({_DAYS})\b"):
        freq, days = "weekly", _weekdays(m.group(1))
    if freq is None:
        for pattern, f in (
            (r"\bdaily\b|\bevery\s+day\b", "daily"),
            (r"\bweekly\b|\bevery\s+week\b", "weekly"),
            (r"\bmonthly\b|\bevery\s+month\b", "monthly"),
        ):
            if take(pattern):
                freq = f
                break
    on = take(rf"\bon\s+({_DAYS})\b")
    if on and freq == "weekly" and not days:
        days = _weekdays(on.group(1))
    elif on and freq is None:
        result.scheduled_date = resolve_day(on.group(1).split(",")[0].strip(), today)
    until = None
    if (m := take(r"\buntil\s+(\S+)")) and freq:
        until = resolve_day(m.group(1), today)
    count = None
    if (m := take(r"\b(\d{1,4})\s*(?:times|x)\b")) and freq:
        count = int(m.group(1))
    if m := take(r"\bwith\s+(.+?)(?=\s+[#@~]|$)"):
        result.people = [p.strip() for p in re.split(r",|\band\b|&", m.group(1)) if p.strip()]
    if freq:
        try:
            result.recurrence = Recurrence(freq, interval, days, until=until, count=count)
        except ValidationError:  # e.g. both "until" and "N times": keep the repeat, drop the end
            result.recurrence = Recurrence(freq, interval, days)

    words: list[str] = []
    for token in text.split():
        lower = token.lower()
        if token.startswith("#") and len(token) > 1:
            result.tags.append(token[1:])
        elif (m := _EST_RE.match(lower)) and (m.group(1) or m.group(2)):
            result.estimate_minutes = int(m.group(1) or 0) * 60 + int(m.group(2) or 0)
        elif m2 := re.fullmatch(r"~(\d+)h(\d{1,2})", lower):  # ~1h30
            result.estimate_minutes = int(m2.group(1)) * 60 + int(m2.group(2))
        elif m3 := _HHMM_RE.match(token):
            result.start_time = f"{int(m3.group(1)):02d}:{m3.group(2)}"
        elif lower.startswith("@") and (day := resolve_day(lower[1:], today)):
            result.scheduled_date = day
        else:
            words.append(token)
    rest = " ".join(words)
    if "/" in rest and not result.people:
        who, _, rest = rest.partition("/")
        result.people = [p.strip() for p in who.split(",") if p.strip()]
    result.title = rest.strip()
    return result
