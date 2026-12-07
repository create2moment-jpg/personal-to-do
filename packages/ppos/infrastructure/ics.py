"""Read-only iCalendar (.ics) parsing with recurrence expansion.

Works with Outlook exports ("Save calendar") and published calendars. Only
reads; nothing is ever written back. Attendee lists are not stored (colleagues'
personal data); only the organizer's display name is kept. Names and emails are
handed on solely so an attendee who is already in People can be linked.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone, tzinfo
from typing import Any

import icalendar
import recurring_ical_events

from ppos.domain.meetings import ImportedEvent, ImportedSeries
from ppos.shared.errors import ValidationError

MAX_ICS_BYTES = 10 * 1024 * 1024
_DAYS = {"MO": "Mon", "TU": "Tue", "WE": "Wed", "TH": "Thu", "FR": "Fri", "SA": "Sat", "SU": "Sun"}
_FREE_STATUSES = {"FREE", "OOF", "WORKINGELSEWHERE"}


def _attendees(occ: Any) -> tuple[tuple[str | None, str | None], ...]:
    """(name, email) of the organizer and each attendee of an event, as the file gives them."""
    out: list[tuple[str | None, str | None]] = []
    for key in ("ORGANIZER", "ATTENDEE"):
        raw = occ.get(key)
        for item in raw if isinstance(raw, list) else [raw] if raw is not None else []:
            params = getattr(item, "params", {}) or {}
            cn = str(params.get("CN") or "").strip() or None
            addr = str(item).strip()
            email = addr[7:] if addr.lower().startswith("mailto:") else None
            if cn or email:
                out.append((cn, email.strip() or None if email else None))
    return tuple(out[:200])


def cadence_from_rrule(rrule: Any) -> str | None:
    if not rrule:
        return None
    freq = (rrule.get("FREQ") or [""])[0]
    interval = int((rrule.get("INTERVAL") or [1])[0])
    days = [_DAYS.get(str(d)[-2:], str(d)) for d in rrule.get("BYDAY", [])]
    unit = {"DAILY": "day", "WEEKLY": "week", "MONTHLY": "month", "YEARLY": "year"}.get(
        freq, freq.lower()
    )
    base = f"Every {unit}" if interval == 1 else f"Every {interval} {unit}s"
    if freq == "DAILY" and interval == 1:
        base = "Daily"
    elif freq == "WEEKLY" and interval == 1:
        base = "Weekly"
    elif freq == "MONTHLY" and interval == 1:
        base = "Monthly"
    return f"{base} on {', '.join(days)}" if days else base


def _as_utc(value: date | datetime, default_tz: tzinfo) -> tuple[datetime, bool]:
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=default_tz)
        return value.astimezone(timezone.utc), False
    return datetime.combine(value, time(0), tzinfo=default_tz).astimezone(timezone.utc), True


def _text(component: Any, key: str) -> str | None:
    v = component.get(key)
    if v is None:
        return None
    s = str(v).strip()
    return s or None


def occurrence_key(uid: str, original: datetime, tz: tzinfo) -> str:
    """UID + the local date an occurrence of a recurring event originally fell on."""
    return f"{uid}|{original.astimezone(tz).date().isoformat()}"


MAX_EVENT_DAYS = 31


def _day_spans(start: datetime, end: datetime, tz: tzinfo) -> list[tuple[datetime, datetime]]:
    """One all-day band per local day a multi-day event covers (so every day shows it)."""
    first = start.astimezone(tz).date()
    last = (end - timedelta(seconds=1)).astimezone(tz).date()
    days = min((last - first).days + 1, MAX_EVENT_DAYS)
    out = []
    for i in range(max(days, 1)):
        day = first + timedelta(days=i)
        lo = datetime.combine(day, time(0), tzinfo=tz)
        hi = datetime.combine(day + timedelta(days=1), time(0), tzinfo=tz)
        out.append((lo.astimezone(timezone.utc), hi.astimezone(timezone.utc)))
    return out


def parse_ics(
    content: str | bytes, window_start: datetime, window_end: datetime, default_tz: tzinfo
) -> tuple[list[ImportedEvent], list[ImportedSeries]]:
    raw = content.encode() if isinstance(content, str) else content
    if len(raw) > MAX_ICS_BYTES:
        raise ValidationError("calendar file is too large (max 10 MB)")
    try:
        cal = icalendar.Calendar.from_ical(raw)
    except ValueError as exc:
        raise ValidationError(f"not a valid iCalendar file: {exc}") from exc

    recurring_uids: dict[str, tuple[str, str | None]] = {}
    for comp in cal.walk("VEVENT"):
        uid = _text(comp, "UID")
        if uid and (comp.get("RRULE") or comp.get("RECURRENCE-ID")):
            title = _text(comp, "SUMMARY") or "(no title)"
            cadence = cadence_from_rrule(comp.get("RRULE"))
            prev = recurring_uids.get(uid)
            if prev is None or (cadence and not prev[1]):
                recurring_uids[uid] = (title, cadence)

    try:
        occurrences = recurring_ical_events.of(cal).between(window_start, window_end)
    except Exception as exc:  # library raises several types for malformed rules
        raise ValidationError(f"could not expand recurring events: {exc}") from exc

    events: list[ImportedEvent] = []
    seen: set[str] = set()
    for occ in occurrences:
        cancelled = str(occ.get("STATUS", "")).upper() == "CANCELLED"
        if not cancelled and str(occ.get("TRANSP", "")).upper() == "TRANSPARENT":
            continue
        if (
            not cancelled
            and str(occ.get("X-MICROSOFT-CDO-BUSYSTATUS", "")).upper() in _FREE_STATUSES
        ):
            continue
        dtstart = occ.decoded("DTSTART")
        start, all_day = _as_utc(dtstart, default_tz)
        if occ.get("DTEND") is not None:
            end, _ = _as_utc(occ.decoded("DTEND"), default_tz)
        elif occ.get("DURATION") is not None:
            end = start + occ.decoded("DURATION")
        else:
            end = start + (timedelta(days=1) if all_day else timedelta(0))
        long_event = end - start > timedelta(hours=24)
        if long_event:
            all_day = True
        uid = _text(occ, "UID") or f"no-uid-{_text(occ, 'SUMMARY')}-{start.isoformat()}"
        # a single event is its UID (so moving it updates it); an occurrence of a recurring
        # event is UID + the date it originally fell on (RECURRENCE-ID), which neither moving
        # one occurrence nor changing the whole series' time alters — so re-importing updates
        # the same records in place instead of duplicating every past meeting
        key = uid
        if uid in recurring_uids:
            rid = occ.get("RECURRENCE-ID")
            original = _as_utc(occ.decoded("RECURRENCE-ID"), default_tz)[0] if rid else start
            key = occurrence_key(uid, original, default_tz)
        if key in seen:
            continue
        seen.add(key)
        organizer = occ.get("ORGANIZER")
        org_name = (
            organizer.params.get("CN")
            if organizer is not None and hasattr(organizer, "params")
            else None
        )
        title = _text(occ, "SUMMARY") or "(no title)"
        who = _attendees(occ)
        spans = _day_spans(start, end, default_tz) if long_event else [(start, end)]
        for n, (s_at, e_at) in enumerate(spans):
            events.append(
                ImportedEvent(
                    external_key=key if n == 0 else f"{key}#day{n + 1}",
                    series_key=uid if uid in recurring_uids else None,
                    title=title if len(spans) == 1 else f"{title} (day {n + 1} of {len(spans)})",
                    start_at=s_at,
                    end_at=e_at,
                    all_day=all_day,
                    location=_text(occ, "LOCATION"),
                    organizer=str(org_name) if org_name else None,
                    cancelled=cancelled,
                    attendees=who,
                )
            )
    series = [ImportedSeries(uid, t, c) for uid, (t, c) in recurring_uids.items()]
    return events, series
