"""Cycle 8 (B8-8): spelled-out amounts with scale words and date ranges.

Cases written by the fixer. The checker is a rough structural aid: it catches some invented numbers and misses many,
and it often flags correct ones.
"""

# ruff: noqa: E501

import datetime

import pytest

from ppos.domain.grounding import check_numbers, number_values, parse_dates

TODAY = datetime.date(2026, 12, 7)
CONF = "Conference: 2027-03-15 to 2027-03-17"


def _ok(claim: str, sources: list[str]) -> bool:
    r = check_numbers(claim, sources, "", TODAY)
    return not r.missing and not r.problems


@pytest.mark.parametrize(
    ("claim", "source"),
    [
        ("The contract is fifty thousand dollars.", "Contract value: $50,000 per year."),
        ("Four thousand euros were spent.", "Spent €4,000."),
        ("There are 4 thousand euros left.", "Left: €4,000"),
        ("We have twelve thousand users.", "12,000 users"),
        ("It cost 2.5 million.", "Cost: 2,500,000"),
        ("Two hundred and fifty thousand euros.", "€250,000"),
        ("About a thousand people came.", "1,000 attended"),
    ],
)
def test_scale_words_equal_the_written_figure(claim: str, source: str) -> None:
    assert _ok(claim, [source])


def test_a_wrong_scaled_amount_is_still_flagged_with_its_real_value() -> None:
    r = check_numbers("The contract is sixty thousand dollars.", ["Value: $50,000"], "", TODAY)
    assert r.missing == ["60000"]


@pytest.mark.parametrize(
    "claim",
    [
        "The conference runs from 15 to 17 March 2027.",
        "It runs 15-17 March.",
        "It runs 15–17 March 2027.",
        "It runs March 15 to 17, 2027.",
        "From the 15th to the 17th of March 2027.",
    ],
)
def test_date_ranges_are_two_dates(claim: str) -> None:
    assert _ok(claim, [CONF])


def test_a_wrong_end_of_a_range_is_flagged() -> None:
    assert not _ok("The conference runs from 15 to 18 March 2027.", [CONF])


def test_range_parsing_leaves_no_loose_numbers() -> None:
    dates, rest = parse_dates("15 to 17 March 2027")
    assert len(dates) == 2 and not rest.strip(" to")
    assert number_values("15 to 17 March 2027") == set()
