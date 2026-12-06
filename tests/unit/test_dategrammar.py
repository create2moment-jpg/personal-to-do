"""One date grammar for capture, add rows and the command menu."""

from datetime import date

from ppos.domain.capture import parse_capture
from ppos.domain.dategrammar import parse_when

SUN = date(2026, 12, 6)  # a Sunday
TUE = date(2026, 11, 24)


def test_whole_phrases_for_the_command_menu() -> None:
    assert parse_when("dec 15", SUN) == (date(2026, 12, 15), None)
    assert parse_when("15.12", SUN) == (date(2026, 12, 15), None)
    assert parse_when("next mon", SUN) == (date(2026, 12, 7), None)
    assert parse_when("next fri", TUE) == (date(2026, 12, 4), None)  # not this Friday
    assert parse_when("fri", TUE) == (date(2026, 11, 27), None)
    assert parse_when("next week", SUN) == (date(2026, 12, 7), None)
    assert parse_when("in 3 days", SUN) == (date(2026, 12, 9), None)
    assert parse_when("9am", SUN) == (None, "09:00")
    assert parse_when("at 3pm", SUN) == (None, "15:00")
    assert parse_when("2pm fri", SUN) == (date(2026, 12, 11), "14:00")
    assert parse_when("fri at 2pm", SUN) == (date(2026, 12, 11), "14:00")
    assert parse_when("11:00", SUN) == (None, "11:00")


def test_a_phrase_with_anything_left_over_is_not_a_date() -> None:
    assert parse_when("next friday please", SUN) is None
    assert parse_when("someday", SUN) is None
    assert parse_when("", SUN) is None


def test_capture_reads_the_same_phrases() -> None:
    p = parse_capture("Call vendor @tomorrow at 3pm", TUE)
    assert (p.scheduled_date, p.start_time, p.title) == (date(2026, 11, 25), "15:00", "Call vendor")
    p = parse_capture("Plan @next mon", TUE)  # Monday of next week
    assert p.scheduled_date == date(2026, 11, 30) and p.title == "Plan" and not p.unparsed
    assert parse_capture("Plan due:next fri", TUE).due_date == date(2026, 12, 4)


def test_from_completion_is_a_repeat_option_not_title_text() -> None:
    p = parse_capture("Water plants every 2 weeks from completion", TUE)
    assert p.title == "Water plants" and p.from_completion and p.recurrence
    assert p.recurrence.interval == 2 and not p.unparsed
    q = parse_capture("Water plants from completion", TUE)  # no repeat: flagged, kept visible
    assert q.title == "Water plants from completion" and q.unparsed == ["from completion"]
