"""Cycle 6 (B6-3, B6-7): possessive and "compared with" comparisons, relative days, noon, spoken
fractions, ratios, "hundred(s)", month names and quarter idioms.

These cases were written by the fixer from the review's gaps, not taken from any held-out set.
The checker stays structural: it flags or stays silent, and never says a claim is verified.
"""

# ruff: noqa: E501
import datetime

import pytest

from ppos.domain.assistant import check_answer

TODAY = datetime.date(2026, 12, 6)  # a Sunday
BENCH = (
    "Hybrid retrieval — design notes\n## Approach - Re-rank the top 50 with a cross-encoder "
    "## Results | Method | Recall@10 | |---|---| | BM25 | 0.62 | | Dense | 0.66 | | Hybrid (RRF) | 0.73 |"
)
MEETINGS = [
    "Debug flaky eval\nMeeting (attended) on 2026-12-03 15:30, 60 min: Debug flaky eval. With Marcus.",
    "Index sharding\nMeeting (attended) on 2026-12-01 14:00, 30 min: Index sharding. With Marcus.",
]
GOAL = "Publish the benchmark\nGoal (active, month 2026-12): Publish the benchmark."
QGOAL = (
    "Take hybrid to beta\nGoal (active, quarter 2026-Q4): Take hybrid retrieval to internal beta."
)


def _flagged(ans: str, sources: list[str]) -> list[str]:
    c = check_answer(ans, len(sources), sources, frozenset({"marcus"}), today=TODAY)
    return [s.reason for s in c.sentences if s.status in ("number_missing", "uncited")]


CLEAN = [
    ("Hybrid's recall@10 is 18% higher than BM25's [1].", [BENCH]),
    ("Compared with BM25, hybrid's recall@10 is about 18% higher [1].", [BENCH]),
    ("Compared with BM25, hybrid recall@10 is 18% higher [1].", [BENCH]),
    ("Dense's recall@10 is 4 points higher than BM25's [1].", [BENCH]),
    ("BM25's recall@10 is 11 points lower than hybrid's [1].", [BENCH]),
    ("You met Marcus on Thursday last week [1].", MEETINGS[:1]),  # no relative day to resolve
    ("You last met Marcus last Thursday [1].", MEETINGS[:1]),
    ("Debug flaky eval started at half past three [1].", MEETINGS[:1]),
    ("Debug flaky eval started at 3:30pm [1]. It ran for an hour [1].", MEETINGS[:1]),
    ("Debug flaky eval lasted one hour [1].", MEETINGS[:1]),
    ("Index sharding ran half an hour [2].", MEETINGS),
    ("Debug flaky eval took twice as long as Index sharding [1][2].", MEETINGS),
    ("Index sharding took half as long as Debug flaky eval [1][2].", MEETINGS),
    ("Index sharding lasted a quarter of an hour [2]. ", [MEETINGS[1].replace("30 min", "15 min")]),
    (
        "Debug flaky eval took three quarters of an hour [1].",
        [MEETINGS[0].replace("60 min", "45 min")],
    ),
    ("Debug flaky eval took two and a half hours [1].", [MEETINGS[0].replace("60 min", "150 min")]),
    ("It re-ranks the top fifty [1].", [BENCH]),
    ("The goal for December is to publish the benchmark [1].", [GOAL]),
    ("The goal for this quarter is to take hybrid to beta [1].", [QGOAL]),
    ("In the fourth quarter of 2026 you aim for internal beta [1].", [QGOAL]),
    ("The goal runs across October, November and December [1].", [QGOAL]),
    ("Hundreds of queries were labelled [1].", ["Labels\nWe labelled 1,200 queries."]),
    ("The top hundred results were re-ranked [1].", ["Rerank\nRe-rank the top 100 results."]),
]

FLAGGED = [
    ("BM25's recall@10 is 18% higher than hybrid's [1].", [BENCH]),
    ("Compared with hybrid, BM25 recall@10 is 18% higher [1].", [BENCH]),
    ("You last met Marcus last Wednesday [1].", MEETINGS[:1]),
    ("You met Marcus a week ago [1].", MEETINGS[:1]),
    ("You met Marcus a fortnight ago [1].", MEETINGS[:1]),
    ("The meeting started at noon [1].", MEETINGS[:1]),
    ("Debug flaky eval started at half past four [1].", MEETINGS[:1]),
    ("Debug flaky eval lasted two and a half hours [1].", MEETINGS[:1]),
    (
        "Debug flaky eval took twice as long as Index sharding [1][2].",
        [MEETINGS[0].replace("60 min", "45 min"), MEETINGS[1]],
    ),
    ("Debug flaky eval ran a quarter of an hour longer [1].", MEETINGS[:1]),
    ("The top hundred results were re-ranked [1].", [BENCH]),
    ("It was tuned on hundreds of queries [1].", [BENCH]),
    ("The goal for January is to publish the benchmark [1].", [GOAL]),
    ("A quarter of the goals are for this month [1].", [GOAL]),
]


@pytest.mark.parametrize(("ans", "sources"), CLEAN)
def test_correct_sentences_are_not_flagged(ans: str, sources: list[str]) -> None:
    assert _flagged(ans, sources) == []


@pytest.mark.parametrize(("ans", "sources"), FLAGGED)
def test_wrong_sentences_are_flagged(ans: str, sources: list[str]) -> None:
    assert _flagged(ans, sources) != []


def test_a_possessive_comparison_never_says_other_way_round_when_it_is_right() -> None:
    reasons = _flagged("Hybrid's recall@10 is 18% higher than BM25's [1].", [BENCH])
    assert reasons == []
    # a real flip still says so, and only when the cue stands between the two names
    wrong = _flagged("BM25 recall@10 is 18% higher than hybrid [1].", [BENCH])
    assert wrong and "other way round" in wrong[0]
    # both named but no cue between them: the direction is not decided, so it is not claimed
    assert _flagged("Hybrid and BM25 recall@10 differ, hybrid is higher by 18% [1].", [BENCH]) == []


def test_a_pronoun_in_the_middle_of_a_sentence_does_not_borrow_the_next_citation() -> None:
    ans = "During that meeting she approved your promotion case. You last met Marcus on 3 December [1]."
    assert _flagged(ans, MEETINGS[:1]) == ["No source cited"]
    ok = "It was a short call. You last met Marcus on 3 December [1]."
    assert _flagged(ok, MEETINGS[:1]) == []
