"""Meetings, calls, calendar import and time insights."""

from __future__ import annotations

import re
import unicodedata
from collections import defaultdict
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone, tzinfo
from typing import Any

from ppos.application.bases import refuse_stale
from ppos.application.idempotency import Request
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.application.settings import SettingsService
from ppos.application.undo import UndoBin
from ppos.domain.meeting_match import moved_pairs, offered_pairs
from ppos.domain.meetings import (
    Attendance,
    DayTime,
    ImportedEvent,
    ImportedSeries,
    Meeting,
    MeetingKind,
    MeetingSeries,
    Person,
    Recurrence,
    SeriesPlan,
    Topic,
    day_time,
)
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import NotFoundError, ValidationError

IcsParser = Callable[
    [str | bytes, datetime, datetime, tzinfo], tuple[list[ImportedEvent], list[ImportedSeries]]
]


def _norm_name(text: str) -> str:
    plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return " ".join(re.findall(r"[a-z0-9]+", plain.casefold()))


def _attendee_matcher(
    people: list[Person],
) -> Callable[[tuple[tuple[str | None, str | None], ...]], list[str]]:
    """Find the people you already have among a calendar event's attendees, by name or email.

    Only an UNAMBIGUOUS match links: a name (or an email's ``first.last``) that is exactly one
    person's full name, or a lone first name that is exactly one person's first name. Two people
    called Priya, or no one, link nobody. People are never created from a calendar file.
    """
    full: dict[str, list[str]] = defaultdict(list)
    first: dict[str, list[str]] = defaultdict(list)
    lone_first: set[str] = set()  # people stored by a first name alone ("Priya")
    for p in people:
        n = _norm_name(p.name)
        if n:
            full[n].append(p.id)
            first[n.split()[0]].append(p.id)
            if " " not in n:
                lone_first.add(p.id)

    def one(ids: list[str]) -> str | None:
        return ids[0] if len(set(ids)) == 1 else None

    def by_first_name(n: str) -> str | None:
        """A calendar writes full names: "Priya Sharma" is the person stored as "Priya" when
        she is the only Priya in People (nobody else shares the first name, whole or not)."""
        parts = n.split()
        if len(parts) != 2:
            return None
        ids = set(first.get(parts[0], []))
        if len(ids) == 1 and ids <= lone_first:
            return next(iter(ids))
        return None

    def find(name: str | None, email: str | None) -> str | None:
        if name:
            raw = name.strip()
            if "," in raw:  # "Sharma, Priya"
                last, _, given = raw.partition(",")
                raw = f"{given} {last}"
            n = _norm_name(raw)
            if n in full:
                return one(full[n])
            if n and " " not in n and n in first:
                return one(first[n])
            if n:
                return by_first_name(
                    n
                )  # else a name that is no one in People: do not guess from the email
        if email:
            local = _norm_name(email.split("@")[0].replace("_", " ").replace(".", " "))
            if local in full:
                return one(full[local])
            return by_first_name(local)
        return None

    def match(attendees: tuple[tuple[str | None, str | None], ...]) -> list[str]:
        return list(dict.fromkeys(i for n, e in attendees if (i := find(n, e))))

    return match


IMPORT_PAST_DAYS = 30
IMPORT_FUTURE_DAYS = 120


def annotated(m: Meeting, *, with_people: bool = True) -> bool:
    """You wrote something on it, so it is never hidden or deleted, only marked cancelled.

    Occurrences of a series you created get the series' people and topic automatically,
    so for those only what you wrote on the occurrence itself counts (``with_people=False``).
    """
    return bool(
        m.rating is not None
        or m.note.strip()
        or m.status is not None
        or m.attended_minutes is not None
        or m.project_own  # a project given to this one
        or (with_people and (m.topic_id or m.people_ids))
    )


def _carry_over(
    uow: UnitOfWork,
    gone: list[Meeting],
    made: set[str],
    listed: set[str],
    now: datetime,
    tz: tzinfo,
) -> int:
    """A series moved in the calendar, or a single meeting made repeating: its note and the
    project given to it go to the meeting that takes its place, only when that is certain (see
    ``meeting_match``). Only a meeting this import made can take a place: one that was there
    before is its own meeting. Returns the number of notes moved."""
    linked = uow.meetings.with_note()
    held = [m for m in gone if m.id in linked or m.project_own]
    moved = 0
    for uid in {m.external_key.split("|")[0] for m in held if m.external_key}:
        events = uow.meetings.same_event(uid)
        ids = {e.id for e in events}
        ahead = [e for e in events if e.start_at >= now and not e.source_cancelled]
        pairs = moved_pairs(
            [m for m in gone if m.id in ids],
            [e for e in ahead if e.id in made],
            [e for e in ahead if e.id not in made and e.external_key in listed],
            tz,
        )
        for old, new in pairs:
            if old.id in linked and new.id not in linked:
                uow.meetings.move_note(old.id, new.id)
                moved += 1
            if old.project_own:
                _carry_project(uow, old, new, now)
    return moved


