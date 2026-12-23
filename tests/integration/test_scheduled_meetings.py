from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container, build_container
from ppos.domain.meetings import Meeting, MeetingSeries, Recurrence
from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ValidationError

TUE = date(2026, 11, 24)  # the test clock's day (09:00 UTC = 10:00 Berlin)


def test_recurrence_rules() -> None:
    weekly = Recurrence("weekly", weekdays=(1, 3))
    assert weekly.describe() == "Weekly on Tue, Thu"
    assert weekly.days(TUE, TUE + timedelta(days=9)) == [
        TUE, TUE + timedelta(days=2), TUE + timedelta(days=7), TUE + timedelta(days=9)
    ]  # fmt: skip
    assert Recurrence("weekly", weekdays=(0, 1, 2, 3, 4)).describe() == "Every weekday"
    assert Recurrence("weekly", 2).describe() == "Every 2 weeks"
    assert len(Recurrence("daily", count=3).days(TUE, TUE + timedelta(days=30))) == 3
    assert Recurrence("monthly", until=date(2027, 2, 1)).days(TUE, date(2028, 1, 1))[-1] == date(
        2027, 1, 24
    )
    with pytest.raises(ValidationError):
        Recurrence("daily", weekdays=(1,))
    with pytest.raises(ValidationError):
        Recurrence("weekly", until=TUE, count=2)


def test_one_off_meeting_with_custom_duration(container: Container) -> None:
    m = container.meetings.schedule(
        "Architecture review", TUE + timedelta(days=1), "14:15", 50, people=["Priya"], topic="ADR"
    )
    assert isinstance(m, Meeting) and m.duration_minutes == 50 and m.source == "manual"
    assert m.start_at.hour == 13 and m.start_at.minute == 15  # 14:15 Berlin = 13:15 UTC
    day = container.meetings.day_time(TUE + timedelta(days=1))
    assert day.meeting_minutes == 50


def test_recurring_series_lifecycle(container: Container, clock: FixedClock) -> None:
    c = container
    s = c.meetings.schedule(
        "Team stand-up", TUE, "09:30", 15, people=["Ana", "Ben"], topic="Team",
        recurrence=Recurrence("weekly", weekdays=(0, 1, 2, 3, 4)),
    )  # fmt: skip
    assert isinstance(s, MeetingSeries) and s.cadence == "Every weekday" and s.source == "app"
    week, _ = c.meetings.between(TUE, TUE + timedelta(days=6))
    standups = [m for m in week if m.series_key == s.series_key]
    assert len(standups) == 5  # Tue–Fri and next Monday
    assert all(m.duration_minutes == 15 and len(m.people_ids) == 2 for m in standups)
    overview = {o.series.series_key: o for o in c.meetings.series_overview()}
    assert overview[s.series_key].series.plan and overview[s.series_key].topic_name == "Team"

    # skip one future occurrence, then change the series: the skip survives
    thu = next(m for m in standups if m.start_at.date() == TUE + timedelta(days=2))
    c.meetings.update(thu.id, {"status": "skipped", "note": "offsite"})
    c.meetings.edit_series(s.series_key, {"minutes": 20, "start_time": "09:45"})
    week, _ = c.meetings.between(TUE, TUE + timedelta(days=6))
    standups = [m for m in week if m.series_key == s.series_key]
    future = [m for m in standups if m.start_at.date() > TUE]
    assert all(m.duration_minutes == 20 for m in future)
    thu2 = next(m for m in standups if m.start_at.date() == TUE + timedelta(days=2))
    assert thu2.status is not None and thu2.status.value == "skipped" and thu2.note == "offsite"

    # deleting one occurrence cancels it and regeneration keeps it away
    fri = next(m for m in standups if m.start_at.date() == TUE + timedelta(days=3))
    c.meetings.delete(fri.id)
    c.meetings.edit_series(s.series_key, {"title": "Daily stand-up"})
    with c.uow() as uow:
        fri2 = next(
            m
            for m in uow.meetings.occurrences(s.series_key)
            if m.start_at.date() == fri.start_at.date()
        )
    assert fri2.cancelled and fri2.title == "Daily stand-up"
    assert fri.start_at.date() not in {
        m.start_at.date() for m in c.meetings.between(TUE, TUE + timedelta(days=6))[0]
        if m.series_key == s.series_key
    }  # fmt: skip

    # end the series a week later: history kept, future removed
    clock.advance(days=7)
    removed, _kept = c.meetings.end_series(s.series_key)
    assert removed > 0
    left = c.meetings.between(TUE, TUE + timedelta(days=60))[0]
    keyed = [m for m in left if m.series_key == s.series_key]
    assert keyed and all(m.start_at < clock.now() for m in keyed)
    assert "until" in (c.meetings.series_overview()[0].series.cadence or "")


