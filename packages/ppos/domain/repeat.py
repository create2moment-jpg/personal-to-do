"""Repeating tasks: a small, well-defined subset of RFC 5545 RRULE.

Supported: FREQ=DAILY|WEEKLY|MONTHLY, INTERVAL=n (1–52), BYDAY=MO,TU,… (weekly only),
BYMONTHDAY=n (monthly only), and
FROM=COMPLETION (the next one is counted from the day the task is completed, not from its date).
Completing a repeating task creates the next occurrence (see TaskService.move).
"""

from __future__ import annotations

from datetime import date, timedelta

from ppos.domain.meetings import Recurrence
from ppos.shared.errors import ValidationError

_DAYS = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
_FREQS = {"DAILY": "daily", "WEEKLY": "weekly", "MONTHLY": "monthly"}


def parse_rule(text: str | None) -> Recurrence | None:
    """'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH' -> Recurrence; None/'' -> None."""
    if not text or not text.strip():
        return None
    parts: dict[str, str] = {}
    for piece in text.strip().upper().removeprefix("RRULE:").split(";"):
        if not piece:
            continue
        key, sep, value = piece.partition("=")
        if not sep:
            raise ValidationError(f"invalid repeat rule part {piece!r}")
        parts[key] = value
    unknown = set(parts) - {"FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "FROM"}
    if unknown:
        raise ValidationError(
            f"repeat rules support FREQ, INTERVAL, BYDAY, BYMONTHDAY and FROM only "
            f"(not {sorted(unknown)[0]})"
        )
    if parts.get("FROM", "COMPLETION") != "COMPLETION":
        raise ValidationError("FROM must be COMPLETION")
    freq = _FREQS.get(parts.get("FREQ", ""))
    if freq is None:
        raise ValidationError("repeat must be daily, weekly or monthly")
    try:
        interval = int(parts.get("INTERVAL", "1"))
    except ValueError as exc:
        raise ValidationError("repeat interval must be a number") from exc
    names = [d for d in (parts.get("BYDAY") or "").split(",") if d]
    if any(d not in _DAYS for d in names):
        raise ValidationError("weekdays are MO, TU, WE, TH, FR, SA, SU")
    days = tuple(_DAYS.index(d) for d in names)
    month_day: int | None = None
    if parts.get("BYMONTHDAY"):
        try:
            month_day = int(parts["BYMONTHDAY"])
        except ValueError as exc:
            raise ValidationError("the day of the month must be a number (1-31)") from exc
    return Recurrence(freq, interval, days, month_day=month_day)


def to_rule(r: Recurrence) -> str:
    out = f"FREQ={r.freq.upper()}"
    if r.interval != 1:
        out += f";INTERVAL={r.interval}"
    if r.month_day:
        out += f";BYMONTHDAY={r.month_day}"
    if r.weekdays:
        out += ";BYDAY=" + ",".join(_DAYS[d] for d in r.weekdays)
    return out


def repeats_from_completion(text: str | None) -> bool:
    """True when the rule counts from the completion day (``FROM=COMPLETION``)."""
    if not text or parse_rule(text) is None:
        return False
    return any(p.strip().upper() == "FROM=COMPLETION" for p in text.split(";"))


def normalize_rule(text: str | None) -> str | None:
    """Validate and canonicalise a stored rule."""
    r = parse_rule(text)
    if not r:
        return None
    return to_rule(r) + (";FROM=COMPLETION" if repeats_from_completion(text) else "")


def describe_rule(text: str | None) -> str:
    r = parse_rule(text)
    return r.describe() if r else ""


def first_on_or_after(text: str, day: date) -> date:
    """The first day on or after ``day`` the rule allows (where a repeating task starts)."""
    r = parse_rule(text)
    if r is None:
        raise ValidationError("not a repeating task")
    days = r.days(day, day + timedelta(days=400 * r.interval))
    return days[0] if days else day


def next_after(text: str, anchor: date) -> date:
    """The first occurrence strictly after ``anchor`` (the date the last one was for)."""
    r = parse_rule(text)
    if r is None:
        raise ValidationError("not a repeating task")
    if r.freq == "monthly" and not r.month_day:
        # same day next month, clamped to the month's end (Jan 31 -> Feb 28), never skipped
        from dateutil.relativedelta import relativedelta  # type: ignore[import-untyped]

        result: date = anchor + relativedelta(months=r.interval)
        return result
    horizon = anchor + timedelta(days=400 * r.interval)
    for d in r.days(anchor, horizon):
        if d > anchor:
            return d
    raise ValidationError("this repeat rule has no next date")


def is_short_routine(text: str) -> bool:
    """A routine that comes round at least weekly: daily, or weekly with no interval.

    Missing one occurrence just means waiting for the next; anything slower (monthly, every
    other week) is real work to keep."""
    r = parse_rule(text)
    if r is None:
        return False
    return (r.freq == "daily" and r.interval <= 7) or (r.freq == "weekly" and r.interval == 1)


def occurrence_on_or_after(text: str, anchor: date, day: date) -> date:
    """The first occurrence on or after ``day``, counted from the occurrence on ``anchor``.

    The rule's own phase (the weekday, every-other-week) is kept."""
    r = parse_rule(text)
    if r is None:
        raise ValidationError("not a repeating task")
    if anchor >= day:
        return anchor
    for d in r.days(anchor, day + timedelta(days=400 * r.interval)):
        if d >= day:
            return d
    raise ValidationError("this repeat rule has no later date")
