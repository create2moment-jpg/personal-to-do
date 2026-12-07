"""Cycle 7 (B7-5): k-suffix amounts, "the 14th", spoken times and bare weekdays.

These cases were written by the fixer, not taken from any held-out set. The checker is a rough structural aid:
it catches some invented numbers and misses many, and it never says a claim is verified.
"""

# ruff: noqa: E501
import datetime

import pytest

from ppos.domain.assistant import check_answer

TODAY = datetime.date(2026, 12, 7)  # a Monday
BUDGET = "Budget\nThe tiles cost €5,300. The oven cost 1,450 EUR. The permit was $9,600."
KBUDGET = "Budget\nThe tiles cost €5.3k and the permit $9.6k; the oven was 1.5k euros."
PLAN = "Plan\nReview meeting on 2026-12-04 at 14:30. Offsite on 2026-12-14. Deploy at 02:14 on 2026-12-05."
WEEKS = "Roster\nStandup is held on Tuesday and Thursday. Retro: Friday."
SHIFT = "Outage\nThe pager fired at 02:14 and the fix landed at 04:00. Window 02:00-04:00."


def _flagged(ans: str, sources: list[str]) -> list[str]:
    c = check_answer(ans, len(sources), sources, frozenset(), today=TODAY)
    return [s.reason for s in c.sentences if s.status in ("number_missing", "uncited")]


CLEAN = [
    # k amounts read the same as the written-out figure, both ways round
    ("The tiles cost €5.3k [1].", [BUDGET]),
    ("The permit was $9.6k [1].", [BUDGET]),
    ("The oven cost about 1.5k euros [1].", [BUDGET]),
    ("The tiles cost €5,300 [1].", [KBUDGET]),
    ("The permit was $9,600 [1].", [KBUDGET]),
    ("The oven was 1,500 euros [1].", [KBUDGET]),
    # "the 14th" is the 14th of a month some source date names
    ("The offsite is on the 14th [1].", [PLAN]),
    ("The offsite is on the 14th of the month [1].", [PLAN]),
    # spoken times
    ("The pager fired at two in the morning [1].", [SHIFT]),
    ("The pager fired a little after two in the morning [1].", [SHIFT]),
    ("The incident ran between 2 and 4 am [1].", [SHIFT]),
    ("The fix landed at 4 o'clock in the morning [1].", [SHIFT]),
    # weekdays the sources give
    ("Standup is on Tuesday and Thursday [1].", [WEEKS]),
    ("The retro is on Friday [1].", [WEEKS]),
    ("The review was on Friday [1].", [PLAN]),  # 2026-12-04 is a Friday
    ("The deploy was on Saturday [1].", [PLAN]),  # 2026-12-05
]
FLAGGED = [
    ("The tiles cost €6.3k [1].", [BUDGET]),
    ("The permit was $9.1k [1].", [BUDGET]),
    ("The offsite is on the 15th [1].", [PLAN]),
    ("The pager fired at three in the morning [1].", [SHIFT]),
    ("The incident ran between 3 and 5 am [1].", [SHIFT]),
    ("The pager fired a little after five in the afternoon [1].", [SHIFT]),
    ("The review was on Thursday [1].", [PLAN]),
    ("The offsite is due this Wednesday [1].", [PLAN]),
    ("Retro is on Wednesday [1].", [WEEKS]),
]


@pytest.mark.parametrize(("answer", "sources"), CLEAN)
def test_not_flagged(answer: str, sources: list[str]) -> None:
    assert _flagged(answer, sources) == []


@pytest.mark.parametrize(("answer", "sources"), FLAGGED)
def test_flagged(answer: str, sources: list[str]) -> None:
    assert _flagged(answer, sources), answer


def test_a_bare_weekday_is_left_alone_when_the_sources_name_no_day_at_all() -> None:
    assert _flagged("The sync is on Thursday [1].", ["Notes\nThe sync was good."]) == []


def test_repeating_or_relative_weekday_phrases_are_not_compared() -> None:
    assert _flagged("Every Wednesday you plan the week [1].", [PLAN]) == []
    assert _flagged("Usually the review is on Wednesday [1].", [PLAN]) == []


def test_a_bare_k_is_not_read_as_money() -> None:
    # "5k" with no currency may be a distance: it must still match a source that says 5, as before
    assert _flagged("You ran a 5k [1].", ["Run\nA 5 km run on Saturday."]) == []