def _carry_project(uow: UnitOfWork, old: Meeting, new: Meeting, now: datetime) -> None:
    """A single meeting made repeating gives the project to its new series, so that the later
    days have it too (unless the series already has one); any other gives it to its successor."""
    series = uow.meetings.get_series(new.series_key) if new.series_key else None
    if series and not old.series_key and old.project_id and series.project_id is None:
        series.project_id, series.updated_at = old.project_id, now
        uow.meetings.update_series(series)
    else:
        new.project_id, new.project_own, new.updated_at = old.project_id, True, now
        uow.meetings.update(new)
    # it has moved: the old one is not kept for it
    old.project_id, old.project_own, old.updated_at = None, False, now
    uow.meetings.update(old)


def _offer_notes(
    uow: UnitOfWork, cancelled: set[str], made: set[str], now: datetime, tz: tzinfo
) -> None:
    """Which meetings of this import may take over the note of one it cancelled: the only offers
    there are (see ``meeting_match.offered_pairs``)."""
    linked = uow.meetings.with_note()
    keys = (m.external_key for i in cancelled & linked if (m := uow.meetings.get(i)))
    for uid in {k.split("|")[0] for k in keys if k}:
        events = uow.meetings.same_event(uid)
        pairs = offered_pairs(
            [m for m in events if m.id in cancelled],
            [m for m in events if m.id in made and m.start_at >= now and not m.source_cancelled],
            tz,
        )
        for old, new in pairs:
            if old.id in linked and new.id not in linked:
                uow.meetings.add_offer(new.id, old.id)


@dataclass
class ImportResult:
    events: int
    created: int
    updated: int
    cancelled: int  # removed from your calendar by this import (only when asked)
    series: int
    window_start: datetime
    window_end: datetime
    # Future, untouched meetings from this same file name that the new file no longer
    # lists. They are only removed when the caller confirms (remove_missing=True).
    removable: list[Meeting] = field(default_factory=list)
    marked_cancelled: int = 0  # annotated meetings kept but shown as cancelled


@dataclass
class SeriesOverview:
    series: MeetingSeries
    occurrences_4w: int  # upcoming 4 weeks
    avg_minutes: int
    minutes_per_month: int  # attended, projected from the next 4 weeks
    next_start: datetime | None
    last_start: datetime | None
    topic_name: str | None
    people: list[str] = field(default_factory=list)  # linked to the whole series


@dataclass
class TimeInsights:
    start: date
    end: date
    days: list[DayTime]
    meeting_minutes: int
    work_minutes: int
    available_minutes: int
    meetings_count: int
    calls_count: int
    by_person: list[tuple[str, int, int]]  # name, minutes, count
    by_topic: list[tuple[str, int, int]]
    by_series: list[tuple[str, str, int, int, float | None]]  # key, title, minutes, count, rating
    rated_minutes: int
    avg_rating: float | None
    reconsider: list[dict[str, Any]] = field(default_factory=list)


def _project(uow: UnitOfWork, project_id: str | None) -> str | None:
    if project_id and uow.projects.get(project_id) is None:
        raise NotFoundError("project", project_id)
    return project_id or None


def _noted(request: Request | None) -> dict[str, Any]:
    return dict(request.details) if request else {}