def test_open_ended_series_is_topped_up_on_start(settings: Settings, clock: FixedClock) -> None:
    c = build_container(settings, clock)
    s = c.meetings.schedule("1:1", TUE, "15:00", 30, recurrence=Recurrence("weekly", 2))
    assert isinstance(s, MeetingSeries)
    clock.advance(days=60)
    c2 = build_container(settings, clock)  # app restart two months later
    far = clock.today() + timedelta(days=100)
    ms = [m for m in c2.meetings.between(far, far + timedelta(days=14))[0] if m.series_key]
    assert len(ms) == 1


def test_imported_series_cannot_be_edited(container: Container) -> None:
    with container.uow() as uow:
        uow.meetings.upsert_series("ics:abc", "Imported", "Weekly")
        uow.commit()
    with pytest.raises(ValidationError, match="read-only"):
        container.meetings.edit_series("ics:abc", {"minutes": 10})


def test_schedule_api(client: TestClient) -> None:
    r = client.post(
        "/api/meetings/schedule",
        json={"title": "Design sync", "day": "2026-11-26", "start_time": "11:10", "minutes": 25},
    )
    assert r.status_code == 201 and r.json()["meeting"]["title"] == "Design sync"
    r = client.post(
        "/api/meetings/schedule",
        json={
            "title": "Planning",
            "day": "2026-11-30",
            "start_time": "10:00",
            "minutes": 90,
            "recurrence": {"freq": "weekly", "interval": 2, "weekdays": [0], "count": 4},
        },
    )
    key = r.json()["series_key"]
    assert r.status_code == 201 and r.json()["cadence"] == "Every 2 weeks on Mon, 4 times"
    series = {s["series_key"]: s for s in client.get("/api/meeting-series").json()}
    assert series[key]["source"] == "app" and series[key]["plan"]["minutes"] == 90
    r = client.patch(f"/api/meeting-series/{key}/plan", json={"minutes": 60})
    assert r.status_code == 200
    ms = client.get("/api/meetings", params={"start": "2026-11-30", "end": "2027-02-01"}).json()
    planning = [m for m in ms if m["series_key"] == key]
    assert len(planning) == 4 and {m["duration_minutes"] for m in planning} == {60}
    assert client.delete(f"/api/meeting-series/{key}").json()["removed"] == 4
    bad = client.post(
        "/api/meetings/schedule",
        json={"title": "x", "day": "2026-11-26", "start_time": "25:00", "minutes": 5},
    )
    assert bad.status_code == 422


def test_quick_capture_meetings(client: TestClient) -> None:
    pv = client.post("/api/capture/preview", json={"text": "meeting: Design sync"}).json()
    assert (
        pv["kind"] == "meeting" and pv["start_time"] == "11:00"
    )  # next full hour (10:00 Berlin now)
    assert pv["estimate_minutes"] == 30 and pv["scheduled_date"] == "2026-11-24"
    pv = client.post(
        "/api/capture/preview", json={"text": "meeting: Stand-up @09:30 ~15m weekdays"}
    ).json()
    assert pv["repeat"] == "Every weekday" and pv["estimate_minutes"] == 15
    one = client.post("/api/capture", json={"text": "meeting: Review @thu @14:00 ~50m"}).json()
    assert one["meeting"]["duration_minutes"] == 50 and one["series"] is None
    rec = client.post(
        "/api/capture", json={"text": "mtg: Stand-up @09:30 ~15m weekdays with Ana #team"}
    ).json()
    assert rec["series"]["cadence"] == "Every weekday" and rec["meeting"] is None
    series = {s["title"]: s for s in client.get("/api/meeting-series").json()}
    assert series["Stand-up"]["plan"]["people"] == ["Ana"] and series["Stand-up"]["topic"] == "team"
    assert client.post("/api/capture", json={"text": "meeting: @mon"}).status_code == 422


