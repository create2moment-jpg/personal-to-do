"""Domain → response model conversion that needs lookups (people, topics, series)."""

from __future__ import annotations

from datetime import date

from ppos.bootstrap import Container
from ppos.domain.meetings import DayTime, Meeting, MeetingSeries, SeriesPlan
from ppos_api.schemas import DayTimeOut, MeetingOut, OldNoteOut


class MeetingSerializer:
    def __init__(self, c: Container) -> None:
        self.people = {p.id: p.name for p in c.meetings.people()}
        self.topics = {t.id: t.name for t in c.meetings.topics()}
        self.now = c.clock.now()
        self.noted = c.meeting_notes.noted()
        self.offers = c.meeting_notes.offers()

    def _off_pattern(self, m: Meeting, s: MeetingSeries | None) -> bool:
        """A coming meeting of your own series on a day the series does not have (any more)."""
        if (
            s is None
            or s.source != "app"
            or not s.plan
            or not m.external_key
            or m.end_at < self.now
        ):
            return False
        try:
            day = date.fromisoformat(m.external_key.rsplit(":", 1)[-1])
        except ValueError:
            return False
        plan = SeriesPlan.from_dict(s.plan)
        return day not in plan.recurrence.days(plan.first_day, day)

    def __call__(self, m: Meeting, series: dict[str, MeetingSeries]) -> MeetingOut:
        s = series.get(m.series_key) if m.series_key else None
        topic_id = m.topic_id or (s.topic_id if s else None)
        return MeetingOut(
            id=m.id,
            source=m.source,
            kind=m.kind,
            title=m.title,
            start_at=m.start_at,
            end_at=m.end_at,
            all_day=m.all_day,
            location=m.location,
            organizer=m.organizer,
            series_key=m.series_key,
            status=m.status,
            effective_status=m.effective_status(s),
            counted_minutes=m.counted_minutes(s),
            duration_minutes=m.duration_minutes,
            attended_minutes=m.attended_minutes,
            rating=m.rating,
            note=m.note,
            topic=self.topics.get(topic_id) if topic_id else None,
            people=[self.people[p] for p in m.people_ids if p in self.people],
            project_id=m.project_id,
            series_default_status=s.default_status if s else None,
            cadence=s.cadence if s else None,
            source_cancelled=m.source_cancelled,
            upcoming=m.start_at > self.now and m.status is None,
            note_id=self.noted.get(m.id),
            note_from=OldNoteOut.model_validate(old) if (old := self.offers.get(m.id)) else None,
            off_pattern=self._off_pattern(m, s),
        )


def day_time_out(d: DayTime) -> DayTimeOut:
    return DayTimeOut(
        day=d.day,
        work_minutes=d.work_minutes,
        meeting_minutes=d.meeting_minutes,
        meeting_minutes_total=d.meeting_minutes_total,
        available_minutes=d.available_minutes,
        capacity_minutes=d.capacity_minutes,
    )
