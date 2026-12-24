"""Deterministic quick-capture parser.

Grammar (tokens may appear anywhere, order-independent):

    #tag            add a tag
    !1 .. !4        priority
    ~30m / ~2h      estimate (also ~1h30m)
    @today @tomorrow @mon..@sun @2026-12-01   schedule for a day
    Dates and times use the one shared grammar in ``dategrammar`` (also read by the command menu).
    every 2 weeks from completion   count the next repeat from the day it is finished
    @next week · @next mon · @in 3 days · @dec 15 · @dec 15 2027 · @15.12 · @15.12.2027
    @eod · @eow · due:eod · due:eow · @noon · every other week · every other fri
    @mon 14:00 · @tomorrow 9am · @tomorrow at 3pm · @9:30pm      (a time also timeboxes the task)
    due:2026-12-01  due date; takes the same dates as @ (due:fri, due:dec 20, due:next week)
    +project-name   project hint (resolved by the application layer); also for call: and meeting:
    with:Sam        a task only: it is with this person of the People page (B-180); a name of
                    several words as with:Sam_Miller. Unless it names exactly one person it stays
                    in the title, and is asked about. A plain "with Sam" is only words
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
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date
from enum import Enum

from ppos.domain.dategrammar import TIMEISH_RE, WEEKDAYS, clock_time, date_phrase, resolve_day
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
    with_token: str | None = None  # "with:Sam" as typed
    with_name: str | None = None  # the one person it names
    with_choices: list[str] = field(default_factory=list)  # or the several it could mean
    people: list[str] = field(default_factory=list)
    start_time: str | None = None  # HH:MM for calls and meetings
    recurrence: Recurrence | None = None  # meetings only
    unparsed: list[str] = field(default_factory=list)  # @tokens a task capture did not understand
    from_completion: bool = False  # a repeating task counted from the day it is finished
    warnings: list[str] = field(default_factory=list)  # understood, but worth a second look


_EST_RE = re.compile(r"^~(?:(\d+)h)?(?:(\d+)m)?$")
_PREFIX_RE = re.compile(r"^\s*(idea|note|task|call|meeting|mtg)\s*:\s*", re.IGNORECASE)
_HHMM_RE = re.compile(r"^@([01]?\d|2[0-3]):([0-5]\d)$")
_WEEKDAYS = WEEKDAYS


def parse_capture(
    text: str,
    today: date,
    last_workday: int = 4,
    known_project: Callable[[str], bool] = lambda name: True,
    people: Callable[[], list[str]] = list,
) -> ParsedCapture:
    kind = CaptureKind.TASK
    prefix = _PREFIX_RE.match(text)
    if prefix:
        word = prefix.group(1).lower()
        kind = CaptureKind("meeting" if word == "mtg" else word)
        text = text[prefix.end() :]

    if kind == CaptureKind.CALL:
        return _parse_call(text, known_project)
    if kind == CaptureKind.MEETING:
        return _parse_meeting(text, today, known_project)

    repeat: Recurrence | None = None
    from_completion = False
    unflagged: list[str] = []
    if kind == CaptureKind.TASK:
        text, repeat = _task_repeat(text)
        text, from_completion, unflagged = _from_completion(text, repeat is not None)

    result = ParsedCapture(kind=kind, title="", from_completion=from_completion)
    result.unparsed.extend(unflagged)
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
            phrase := date_phrase(
                token[4:] if is_due else token[1:], tokens[i + 1 :], today, not is_due, last_workday
            )
        ):
            day, start, used = phrase
            deadline_word = token[4:] if is_due else token[1:]
            if deadline_word.lower() in ("eod", "eow"):
                # eod / eow (``@eod`` and ``due:eod`` alike) are deadlines, as in the command menu,
                # never a day block: due that day, planned for today when due today.
                # A time after it is no time block: flagged.
                result.due_date = day
                if day <= today:
                    result.scheduled_date = day
                if start:
                    result.unparsed.append(" ".join(tokens[i + 1 : i + used]))
                    words.extend(tokens[i + 1 : i + used])
            elif is_due:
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
        elif lower.startswith("with:") and len(token) > 5 and result.with_token is None:
            found = people_named(token[5:], people())
            result.with_token = token
            if len(found) == 1:
                result.with_name = found[0]
            else:  # nobody, or two: never guessed, and the word stays
                result.with_choices = found
                words.append(token)
        elif token.startswith("+") and len(token) > 1:
            result.project_hint = token[1:].replace("-", " ").replace("_", " ")
        else:
            if (lower.startswith("@") and len(token) > 1) or lower.startswith("due:"):
                nxt_tok = tokens[i + 1] if i + 1 < len(tokens) else ""
                if (
                    re.fullmatch(r"@[a-z]{3,9}", lower)
                    and lower[1:4] in _MONTH_ABBR
                    and re.fullmatch(r"\d{1,2}(?:st|nd|rd|th)?", nxt_tok.lower())
                ):
                    # "@feb 30": an impossible date is flagged whole, not "@feb" plus a stray "30"
                    result.unparsed.append(f"{token} {nxt_tok}")
                    words.extend([token, nxt_tok])
                    skip = 1
                    continue
                result.unparsed.append(token)  # left in the title, and flagged to the user
            elif i == after_date and TIMEISH_RE.match(lower):
                # A time or year right after a date that the date did not take (``@dec 15 25:00``):
                # keep it visible instead of leaving a half-understood date behind.
                result.unparsed.append(token)
            words.append(token)
    result.title = " ".join(words).strip()
    result.recurrence = repeat
    if kind == CaptureKind.TASK and (m := _ON_NTH_RE.search(result.title)):
        # "on the 5th" that no repeat rule used: say so rather than silently ignoring it.
        result.unparsed.append(m.group(0))
    if kind == CaptureKind.TASK:
        # "by eod" / "at 8am" typed without the @ stay in the title: say so
        for left in (_BY_EOD_RE, _AT_TIME_RE):
            if m := left.search(result.title):
                result.unparsed.append(m.group(0))
                break
        else:
            # a bare hour in the middle ("Lunch at 12 with Sam"): flagged when a connector follows
            # it or an event word leads it, never "Look at 3 options" (a count)
            if m := _AT_HOUR_MID_RE.search(result.title):
                result.unparsed.append(f"at {m.group('hour') or m.group('hour2')}")
    if kind == CaptureKind.TASK and repeat is None and (m := _EVERY_LEFT_RE.search(result.title)):
        # "every last friday", "every year": a repeat we can't read is flagged, not left unmentioned
        result.unparsed.append(m.group(0))
    return result


_MONTH_ABBR = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_EVERY_LEFT_RE = re.compile(
    r"\bevery\s+(?:other|last|first|second|third|fourth|fifth|\d+(?:st|nd|rd|th)?|day|days|week|weeks|month|months|year|years"
    r"|quarter|hour|hours|morning|evening|night|weekend|weekday|(?:mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)[a-z]*)\b(?:\s+\w+)?",
    re.IGNORECASE,
)
_BY_EOD_RE = re.compile(r"\bby\s+(?:eod|eow|end\s+of\s+(?:the\s+)?(?:day|week))\b", re.IGNORECASE)
_AT_TIME_RE = re.compile(
    r"\bat\s+(?:\d{1,2}:\d{2}|\d{1,2}\s?(?:am|pm)|(?:[01]?\d|2[0-3])(?=\s*[.!?,;]?$))\b",
    re.IGNORECASE,
)
_AT_HOUR_MID_RE = re.compile(
    r"(?:\bat\s+(?P<hour>(?:[01]?\d|2[0-3]))(?=\s+(?:with|for|in|on|to|and|then|from|by|near|outside|"
    r"before|after|until)\b)"
    r"|\b(?:lunch|dinner|breakfast|brunch|call|meet|meeting|sync|standup|appointment|flight|train|bus|"
    r"coffee|drinks|gate|leave|depart|arrive|class|lecture|session|visit)\w*(?:\s+\w+){0,2}?"
    r"\s+at\s+(?P<hour2>(?:[01]?\d|2[0-3]))\b(?![:.]\d))",
    re.IGNORECASE,
)
_ON_NTH_RE = re.compile(r"\bon\s+the\s+\d{1,2}(?:st|nd|rd|th)\b", re.IGNORECASE)
_FROM_COMPLETION_RE = re.compile(r"\s*\b(?:from|after)\s+completion\b", re.IGNORECASE)


def _from_completion(text: str, has_repeat: bool) -> tuple[str, bool, list[str]]:
    """``every 2 weeks from completion``: count the next one from the day it is finished. Without
    a repeat the words mean nothing, so they stay in the title and are flagged."""
    m = _FROM_COMPLETION_RE.search(text)
    if not m:
        return text, False, []
    if not has_repeat:
        return text, False, [m.group(0).strip()]
    return (text[: m.start()] + " " + text[m.end() :]).strip(), True, []


def _task_repeat(text: str) -> tuple[str, Recurrence | None]:
    """Explicit 'every …' phrases only, so a title like 'Write daily report' stays intact."""
    patterns: list[tuple[str, object]] = [
        (
            r"\b(?:every\s+(?:(\d{1,2})\s+months?|month)|monthly)\s+on\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b",
            "monthday",
        ),
        (
            r"\bon\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\s+of\s+every\s+month\b",
            "monthday2",
        ),
        (r"\bevery\s+other\s+(day|week|month)\b", "other"),
        (rf"\bevery\s+other\s+({_DAY})\b", "other_day"),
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
        if what in ("monthday", "monthday2"):
            interval = int(m.group(1)) if what == "monthday" and m.group(1) else 1
            day = int(m.group(2) if what == "monthday" else m.group(1))
            if 1 <= day <= 31 and 1 <= interval <= 52:
                return rest, Recurrence("monthly", interval, month_day=day)
            continue
        if what == "other":
            return rest, Recurrence(
                {"day": "daily", "week": "weekly", "month": "monthly"}[m.group(1).lower()], 2
            )
        if what == "other_day":
            return rest, Recurrence("weekly", 2, _weekdays(m.group(1)))
        if what == "n":
            freq = {"day": "daily", "week": "weekly", "month": "monthly"}[m.group(2).lower()]
            return rest, Recurrence(freq, int(m.group(1)))
        if what == "days":
            return rest, Recurrence("weekly", 1, _weekdays(m.group(1)))
        assert isinstance(what, Recurrence)
        return rest, what
    return text, None


def people_named(hint: str, names: list[str]) -> list[str]:
    """Who ``with:hint`` can mean: the one with exactly that name, else all with that first
    name. "_" stands for a space; "-" too, unless a name has the hyphen."""
    said = hint.rstrip(".,;:!?")
    spoken = said.replace("_", " ")
    for wanted in (spoken, spoken.replace("-", " ")):
        key = " ".join(wanted.split()).casefold()
        exact = [n for n in names if n.casefold() == key]
        if exact:
            return exact
        first = [n for n in names if n.split()[:1] and n.split()[0].casefold() == key]
        if first:
            return first
    return []


def _is_project(token: str) -> bool:
    """``+project`` in a meeting or a call: a word, not a number ("+1", "+49 30 …")."""
    return len(token) > 1 and token[0] == "+" and token[1].isalpha()


def _project_name(token: str) -> str:
    return token[1:].replace("-", " ").replace("_", " ")


def _project_token(result: ParsedCapture, token: str, known: Callable[[str], bool]) -> bool:
    """Take ``+name`` as the project. False: the word stays in the text as typed ("+Ben" is not
    a project); it is still the hint, so that it can be said and the project offered."""
    name = _project_name(token)
    if known(name) and not (result.project_hint and known(result.project_hint)):
        result.project_hint = name
        return True
    result.project_hint = result.project_hint or name
    return False


def _parse_call(text: str, known: Callable[[str], bool]) -> ParsedCapture:
    result = ParsedCapture(kind=CaptureKind.CALL, title="")
    words: list[str] = []
    for token in text.split():
        if token.startswith("#") and len(token) > 1:
            result.tags.append(token[1:])
        elif _is_project(token) and _project_token(result, token, known):
            continue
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


def _parse_meeting(text: str, today: date, known: Callable[[str], bool]) -> ParsedCapture:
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
    if m := take(r"\bwith\s+(.+?)(?=\s+(?:[#@~]|\+[^\W\d])|$)"):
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
        elif _is_project(token) and _project_token(result, token, known):
            continue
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
