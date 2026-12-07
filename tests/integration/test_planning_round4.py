"""Planning round 4: repeat start day, capture preview day, smarter week roll-over, repeat rules."""

from datetime import date

import pytest

from ppos.bootstrap import Container
from ppos.domain.repeat import describe_rule, first_on_or_after, next_after, normalize_rule
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ValidationError

TUE = date(2026, 11, 24)  # the test clock's "today"


def test_a_repeat_without_a_day_starts_on_its_first_allowed_day(container: Container) -> None:
    c = container
    mon = c.capture.capture("Gym every monday")
    assert mon.task is not None and mon.task.scheduled_date == date(2026, 11, 30)
    wk = c.capture.capture("Standup notes every weekday")
    assert wk.task is not None and wk.task.scheduled_date == TUE
    daily = c.capture.capture("Water plants every day")
    assert daily.task is not None and daily.task.scheduled_date == TUE


def test_the_preview_shows_the_day_the_save_uses(container: Container) -> None:
    c = container
    for text in ("Gym every monday", "Expense report every month ~15m", "Call @9am", "Plain task"):
        parsed, _ = c.capture.preview(text)
        saved = c.capture.capture(text).task
        assert saved is not None and parsed.scheduled_date == saved.scheduled_date
    assert c.capture.preview("Plain task")[0].scheduled_date is None


def test_monthday_repeat_rules(container: Container) -> None:
    c = container
    parsed, _ = c.capture.preview("Pay rent every month on the 1st")
    assert parsed.title == "Pay rent" and parsed.unparsed == []
    assert parsed.recurrence is not None and parsed.recurrence.month_day == 1
    assert parsed.scheduled_date == date(2026, 12, 1)
    saved = c.capture.capture("Invoice monthly on the 15th").task
    assert saved is not None and saved.recurrence == "FREQ=MONTHLY;BYMONTHDAY=15"
    assert saved.scheduled_date == date(2026, 12, 15)
    # an "on the Nth" that no repeat uses is flagged, not ignored
    assert c.capture.preview("Pay on the 5th")[0].unparsed == ["on the 5th"]
    assert describe_rule("FREQ=MONTHLY;BYMONTHDAY=22") == "Monthly on the 22nd"
    assert next_after("FREQ=MONTHLY;BYMONTHDAY=15", date(2026, 12, 15)) == date(2027, 1, 15)
    assert next_after("FREQ=MONTHLY;BYMONTHDAY=31", date(2026, 1, 31)) == date(2026, 2, 28)
    assert first_on_or_after("FREQ=MONTHLY;BYMONTHDAY=1", date(2026, 11, 24)) == date(2026, 12, 1)
    assert normalize_rule("freq=monthly;bymonthday=3") == "FREQ=MONTHLY;BYMONTHDAY=3"
    with pytest.raises(ValidationError):
        normalize_rule("FREQ=WEEKLY;BYMONTHDAY=3")
    with pytest.raises(ValidationError):
        normalize_rule("FREQ=MONTHLY;BYMONTHDAY=40")


def test_eod_and_eow_in_the_command_menu_grammar(container: Container) -> None:
    c = container
    assert c.capture.parse_when("eod") == (TUE, None)
    assert c.capture.parse_when("EOW") == (date(2026, 11, 27), None)
    c.settings_service.update({"work_end": "18:30", "workdays": [0, 1, 2, 3]})
    assert c.capture.parse_when("end of day") == (TUE, None)  # never a time block
    assert c.capture.parse_when("eow") == (date(2026, 11, 26), None)


def test_roll_over_sends_routines_to_their_next_occurrence(container: Container) -> None:
    c = container
    r = c.tasks.create("Inbox", scheduled_date=date(2026, 11, 25))
    c.tasks.update(r.id, {"recurrence": "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"})
    out = c.weeks.roll_over_week(TUE)
    assert out.moved == 1
    assert c.tasks.get(r.id).scheduled_date == date(2026, 11, 30)  # Monday, not Wednesday


def test_roll_over_spreads_overdue_work_and_flags_past_due(
    container: Container, clock: FixedClock
) -> None:
    c = container
    c.settings_service.update({"default_task_minutes": 240})
    stale = [c.tasks.create(f"Stale {i}", scheduled_date=date(2026, 11, 23)) for i in range(4)]
    # all four are overdue on Tuesday (Mon 23rd < today); 4h tasks, 9h day: two fit per day
    due = c.tasks.create("Deadline", scheduled_date=date(2026, 11, 23), due_date=date(2026, 11, 24))
    out = c.weeks.roll_over_week(TUE)
    days = sorted(c.tasks.get(t.id).scheduled_date for t in stale)  # type: ignore[type-var]
    assert len(set(days)) >= 2 and days[0] == date(2026, 11, 30)
    assert out.spread == 4  # the deadline task stays on its due day, it is not spread
    # due today (still ahead): it is placed on its due day, not next week
    assert out.past_due == 1 and out.held == 1 and c.tasks.get(due.id).scheduled_date == TUE
    assert out.moved == 4


def test_roll_over_leaves_a_task_that_is_already_past_due_where_it_is(
    container: Container,
) -> None:
    c = container
    gone = c.tasks.create("Missed", scheduled_date=date(2026, 11, 23), due_date=date(2026, 11, 23))
    ok = c.tasks.create("Fine", scheduled_date=date(2026, 11, 25))
    out = c.weeks.roll_over_week(TUE)
    assert out.past_due == 1 and out.moved == 1
    assert c.tasks.get(gone.id).scheduled_date == date(2026, 11, 23)
    assert c.tasks.get(ok.id).scheduled_date == date(2026, 12, 2)
