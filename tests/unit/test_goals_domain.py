from datetime import date, datetime, timezone

import pytest

from ppos.domain.goals import (
    Goal,
    Progress,
    check_parent,
    combine,
    next_step,
    own_progress,
    pace,
    period_bounds,
    period_of,
)
from ppos.shared.errors import ValidationError

NOW = datetime(2026, 11, 24, tzinfo=timezone.utc)


def g(horizon: str, period: str, **kw: object) -> Goal:
    return Goal(
        id="x", title="G", horizon=horizon, period=period, created_at=NOW, updated_at=NOW, **kw
    )  # type: ignore[arg-type]


def test_periods() -> None:
    assert period_of("quarter", date(2026, 11, 24)) == "2026-Q4"
    assert period_of("month", date(2026, 2, 3)) == "2026-02"
    assert period_bounds("quarter", "2026-Q1") == (date(2026, 1, 1), date(2026, 3, 31))
    assert period_bounds("month", "2024-02") == (date(2024, 2, 1), date(2024, 2, 29))
    assert period_bounds("month", "2026-12") == (date(2026, 12, 1), date(2026, 12, 31))
    with pytest.raises(ValidationError):
        period_bounds("quarter", "2026-Q5")


def test_hierarchy_rules() -> None:
    year, q4 = g("year", "2026"), g("quarter", "2026-Q4")
    check_parent(q4, year)
    check_parent(g("month", "2026-11"), q4)
    with pytest.raises(ValidationError):
        check_parent(year, q4)  # longer under shorter
    with pytest.raises(ValidationError):
        check_parent(g("month", "2026-01"), q4)  # outside the parent period


def test_progress_modes_and_pace() -> None:
    assert own_progress(g("quarter", "2026-Q4"), 3, 4).value == 0.75  # type: ignore[union-attr]
    assert own_progress(g("quarter", "2026-Q4"), 0, 0) is None
    manual = own_progress(g("quarter", "2026-Q4", progress_mode="manual", manual_progress=40), 0, 0)
    assert manual and manual.value == 0.4
    metric = own_progress(
        g(
            "year",
            "2026",
            progress_mode="metric",
            metric_start=0,
            metric_target=12,
            metric_current=9,
            metric_unit="talks",
        ),
        0,
        0,
    )
    assert metric and metric.value == 0.75 and metric.basis == "9 of 12 talks"
    parent = combine(
        g("year", "2026"), None, [Progress(0.5, ""), Progress(1.0, ""), Progress(None, "")]
    )
    assert parent.value == 0.75
    q4 = g("quarter", "2026-Q4")
    today = date(2026, 11, 15)  # ~50% through Q4
    assert pace(q4, Progress(0.9, ""), today) == "ahead"
    assert pace(q4, Progress(0.45, ""), today) == "on track"
    assert pace(q4, Progress(0.1, ""), today) == "behind"
    assert pace(q4, Progress(None, ""), today) == "not started"
    assert pace(g("quarter", "2027-Q1"), Progress(None, ""), today) == "upcoming"
    with pytest.raises(ValidationError):
        g("year", "2026", progress_mode="metric")  # needs a target


def _step(
    goal: Goal, day: date, done: int = 0, total: int = 0
) -> tuple[str, str | None, str | None] | None:
    s = next_step(goal, combine(goal, own_progress(goal, done, total), []), day)
    return (s.left, s.rate, s.behind) if s else None


def _metric(horizon: str, period: str, start: float, target: float, now: float, unit: str) -> Goal:
    return g(
        horizon, period, progress_mode="metric", metric_start=start, metric_target=target,
        metric_current=now, metric_unit=unit,
    )  # fmt: skip


def test_the_next_step_of_a_goal_measured_by_tasks() -> None:
    q1 = g("quarter", "2027-Q1")
    assert _step(q1, date(2027, 2, 15), 2, 10) == ("8 tasks left", "1–2 a week", "3 tasks behind")
    assert _step(q1, date(2027, 1, 4), 0, 26) == ("26 tasks left", "2 a week", None)  # 12.4 weeks
    assert _step(g("year", "2027"), date(2027, 1, 1), 0, 10) == (
        "10 tasks left",
        "1 every 5 weeks",
        None,
    )
    # within the last week there is no "a week"
    assert _step(q1, date(2027, 3, 29), 9, 10) == ("1 task left", None, None)
    last = next_step(q1, Progress(0.5, "", 2, 4), date(2027, 3, 29))
    assert last and last.tasks_a_week == 2


def test_the_next_step_of_a_number_or_an_estimate() -> None:
    money = _metric("year", "2027", 0, 10000, 1450, "€")
    assert _step(money, date(2027, 1, 20)) == ("8550 of 10000 € to go", "173 € a week", None)
    talks = _metric("year", "2027", 0, 4, 0, "talks")
    assert _step(talks, date(2027, 7, 1)) == (
        "4 of 4 talks to go",
        "1 every 6 weeks",
        "2 behind",
    )
    bugs = _metric("quarter", "2027-Q1", 40, 10, 40, "bugs")
    assert _step(bugs, date(2027, 2, 15)) == (
        "30 of 30 bugs to go",
        "4.7 bugs a week",
        "16 behind",
    )
    recall = _metric("quarter", "2027-Q1", 0.8, 0.9, 0.82, "recall")
    assert _step(recall, date(2027, 1, 4)) == (
        "0.08 of 0.1 recall to go",
        "0.0065 recall a week",
        None,
    )
    guess = g("quarter", "2027-Q1", progress_mode="manual", manual_progress=20)
    assert _step(guess, date(2027, 2, 15)) == ("80% left", "about 13% a week", "31% behind")


def test_no_next_step_when_there_is_nothing_to_work_out() -> None:
    q1, day = g("quarter", "2027-Q1"), date(2027, 2, 15)
    assert _step(q1, day) is None  # nothing to measure
    assert _step(q1, day, 3, 3) is None
    assert _step(q1, date(2026, 12, 31), 1, 3) is None and _step(q1, date(2027, 4, 1), 1, 3) is None
    assert _step(g("quarter", "2027-Q1", status="paused"), day, 1, 3) is None
    assert next_step(q1, combine(q1, None, [Progress(0.2, "")]), day) is None  # sub-goals say it
