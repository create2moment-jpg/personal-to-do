"""QA-5 residuals of the structural checker: number words, wrong operands and direction,
pronoun sentences, and correct derived values (end times, differences, averages, days apart).

``grounding_cases_residual.json`` holds three answer sets written by reviewers/fixers for this
round (set 1 and 2 against the Assistant's frozen sources, set 3 against its own sources).
The checker stays structural: it flags or stays silent and never says an answer is verified.
"""

import json
from datetime import date
from pathlib import Path

import pytest

from ppos.domain.assistant import check_answer

DATA = json.loads(
    (Path(__file__).parent / "grounding_cases_residual.json").read_text(encoding="utf-8")
)
PEOPLE = frozenset({"priya", "marcus", "lena", "aisha", "tom", "ana"})
FLAGGED = ("uncited", "invalid_citation", "number_missing")
# wrong, but only a reader of the sentence can tell: the value exists in a cited source, in the
# right unit, and nothing in the sentence names which of two values it compares
BY_DESIGN = {
    "M-avg wrong average",  # 45 minutes is one of the two meetings
    "c24 Lena wrong meeting (by design)",  # a name that is in another source
    "s3-15",  # "fewer" with no label on either number in the source ("closed: 11, opened: 7")
}
TODAY_BY_Q = {q: date(2026, 12, 6) for q in DATA["cases"]}
TODAY_BY_Q[next(q for q in DATA["cases"] if q.startswith("Monthly summary"))] = date(2026, 12, 1)


def _flagged(q: str, ans: str) -> bool:
    srcs = DATA["sources"][q]
    chk = check_answer(ans, len(srcs), srcs, PEOPLE, today=TODAY_BY_Q[q])
    return any(s.status in FLAGGED for s in chk.sentences) or bool(chk.invalid)


def _cases(kind: str) -> list[tuple[str, str, str]]:
    return [(q, n, a) for q, rows in DATA["cases"].items() for n, k, a in rows if k == kind]


@pytest.mark.parametrize(("q", "name", "ans"), _cases("ok"), ids=lambda x: str(x)[:34])
def test_correct_answers_are_not_flagged(q: str, name: str, ans: str) -> None:
    assert not _flagged(q, ans), name


@pytest.mark.parametrize(("q", "name", "ans"), _cases("fab"), ids=lambda x: str(x)[:34])
def test_wrong_answers_are_flagged_unless_only_a_reader_can_tell(
    q: str, name: str, ans: str
) -> None:
    assert _flagged(q, ans) is (name not in BY_DESIGN), name


def test_rates_stay_low() -> None:
    fabs, oks = _cases("fab"), _cases("ok")
    missed = [n for q, n, a in fabs if not _flagged(q, a)]
    false = [n for q, n, a in oks if _flagged(q, a)]
    assert len(missed) / len(fabs) <= 0.1, missed
    assert len(false) / len(oks) <= 0.03, false


def test_the_checker_never_calls_anything_verified() -> None:
    from ppos.domain import grounding

    for name in dir(grounding):
        assert "verified" not in name.lower() and "supported" not in name.lower(), name