class MeetingService:
    def __init__(
        self,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        settings: SettingsService,
        parser: IcsParser,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._settings = settings
        self._parse = parser
        self.undo_bin = UndoBin()

    # ---------------------------------------------------------------- queries
    def day_bounds(self, start: date, end_inclusive: date) -> tuple[datetime, datetime]:
        tz = self._settings.tz()
        return (
            datetime.combine(start, datetime.min.time(), tzinfo=tz).astimezone(timezone.utc),
            datetime.combine(
                end_inclusive + timedelta(days=1), datetime.min.time(), tzinfo=tz
            ).astimezone(timezone.utc),
        )

    def between(
        self, start: date, end_inclusive: date
    ) -> tuple[list[Meeting], dict[str, MeetingSeries]]:
        a, b = self.day_bounds(start, end_inclusive)
        with self._uow.read() as uow:
            return uow.meetings.find(a, b), uow.meetings.series()

    def day_time(self, day: date) -> DayTime:
        meetings, series = self.between(day, day)
        return day_time(day, meetings, series, self._settings.get())

    def people(self) -> list[Person]:
        with self._uow.read() as uow:
            return uow.people.find()

    def topics(self) -> list[Topic]:
        with self._uow.read() as uow:
            return uow.topics.find()

    def last_import(self) -> dict[str, Any] | None:
        with self._uow.read() as uow:
            return uow.meetings.last_import()

    # ---------------------------------------------------------------- import
    def import_ics(
        self, filename: str, content: str | bytes, remove_missing: bool = False
    ) -> ImportResult:
        """Add and refresh meetings from a calendar file.

        Nothing is ever removed silently: meetings that vanished from the same file
        name are only listed (``removable``) unless ``remove_missing`` is set. Even
        then only future meetings are touched: ones you have not annotated are removed,
        ones with your notes/people/rating are kept and shown as cancelled. Events the
        file marks STATUS:CANCELLED are marked cancelled right away (notes kept), and a
        moved meeting (same UID, new time) is updated in place.
        """
        now = self._clock.now()
        start = now - timedelta(days=IMPORT_PAST_DAYS)
        end = now + timedelta(days=IMPORT_FUTURE_DAYS)
        events, series = self._parse(content, start, end, self._settings.tz())
        created = updated = 0
        made: set[str] = set()
        with self._uow() as uow:
            cancelled_before = uow.meetings.cancelled_ids()
            for s in series:
                uow.meetings.upsert_series(s.series_key, s.title, s.cadence)
            linked = {k: v.people_ids for k, v in uow.meetings.series().items() if v.people_ids}
            match = _attendee_matcher(uow.people.find())
            for ev in events:
                attendees = match(ev.attendees)
                fresh = new_id()
                outcome = uow.meetings.upsert_imported(
                    Meeting(
                        id=fresh,
                        source="ics",
                        external_key=ev.external_key,
                        series_key=ev.series_key,
                        title=ev.title,
                        start_at=ev.start_at,
                        end_at=ev.end_at,
                        all_day=ev.all_day,
                        location=ev.location,
                        organizer=ev.organizer,
                        source_cancelled=ev.cancelled,
                        created_at=now,
                        updated_at=now,
                        people_ids=list(
                            dict.fromkeys([*linked.get(ev.series_key or "", []), *attendees])
                        ),
                    ),
                    import_source=filename,
                )
                if outcome == "created":
                    made.add(fresh)
                if outcome == "updated" and attendees and ev.external_key:
                    uow.meetings.link_attendees(ev.external_key, attendees)
                created += outcome == "created"
                updated += outcome == "updated"
            gone = uow.meetings.missing_from_import(
                filename, {e.external_key for e in events if e.external_key}, now, end
            )
            listed = {e.external_key for e in events if e.external_key}
            carried = _carry_over(uow, gone, made, listed, now, self._settings.tz())
            noted = uow.meetings.with_note()
            keep = [m for m in gone if annotated(m) or m.id in noted]
            hide = [m for m in gone if m not in keep]
            cancelled = marked = 0
            if remove_missing:
                cancelled = uow.meetings.cancel([m.id for m in hide])
                marked = uow.meetings.mark_source_cancelled([m.id for m in keep])
            # kept only for a note that is now deleted for good: nothing left to keep it for
            for m in uow.meetings.noteless_cancelled(filename):
                uow.meetings.unlink_note(m.id)
                if not annotated(m):
                    uow.meetings.cancel([m.id])
            _offer_notes(
                uow,
                uow.meetings.cancelled_ids() - cancelled_before,
                made,
                now,
                self._settings.tz(),
            )
            uow.meetings.record_import(filename, (start, end), len(events), len(series))
            uow.audit.record(
                "calendar",
                "import",
                "import_ics",
                actor="system",
                details={
                    "file": filename,
                    "events": len(events),
                    "created": created,
                    "cancelled": cancelled,
                    "removable": len(gone),
                    "marked_cancelled": marked,
                    "notes_carried": carried,
                },
            )
            uow.commit()
        return ImportResult(
            len(events),
            created,
            updated,
            cancelled,
            len(series),
            start,
            end,
            removable=[] if remove_missing else gone,
            marked_cancelled=marked,
        )

    # ---------------------------------------------------------------- calls / edits
    def log_call(
        self,
        title: str,
        start_at: datetime,
        minutes: int,
        people: list[str] | None = None,
        topic: str | None = None,
        note: str = "",
        rating: int | None = None,
        kind: MeetingKind = MeetingKind.CALL,
        request: Request | None = None,
        project_id: str | None = None,
    ) -> Meeting:
        """``request``: the quick add it comes from, as for tasks."""
        if not 1 <= minutes <= 12 * 60:
            raise ValidationError("duration must be between 1 minute and 12 hours")
        tz = self._settings.tz()  # read before opening a transaction
        if start_at.tzinfo is None:
            start_at = start_at.replace(tzinfo=tz)
        now = self._clock.now()
        with self._uow() as uow:
            person_ids = list(
                dict.fromkeys(uow.people.get_or_create(n).id for n in people or [] if n.strip())
            )
            topic_id = uow.topics.get_or_create(topic).id if topic and topic.strip() else None
            meeting = Meeting(
                id=request.id if request else new_id(),
                source="manual",
                kind=kind,
                title=title or (f"Call with {', '.join(people or [])}" if people else "Call"),
                start_at=start_at.astimezone(timezone.utc),
                end_at=(start_at + timedelta(minutes=minutes)).astimezone(timezone.utc),
                # a call logged for a time that has not come yet is planned, not attended
                status=Attendance.ATTENDED if start_at.astimezone(timezone.utc) <= now else None,
                topic_id=topic_id,
                note=note,
                rating=rating,
                people_ids=person_ids,
                project_id=_project(uow, project_id),
                project_own=bool(project_id),
                created_at=now,
                updated_at=now,
            )
            uow.meetings.add(meeting)
            uow.audit.record(
                "meeting", meeting.id, "log_call", details={"minutes": minutes} | _noted(request)
            )
            uow.commit()
            return meeting

    # ---------------------------------------------------------------- meetings you create
    def default_start(self, day: date) -> str:
        """Start time when none is given: next full hour today, else the working-day start."""
        settings = self._settings.get()
        now = self._clock.now().astimezone(settings.tz)
        if day == now.date():
            return f"{min(now.hour + 1, 23):02d}:00"
        return settings.work_start

    def schedule(
        self,
        title: str,
        day: date,
        start_time: str,
        minutes: int,
        *,
        people: list[str] | None = None,
        topic: str | None = None,
        location: str | None = None,
        note: str = "",
        kind: str = "meeting",
        recurrence: Recurrence | None = None,
        request: Request | None = None,
        project_id: str | None = None,
    ) -> Meeting | MeetingSeries:
        """Add a meeting (or call) to the calendar — once, or as a recurring series. ``request``:
        the quick add it comes from, as for tasks."""
        if not title.strip():
            raise ValidationError("give the meeting a title")
        plan = SeriesPlan(
            recurrence=recurrence or Recurrence("daily", count=1),
            first_day=day,
            start_time=start_time,
            minutes=minutes,
            kind=kind,
            people=tuple(p.strip() for p in people or [] if p.strip()),
            topic=topic.strip() if topic and topic.strip() else None,
            location=location.strip() if location and location.strip() else None,
        )
        if recurrence is None:
            tz = self._settings.tz()
            with self._uow() as uow:
                m = self._occurrence(uow, title, plan, day, None, tz)
                m.id = request.id if request else m.id
                m.note = note
                m.project_id = _project(uow, project_id)
                m.project_own = m.project_id is not None
                uow.meetings.add(m)
                uow.audit.record(
                    "meeting", m.id, "schedule", details={"minutes": minutes} | _noted(request)
                )
                uow.commit()
                return m
        key = f"app:{request.id if request else new_id()}"
        with self._uow() as uow:
            uow.meetings.set_series_plan(key, title.strip(), recurrence.describe(), plan.to_dict())
            created, _ = self._materialise(uow, key, title.strip(), plan, from_day=day)
            if plan.topic or project_id:
                s = uow.meetings.get_series(key)
                assert s is not None
                if plan.topic:
                    s.topic_id = uow.topics.get_or_create(plan.topic).id
                s.project_id = _project(uow, project_id)
                uow.meetings.update_series(s)
            uow.audit.record(
                "meeting_series",
                key,
                "create",
                details={"cadence": recurrence.describe(), "occurrences": created}
                | _noted(request),
            )
            uow.commit()
            series = uow.meetings.get_series(key)
            assert series is not None
            return series

    def edit_series(self, key: str, changes: Mapping[str, Any]) -> MeetingSeries:
        """Change a series you created. Past occurrences stay as they happened; future ones
        are regenerated, keeping what you set on individual occurrences (skips, notes)."""
        allowed = {
            "title",
            "start_time",
            "minutes",
            "recurrence",
            "people",
            "topic",
            "location",
            "kind",
            "project_id",
        }
        unknown = set(changes) - allowed
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        today = self._clock.today()
        with self._uow() as uow:
            s, plan = self._app_series(uow, key)
            values = plan.to_dict()
            for k in ("start_time", "minutes", "location", "kind", "topic"):
                if k in changes:
                    values[k] = changes[k]
            if "people" in changes:
                values["people"] = [p for p in changes["people"] if p.strip()]
            if "recurrence" in changes:
                r = changes["recurrence"]
                values["recurrence"] = (
                    r if isinstance(r, Recurrence) else Recurrence.from_dict(r)
                ).to_dict()
            new_plan = SeriesPlan.from_dict(values)
            title = str(changes.get("title") or s.title).strip()
            uow.meetings.set_series_plan(
                key, title, new_plan.recurrence.describe(), new_plan.to_dict()
            )
            if "topic" in changes:
                s = uow.meetings.get_series(key) or s
                s.topic_id = uow.topics.get_or_create(new_plan.topic).id if new_plan.topic else None
                uow.meetings.update_series(s)
            if "project_id" in changes:
                s = uow.meetings.get_series(key) or s
                s.project_id = _project(uow, changes["project_id"])
                uow.meetings.update_series(s)
            _, kept = self._materialise(
                uow,
                key,
                title,
                new_plan,
                from_day=today,
                replace_future=True,
                replace_people="people" in changes,
            )
            uow.audit.record(
                "meeting_series", key, "edit", details={k: str(v) for k, v in changes.items()}
            )
            uow.commit()
            out = uow.meetings.get_series(key)
            assert out is not None
            out.kept = kept
            return out

    def end_series(self, key: str) -> tuple[int, int]:
        """Stop a series you created. Returns (removed, kept).

        Future occurrences are removed, except ones with your notes, people or a rating:
        those stay as one-off meetings. History is kept.
        """
        today, now = self._clock.today(), self._clock.now()
        with self._uow() as uow:
            s, plan = self._app_series(uow, key)
            occurrences = [m for m in uow.meetings.occurrences(key) if not m.cancelled]
            past = [m for m in occurrences if m.start_at < now]
            future = [m for m in occurrences if m.start_at >= now]
            noted = uow.meetings.with_note()
            kept = [m for m in future if annotated(m, with_people=False) or m.id in noted]
            for m in future:
                if m not in kept:
                    uow.meetings.delete(m.id)  # an unannotated future occurrence is just a slot
            removed = len(future) - len(kept)
            if past or kept:
                r = plan.recurrence
                ended = Recurrence(r.freq, r.interval, r.weekdays, until=today - timedelta(days=1))
                new_plan = SeriesPlan.from_dict(plan.to_dict() | {"recurrence": ended.to_dict()})
                uow.meetings.set_series_plan(key, s.title, ended.describe(), new_plan.to_dict())
            else:
                uow.meetings.delete_series(key)
            uow.audit.record(
                "meeting_series", key, "end", details={"removed": removed, "kept": len(kept)}
            )
            uow.commit()
            return removed, len(kept)

    def top_up_series(self) -> int:
        """Keep open-ended series you created filled up to the planning horizon."""
        added = 0
        with self._uow() as uow:
            for key, s in uow.meetings.series().items():
                if s.source != "app" or not s.plan:
                    continue
                plan = SeriesPlan.from_dict(s.plan)
                existing = uow.meetings.occurrences(key)
                start = (
                    (
                        existing[-1].start_at.astimezone(self._settings.tz()).date()
                        + timedelta(days=1)
                    )
                    if existing
                    else plan.first_day
                )
                added += self._materialise(uow, key, s.title, plan, from_day=start)[0]
            if added:
                uow.commit()
        return added

    def _app_series(self, uow: UnitOfWork, key: str) -> tuple[MeetingSeries, SeriesPlan]:
        s = uow.meetings.get_series(key)
        if s is None:
            raise NotFoundError("meeting series", key)
        if s.source != "app" or not s.plan:
            raise ValidationError("imported series are read-only; change them in your calendar")
        return s, SeriesPlan.from_dict(s.plan)

    def _occurrence(
        self, uow: UnitOfWork, title: str, plan: SeriesPlan, day: date, key: str | None, tz: tzinfo
    ) -> Meeting:
        hh, mm = (int(x) for x in plan.start_time.split(":"))
        start = datetime(day.year, day.month, day.day, hh, mm, tzinfo=tz).astimezone(timezone.utc)
        now = self._clock.now()
        return Meeting(
            id=new_id(),
            source="manual",
            kind=MeetingKind(plan.kind),
            title=title,
            start_at=start,
            end_at=start + timedelta(minutes=plan.minutes),
            external_key=f"{key}:{day.isoformat()}" if key else None,
            series_key=key,
            location=plan.location,
            topic_id=uow.topics.get_or_create(plan.topic).id if plan.topic else None,
            people_ids=[uow.people.get_or_create(n).id for n in plan.people],
            created_at=now,
            updated_at=now,
        )

    def _materialise(
        self,
        uow: UnitOfWork,
        key: str,
        title: str,
        plan: SeriesPlan,
        from_day: date,
        replace_future: bool = False,
        replace_people: bool = False,
    ) -> tuple[int, int]:
        """(occurrences the plan has from ``from_day``, meetings kept on a day it no longer has)."""
        tz = self._settings.tz()
        horizon = self._clock.today() + timedelta(days=IMPORT_FUTURE_DAYS)
        existing: dict[str, Meeting] = {}
        if replace_future:
            for m in uow.meetings.occurrences(key):
                if m.start_at.astimezone(tz).date() >= from_day and m.external_key:
                    existing[m.external_key.rsplit(":", 1)[-1]] = m
        days = [d for d in plan.recurrence.days(plan.first_day, horizon) if d >= from_day]
        for d in days:
            m = self._occurrence(uow, title, plan, d, key, tz)
            old = existing.pop(d.isoformat(), None)
            if old is None:
                uow.meetings.add(m)
                continue
            # the same occurrence on the same date keeps its id (links, notes, attendance, rating)
            # and only takes the series' new time, length and details
            old.title, old.kind, old.location = m.title, m.kind, m.location
            old.start_at, old.end_at, old.topic_id = m.start_at, m.end_at, m.topic_id
            if replace_people:
                old.people_ids = m.people_ids
            old.updated_at = m.updated_at
            uow.meetings.update(old)
        noted = uow.meetings.with_note()
        kept = 0
        for gone in existing.values():  # dates the new pattern no longer has
            # what you wrote on it, or its note, is never thrown away
            if gone.id in noted or annotated(gone, with_people=False):
                kept += not gone.cancelled
            else:
                uow.meetings.delete(gone.id)
        return len(days), kept

    def get(self, meeting_id: str) -> tuple[Meeting, dict[str, MeetingSeries]]:
        with self._uow.read() as uow:
            m = self._require(uow, meeting_id)
            return m, uow.meetings.series()

    def update(
        self,
        meeting_id: str,
        changes: Mapping[str, Any],
        base: Mapping[str, Any] | None = None,
    ) -> Meeting:
        allowed = {
            "status",
            "attended_minutes",
            "rating",
            "note",
            "topic",
            "people",
            "title",
            "start_at",
            "minutes",
            "kind",
            "project_id",
        }
        unknown = set(changes) - allowed
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        tz = self._settings.tz()
        with self._uow() as uow:
            m = self._require(uow, meeting_id)
            # the small box is typed into: never over a text the writer has not seen
            refuse_stale(uow, f"meeting:{m.id}", base, changes, {"note": m.note})
            imported_only = {"title", "start_at", "minutes"} & set(changes)
            if imported_only and m.source != "manual":
                raise ValidationError(
                    "imported meetings are read-only; change them in your calendar"
                )
            for key, value in changes.items():
                if key == "status":
                    m.status = Attendance(value) if value else None
                elif key == "topic":
                    m.topic_id = uow.topics.get_or_create(value).id if value else None
                elif key == "people":
                    m.people_ids = list(
                        dict.fromkeys(uow.people.get_or_create(n).id for n in value if n.strip())
                    )
                elif key == "kind":
                    m.kind = MeetingKind(value)
                elif key == "project_id":
                    s = uow.meetings.get_series(m.series_key) if m.series_key else None
                    m.project_id = _project(uow, value)
                    # the series' own project again: it follows the series again
                    m.project_own = s is None or m.project_id != s.project_id
                    if s is None and m.project_id is None:
                        m.project_own = False
                elif key == "start_at":
                    duration = m.end_at - m.start_at
                    start = value if value.tzinfo else value.replace(tzinfo=tz)
                    m.start_at = start.astimezone(timezone.utc)
                    m.end_at = m.start_at + duration
                elif key == "minutes":
                    m.end_at = m.start_at + timedelta(minutes=int(value))
                else:
                    setattr(m, key, value)
            m.updated_at = self._clock.now()
            Meeting.__post_init__(m)
            uow.meetings.update(m)
            uow.audit.record(
                "meeting", m.id, "update", details={k: str(v) for k, v in changes.items()}
            )
            uow.commit()
            return m

    def delete(self, meeting_id: str) -> None:
        with self._uow() as uow:
            m = self._require(uow, meeting_id)
            if m.source != "manual":
                raise ValidationError(
                    "imported meetings can't be deleted; mark them as skipped instead"
                )
            # hidden, not erased: Undo brings back this very record (notes, people, status)
            m.cancelled, m.updated_at = True, self._clock.now()
            uow.meetings.update(m)
            uow.audit.record("meeting", meeting_id, "delete")
            uow.commit()

    def restore(self, meeting_id: str) -> None:
        """Bring back a meeting deleted with ``delete`` (undo)."""
        with self._uow() as uow:
            m = self._require(uow, meeting_id)
            if m.source != "manual":
                raise ValidationError("only meetings you added can be restored")
            uow.meetings.restore(meeting_id)
            uow.audit.record("meeting", meeting_id, "restore")
            uow.commit()

    def series_of(self, key: str) -> MeetingSeries:
        with self._uow.read() as uow:
            s = uow.meetings.get_series(key)
        if s is None:
            raise NotFoundError("meeting series", key)
        return s

    def update_series(
        self, key: str, changes: Mapping[str, Any], base: Mapping[str, Any] | None = None
    ) -> MeetingSeries:
        allowed = {"default_status", "rating", "topic", "notes", "people", "project_id"}
        unknown = set(changes) - allowed
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        with self._uow() as uow:
            s = uow.meetings.get_series(key)
            if s is None:
                raise NotFoundError("meeting series", key)
            topic = next((t.name for t in uow.topics.find() if t.id == s.topic_id), None)
            now = {**vars(s), "topic": topic, "people": s.people_ids}
            refuse_stale(uow, f"series:{key}", base, changes, now)
            for k, v in changes.items():
                if k == "default_status":
                    if v not in ("attending", "skipped"):
                        raise ValidationError("default_status must be attending or skipped")
                    s.default_status = v
                elif k == "rating":
                    if v is not None and not 1 <= int(v) <= 5:
                        raise ValidationError("rating must be 1–5")
                    s.rating = v
                elif k == "topic":
                    s.topic_id = uow.topics.get_or_create(v).id if v else None
                elif k == "project_id":
                    s.project_id = _project(uow, v)  # occurrences not changed themselves follow
                elif k == "people":
                    # a recurring 1:1 with Priya: every occurrence (past and future, and the
                    # ones a later import adds) is with her; people added one by one stay
                    s.people_ids = list(
                        dict.fromkeys(
                            uow.people.get_or_create(n.strip()).id for n in v if n.strip()
                        )
                    )
                    for m in uow.meetings.occurrences(key):
                        merged = list(dict.fromkeys([*m.people_ids, *s.people_ids]))
                        if merged != m.people_ids:
                            uow.meetings.set_people(m.id, merged)
                else:
                    s.notes = v
            s.updated_at = self._clock.now()
            uow.meetings.update_series(s)
            uow.audit.record(
                "meeting_series", key, "update", details={k: str(v) for k, v in changes.items()}
            )
            uow.commit()
            return s

    def forget_person(self, person_id: str) -> str:
        """Delete a person (their profile and meeting links with them). The token undoes it:
        the same person, talking points and meeting/series links come back."""
        with self._uow() as uow:
            snap = uow.people.snapshot(person_id)
            if snap is None:
                raise NotFoundError("person", person_id)
            uow.people.delete(person_id)
            uow.audit.record("person", person_id, "forget")
            uow.commit()
        return self.undo_bin.put(snap)

    def undo_forget_person(self, token: str) -> tuple[Person, list[str]]:
        snap = self.undo_bin.take(token)
        with self._uow() as uow:
            skipped = uow.people.reinstate(snap)
            uow.audit.record("person", snap["id"], "restore")
            person = uow.people.get(snap["id"])
            uow.commit()
        if person is None:
            raise NotFoundError("person", snap["id"])
        return person, skipped

    # ---------------------------------------------------------------- overviews
    def series_overview(self) -> list[SeriesOverview]:
        today = self._clock.today()
        meetings, series = self.between(today - timedelta(days=28), today + timedelta(days=27))
        topics = {t.id: t.name for t in self.topics()}
        names = {p.id: p.name for p in self.people()}
        now = self._clock.now()
        grouped: dict[str, list[Meeting]] = defaultdict(list)
        for m in meetings:
            if m.series_key:
                grouped[m.series_key].append(m)
        out: list[SeriesOverview] = []
        for key, s in series.items():
            ms = grouped.get(key, [])
            upcoming = [m for m in ms if m.start_at >= now]
            past = [m for m in ms if m.start_at < now]
            basis = upcoming or past
            avg = int(sum(m.duration_minutes for m in basis) / len(basis)) if basis else 0
            attended = sum(m.counted_minutes(s) for m in basis)
            per_month = int(attended * (30 / 28))
            out.append(
                SeriesOverview(
                    series=s,
                    occurrences_4w=len(upcoming),
                    avg_minutes=avg,
                    minutes_per_month=per_month,
                    next_start=upcoming[0].start_at if upcoming else None,
                    last_start=past[-1].start_at if past else None,
                    topic_name=topics.get(s.topic_id) if s.topic_id else None,
                    people=[names[i] for i in s.people_ids if i in names],
                )
            )
        out.sort(key=lambda o: (-o.minutes_per_month, o.series.title.lower()))
        return out

    def insights(self, start: date, end_inclusive: date) -> TimeInsights:
        if end_inclusive < start or (end_inclusive - start).days > 366:
            raise ValidationError("choose a range of up to one year")
        settings = self._settings.get()
        meetings, series = self.between(start, end_inclusive)
        people = {p.id: p.name for p in self.people()}
        topics = {t.id: t.name for t in self.topics()}
        days = [
            day_time(start + timedelta(days=i), meetings, series, settings)
            for i in range((end_inclusive - start).days + 1)
        ]

        by_person: dict[str, list[int]] = defaultdict(lambda: [0, 0])
        by_topic: dict[str, list[int]] = defaultdict(lambda: [0, 0])
        by_series: dict[str, list[Any]] = {}
        rated_minutes = 0
        rating_weight = 0.0
        meetings_count = calls_count = 0
        for m in meetings:
            s = series.get(m.series_key) if m.series_key else None
            minutes = m.counted_minutes(s)
            if minutes == 0:
                continue
            if m.kind == MeetingKind.CALL:
                calls_count += 1
            else:
                meetings_count += 1
            for pid in m.people_ids:
                by_person[people.get(pid, "Unknown")][0] += minutes
                by_person[people.get(pid, "Unknown")][1] += 1
            topic_id = m.topic_id or (s.topic_id if s else None)
            topic = topics.get(topic_id, "Unassigned") if topic_id else "Unassigned"
            by_topic[topic][0] += minutes
            by_topic[topic][1] += 1
            if s:
                entry = by_series.setdefault(s.series_key, [s.title, 0, 0, s.rating])
                entry[1] += minutes
                entry[2] += 1
            rating = m.rating if m.rating is not None else (s.rating if s else None)
            if rating is not None:
                rated_minutes += minutes
                rating_weight += rating * minutes

        reconsider = [
            {
                "series_key": k,
                "title": v[0],
                "minutes": v[1],
                "rating": v[3],
                "suggestion": "Decline or make async"
                if (v[3] or 3) <= 2
                else "Shorten or reduce frequency",
            }
            for k, v in by_series.items()
            if v[1] >= 60 and (v[3] is not None and v[3] <= 2)
        ]
        reconsider.sort(key=lambda r: -int(r["minutes"]))
        return TimeInsights(
            start=start,
            end=end_inclusive,
            days=days,
            meeting_minutes=sum(d.meeting_minutes_total for d in days),
            work_minutes=sum(d.work_minutes for d in days),
            available_minutes=sum(d.available_minutes for d in days),
            meetings_count=meetings_count,
            calls_count=calls_count,
            by_person=sorted(((k, v[0], v[1]) for k, v in by_person.items()), key=lambda x: -x[1]),
            by_topic=sorted(((k, v[0], v[1]) for k, v in by_topic.items()), key=lambda x: -x[1]),
            by_series=sorted(
                ((k, v[0], v[1], v[2], v[3]) for k, v in by_series.items()), key=lambda x: -x[2]
            ),
            rated_minutes=rated_minutes,
            avg_rating=round(rating_weight / rated_minutes, 2) if rated_minutes else None,
            reconsider=reconsider,
        )

    @staticmethod
    def _require(uow: UnitOfWork, meeting_id: str) -> Meeting:
        m = uow.meetings.get(meeting_id)
        if m is None:
            raise NotFoundError("meeting", meeting_id)
        return m
