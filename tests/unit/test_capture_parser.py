from datetime import date

from ppos.domain.capture import CaptureKind, parse_capture
from ppos.domain.tasks import Priority

TUE = date(2026, 11, 24)  # a Tuesday


def test_full_task_grammar() -> None:
    p = parse_capture("Review PR #code !2 ~1h30m @tomorrow due:fri +ml-platform", TUE)
    assert p.kind == CaptureKind.TASK
    assert p.title == "Review PR"
    assert p.tags == ["code"]
    assert p.priority == Priority.P2
    assert p.estimate_minutes == 90
    assert p.scheduled_date == date(2026, 11, 25)
    assert p.due_date == date(2026, 11, 27)
    assert p.project_hint == "ml platform"


def test_weekday_is_always_next_occurrence() -> None:
    assert parse_capture("x @tue", TUE).scheduled_date == date(2026, 12, 1)
    assert parse_capture("x @2026-12-24", TUE).scheduled_date == date(2026, 12, 24)


def test_unrecognised_tokens_stay_in_title() -> None:
    p = parse_capture("email bob@example.com about ~ budget !9 @nowhere", TUE)
    assert p.title == "email bob@example.com about ~ budget !9 @nowhere"
    assert p.scheduled_date is None


def test_idea_prefix_keeps_text_verbatim() -> None:
    p = parse_capture("idea: cache embeddings per chunk ~30m #rag", TUE)
    assert p.kind == CaptureKind.IDEA
    assert p.title == "cache embeddings per chunk ~30m #rag"
    assert p.tags == ["rag"]


def test_multi_word_dates() -> None:
    assert parse_capture("Call mom @next week", TUE).scheduled_date == date(2026, 11, 30)
    p = parse_capture("Pay rent @dec 15", TUE)
    assert p.scheduled_date == date(2026, 12, 15) and p.title == "Pay rent" and not p.unparsed
    assert parse_capture("Pay @december 3", TUE).scheduled_date == date(2026, 12, 3)
    assert parse_capture("Taxes @15.12", TUE).scheduled_date == date(2026, 12, 15)
    assert parse_capture("Taxes @1.1.", TUE).scheduled_date == date(2027, 1, 1)  # next year
    assert parse_capture("Taxes @24.11", TUE).scheduled_date == TUE  # today still counts


def test_a_day_with_a_time_sets_the_start() -> None:
    p = parse_capture("Lunch @mon 12:30 ~45m", TUE)
    assert p.title == "Lunch" and p.scheduled_date == date(2026, 11, 30)
    assert p.start_time == "12:30" and p.estimate_minutes == 45
    only_time = parse_capture("Standup @9:15", TUE)
    assert only_time.start_time == "09:15" and only_time.scheduled_date is None


def test_unknown_at_tokens_are_flagged_and_kept() -> None:
    p = parse_capture("Call mom @sometime due:later @dec 40", TUE)
    assert p.unparsed == ["@sometime", "due:later", "@dec"]
    assert p.title == "Call mom @sometime due:later @dec 40"
    assert not parse_capture("plain words", TUE).unparsed