def _occ(c: Container, key: str) -> list[Meeting]:
    ms, _ = c.meetings.between(TUE, TUE + timedelta(days=90))
    return [m for m in ms if m.series_key == key]


def test_editing_a_series_time_keeps_occurrence_ids_and_notes(container: Container) -> None:
    """N-12: links to an occurrence survive a change of the series time."""
    c = container
    s = c.meetings.schedule(
        "1:1 Priya", TUE + timedelta(days=7), "15:00", 30, recurrence=Recurrence("weekly")
    )
    assert isinstance(s, MeetingSeries)
    before = _occ(c, s.series_key)
    c.meetings.update(before[2].id, {"note": "bring ADR", "rating": 5})
    c.meetings.edit_series(s.series_key, {"start_time": "16:30"})
    after = _occ(c, s.series_key)
    assert [m.id for m in after] == [m.id for m in before]  # same records, new time
    assert {m.start_at.astimezone().strftime("%M") for m in after} == {"30"}
    assert after[0].start_at != before[0].start_at
    assert after[2].note == "bring ADR" and after[2].rating == 5


def test_a_recurring_one_to_one_can_be_linked_to_a_person(container: Container) -> None:
    """N-6: series-level people apply to every occurrence, so People "Next" works."""
    c = container
    c.meetings.import_ics(
        "w.ics",
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\nBEGIN:VEVENT\nUID:m11@t\n"
        "SUMMARY:1:1 with Priya (manager)\nDTSTART:20261201T130000Z\nDTEND:20261201T133000Z\n"
        "RRULE:FREQ=WEEKLY;COUNT=6\nEND:VEVENT\nEND:VCALENDAR\n",
    )
    assert all(p.person.name != "Priya" for p in c.people.all())
    c.meetings.update_series("m11@t", {"people": ["Priya"]})
    priya = next(p for p in c.people.all() if p.person.name == "Priya")
    assert priya.next_meeting is not None and priya.next_meeting.date() == date(2026, 12, 1)
    assert [o.people for o in c.meetings.series_overview() if o.series.series_key == "m11@t"] == [
        ["Priya"]
    ]
    # a later import adds more occurrences: they are with Priya too
    c.meetings.import_ics(
        "w.ics",
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\nBEGIN:VEVENT\nUID:m11@t\n"
        "SUMMARY:1:1 with Priya (manager)\nDTSTART:20261201T130000Z\nDTEND:20261201T133000Z\n"
        "RRULE:FREQ=WEEKLY;COUNT=9\nEND:VEVENT\nEND:VCALENDAR\n",
    )
    ms, _ = c.meetings.between(date(2026, 12, 1), date(2027, 2, 1))
    assert len(ms) == 9 and all(len(m.people_ids) == 1 for m in ms)


@pytest.mark.parametrize(
    "written",
    [{"note": "prepared"}, {"rating": 4}, {"status": "skipped"}, {"attended_minutes": 10}],
)
def test_a_new_day_for_the_series_keeps_what_was_written(
    container: Container, written: dict
) -> None:
    c = container
    today = c.clock.today()
    s = c.meetings.schedule(
        "Sync", today + timedelta(1), "10:00", 30, recurrence=Recurrence("weekly")
    )
    coming = [m for m in c.meetings.between(today, today + timedelta(30))[0]]
    mine, plain = coming[0], coming[1]
    c.meetings.update(mine.id, written)
    new_day = (today.weekday() + 3) % 7
    out = c.meetings.edit_series(
        s.series_key, {"recurrence": Recurrence("weekly", weekdays=(new_day,))}
    )
    ids = [m.id for m in c.meetings.between(today, today + timedelta(30))[0]]
    assert mine.id in ids and plain.id not in ids
    assert out.kept == 1
    # changed again, it still stays, and is counted
    again = c.meetings.edit_series(s.series_key, {"minutes": 45})
    assert again.kept == 1
