"""Planning round 5: roll-over keeps routine dates, honest counts, one date grammar, repeats."""

from datetime import date

from ppos.application.ports import TaskQuery
from ppos.bootstrap import Container
from ppos.domain.capture import parse_capture
from ppos.domain.repeat import is_short_routine, occurrence_on_or_after
from ppos.domain.tasks import TaskStatus
from ppos.shared.clock import FixedClock

TUE = date(2026, 11, 24)  # the test clock's "today"
NEXT_MON = date(2026, 11, 30)


def _routine(c: Container, title: str, rule: str, day: date) -> str:
    t = c.tasks.create(title, scheduled_date=day)
    c.tasks.update(t.id, {"recurrence": rule})
    return t.id


def test_occurrence_keeps_the_rules_own_phase() -> None:
    assert occurrence_on_or_after("FREQ=WEEKLY;INTERVAL=1", date(2026, 11, 24), NEXT_MON) == date(
        2026, 12, 1
    )
    assert (
        occurrence_on_or_after("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", date(2026, 11, 25), NEXT_MON)
        == NEXT_MON
    )
    assert occurrence_on_or_after("FREQ=DAILY", date(2026, 11, 24), NEXT_MON) == NEXT_MON
    assert is_short_routine("FREQ=DAILY") and is_short_routine("FREQ=WEEKLY;BYDAY=TH")
    assert not is_short_routine("FREQ=MONTHLY") and not is_short_routine("FREQ=WEEKLY;INTERVAL=2")


def test_roll_over_never_skips_or_shifts_slow_routines(container: Container) -> None:
    c = container
    rent = _routine(c, "Pay rent", "FREQ=MONTHLY;BYMONTHDAY=23", date(2026, 11, 23))
    report = _routine(c, "Monthly report", "FREQ=MONTHLY", date(2026, 11, 23))
    one = _routine(c, "1:1 notes", "FREQ=WEEKLY;INTERVAL=2;BYDAY=TH", date(2026, 11, 26))
    sweep = _routine(c, "Expense sweep", "FREQ=WEEKLY;INTERVAL=2", date(2026, 11, 24))
    weekly = _routine(c, "Weekly gym", "FREQ=WEEKLY", date(2026, 11, 25))
    out = c.weeks.roll_over_week(TUE)
    # slow ones keep their own date (nothing skipped to January, no drift to Monday)
    assert c.tasks.get(rent).scheduled_date == date(2026, 11, 23)
    assert c.tasks.get(report).scheduled_date == date(2026, 11, 23)
    assert c.tasks.get(one).scheduled_date == date(2026, 11, 26)
    assert c.tasks.get(sweep).scheduled_date == date(2026, 11, 24)
    assert sorted(out.kept_routines) == ["1:1 notes", "Expense sweep", "Monthly report", "Pay rent"]
    # a weekly one keeps its weekday (Wednesday), not Monday
    assert c.tasks.get(weekly).scheduled_date == date(2026, 12, 2)
    assert out.moved == 1


def test_roll_over_counts_what_really_moved_and_uses_the_buffered_capacity(
    container: Container,
) -> None:
    c = container
    c.settings_service.update({"default_task_minutes": 240})
    work = c.settings_service.get().work_minutes
    cap = int(work * (1 - c.settings_service.get().buffer_percent / 100))
    stale = [c.tasks.create(f"Stale {i}", scheduled_date=date(2026, 11, 23)) for i in range(3)]
    due_today = c.tasks.create("Due today", scheduled_date=date(2026, 11, 23), due_date=TUE)
    gone = c.tasks.create("Missed", scheduled_date=date(2026, 11, 23), due_date=date(2026, 11, 23))
    out = c.weeks.roll_over_week(TUE)
    assert (out.moved, out.spread, out.held, out.past_due) == (3, 3, 1, 2)
    assert c.tasks.get(due_today.id).scheduled_date == TUE and c.tasks.get(
        gone.id
    ).scheduled_date == date(2026, 11, 23)
    per_day: dict[date, int] = {}
    for t in stale:
        d = c.tasks.get(t.id).scheduled_date
        assert d is not None
        per_day[d] = per_day.get(d, 0) + 240
    assert max(per_day.values()) <= cap


def test_a_day_of_month_repeat_counted_from_completion_waits_for_next_month(
    container: Container, clock: FixedClock
) -> None:
    c = container
    t = c.capture.capture("Water QA every month on the 25th from completion").task
    assert t is not None and t.scheduled_date == date(2026, 11, 25)
    c.tasks.move(t.id, status=TaskStatus.DONE)  # finished a day early (the clock says the 24th)
    nxt = [x for x in c.tasks.find(TaskQuery(limit=100)) if x.title == "Water QA" and x.id != t.id]
    assert [x.scheduled_date for x in nxt] == [date(2026, 12, 25)]


def test_eod_eow_noon_and_every_other_in_capture(container: Container) -> None:
    c = container
    p = parse_capture("Ship it @eod", TUE)
    assert p.due_date == TUE and p.scheduled_date == TUE and p.unparsed == []
    assert parse_capture("Ship it due:eow", TUE).due_date == date(2026, 11, 27)
    assert parse_capture("Ship it due:eow", TUE, last_workday=3).due_date == date(
        2026, 11, 26
    )  # Mon-Thu week
    n = parse_capture("Call @fri @noon", TUE)
    assert n.start_time == "12:00" and n.scheduled_date == date(2026, 11, 27)
    od = parse_capture("Stretch every other day", TUE)
    assert od.recurrence is not None and (od.recurrence.freq, od.recurrence.interval) == (
        "daily",
        2,
    )
    ow = parse_capture("Sync every other friday", TUE)
    assert ow.recurrence is not None and (ow.recurrence.interval, ow.recurrence.weekdays) == (
        2,
        (4,),
    )
    # a repeat that is not understood is flagged, not left unmentioned
    assert parse_capture("Run every last friday", TUE).unparsed == ["every last friday"]
    assert parse_capture("Renew every year", TUE).unparsed == ["every year"]
    assert parse_capture("Check @feb 30", TUE).unparsed == ["@feb 30"]
    assert parse_capture("Review every PR", TUE).unparsed == []
    # the command menu reads the same words
    assert c.capture.parse_when("eod") == (TUE, None)
    assert c.capture.parse_when("noon") == (None, "12:00")
    assert c.capture.parse_when("fri noon") == (date(2026, 11, 27), "12:00")
