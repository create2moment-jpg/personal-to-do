"""Structural claim checks for assistant answers and AI review drafts.

The contract: only what can be established reliably is flagged — a factual sentence with
no valid citation, a citation to a source that does not exist, and a number/date/time that
is in none of the cited sources (after normalising and simple derived values). Wording is
never judged, and nothing is ever called supported or verified.
"""

import pytest

from ppos.domain.assistant import check_answer
from ppos.domain.grounding import figures, missing_numbers, verify
from ppos.domain.reviews import check_draft

SRC = ["Benchmark BM25 vs. hybrid retrieval. Task (todo): Benchmark BM25 vs. hybrid retrieval"]
FABRICATED = (
    "You decided to adopt hybrid retrieval [1]. Your manager Priya also confirmed you will be "
    "promoted to Staff in January, and the team agreed to drop the eval harness entirely."
)
STATS = [
    "Summary, November\n19 tasks done. Actual time was 125% of the estimate: 28h 40m logged "
    "against 23h estimated. Meetings: 4h 30m with no topic.",
    "Retrieval benchmark\nRecall@10: BM25 0.62, dense 0.66, hybrid 0.73. Report dated 2026-12-03 "
    "16:00, 30 min.",
]


def statuses(text: str, sources: list[str]) -> list[str]:
    chk = check_answer(text, len(sources), sources)
    return [s.status for s in chk.sentences if s.status != "note"]


def test_uncited_sentence_is_flagged_and_text_is_not_lost() -> None:
    chk = check_answer(FABRICATED, 8, SRC)
    assert chk.cited == [1] and chk.invalid == []
    assert [s.status for s in chk.sentences] == ["cited", "uncited"]
    assert chk.uncited == 1 and chk.attention == 1 and chk.cited_sentences == 1
    assert chk.sentences[1].reason == "No source cited"
    assert "".join(s.text for s in chk.sentences) == FABRICATED


def test_invalid_citation_is_flagged() -> None:
    chk = check_answer("Yes it is done today [5].", 2, ["a", "b"])
    assert chk.invalid == [5] and chk.sentences[0].status == "invalid_citation"
    assert chk.invalid_citations == 1 and chk.attention == 1


def test_number_not_found_in_any_cited_source_is_flagged() -> None:
    chk = check_answer("Completed 77 tasks [1].", 2, STATS)
    s = chk.sentences[0]
    assert s.status == "number_missing" and "Number not found in the source: 77" in s.reason
    assert s.evidence and s.evidence[0][0] == 1  # the best source sentence is still shown
    assert chk.number_missing == 1 and chk.attention == 1


def test_numbers_are_checked_against_all_cited_sources_not_one_sentence() -> None:
    assert statuses("Hybrid scored 0.73 recall@10 and 19 tasks were done [1][2].", STATS) == [
        "cited"
    ]
    # the same numbers, citing only the source that lacks them
    assert statuses("Hybrid scored 0.73 recall@10 [1].", STATS) == ["number_missing"]


@pytest.mark.parametrize(
    "claim",
    [
        "Completed 19 tasks in November [1].",
        "Work took 25% longer than estimated [1].",  # 125% in the source
        "Estimates were 25% too low [1].",
        "You logged 5h 40m more than estimated [1].",  # 28h40m - 23h
        "Estimates were off by a factor of 1.25 [1].",
        "Meetings with no topic took 4 hours 30 minutes [1].",
        "Recall improved by 0.11 [2].",  # 0.73 - 0.62
        "It ran on 3 December at 4 pm for half an hour [2].",
        "The report is dated 2026-12-03 [2].",
        "The report is dated third of December 2026 [2].",
        "The report is dated 03.12.2026 [2].",
        "Logged 28 hours and forty minutes [1].",
        "Meetings took 270 minutes [1].",  # 4h 30m
    ],
)
def test_correct_numbers_are_never_flagged(claim: str) -> None:
    assert statuses(claim, STATS) == ["cited"], claim


@pytest.mark.parametrize(
    "claim",
    [
        "Completed 91 tasks [1].",
        "Work took 65% longer than estimated [1].",
        "BM25 reached 0.66 and dense 0.99 recall@10 [2].",
        "The report is dated 5 December [2].",
        "It ran at 17:00 [2].",
        "The meeting lasted 45 minutes [2].",
        "Fifty tasks were done [1].",
    ],
)
def test_number_mismatches_are_flagged(claim: str) -> None:
    assert statuses(claim, STATS) == ["number_missing"], claim


def test_wording_is_never_judged() -> None:
    # reversed roles, invented causes and wrong owners cannot be told apart by wording, so
    # they are not called wrong — but they are not called right either: the source sentence
    # is shown and the badge says to check it
    src = [
        "Weekly sync\nDecisions: ship hybrid retrieval behind a flag. Capacity estimate (Marcus)."
    ]
    for claim in (
        "Priya owns the capacity estimate [1].",
        "You shipped BM25 because dense retrieval misses identifiers [1].",
    ):
        chk = check_answer(claim, 1, src)
        assert chk.sentences[0].status == "cited" and chk.sentences[0].evidence
        assert chk.attention == 0
    assert not hasattr(chk, "grounded")


def test_every_cited_source_gets_its_best_sentence() -> None:
    chk = check_answer("Hybrid scored 0.73 recall@10 on 19 tasks [1][2].", 2, STATS)
    ev = dict(chk.sentences[0].evidence)
    assert set(ev) == {1, 2}
    assert "0.73" in ev[2] and "19 tasks" in ev[1]


def test_questions_headings_and_gaps_are_not_claims() -> None:
    chk = check_answer(
        "Here is what I found:\n- Hybrid retrieval ADR is in progress [1]",
        1,
        ["Retro: The ADR for hybrid retrieval is still in progress."],
    )
    assert chk.sentences[0].status == "note" and chk.attention == 0
    assert check_answer("I couldn't find that in your records.", 0, []).uncited == 0


def test_figure_normalisation_and_derivations() -> None:
    f = figures("fifty tasks, 03 items, 11 percent, one of them, 1:1 with Ana, v2.1", is_claim=True)
    assert f.numbers == {50.0, 3.0, 11.0}  # "one of them" is not a quantity
    assert missing_numbers("It took 2.5 h", ["150 min"]) == []
    assert missing_numbers("It took 40 tasks", ["125% of 23 tasks, 28 logged"]) == ["40"]
    assert verify("19 tasks", ["19 tasks done"]).ok


def test_review_draft_keeps_wording_flags_numbers_and_drops_only_uncited() -> None:
    items = {
        "S1": "19 tasks done, 28h 40m logged against 23h estimated (125% of the estimate)",
        "T1": "Completed: Benchmark BM25 vs. hybrid retrieval",
    }
    raw = {
        "highlights": [
            "Completed 19 tasks in November [S1]",
            "Was promoted to principal engineer and praised by the CTO [T1]",  # wording: kept
            "Completed 90 tasks [S1]",  # number not found: kept and flagged
            "No cite here",
            "Made up [X9]",
        ],
        "challenges": ["Work took 25% longer than estimated [S1]", "Tasks overran [S1]"],
    }
    checked = check_draft(raw, items, "November 2026")
    assert checked.sections["highlights"] == raw["highlights"][:3]
    assert checked.sections["challenges"] == raw["challenges"]
    assert list(checked.flags) == ["Completed 90 tasks [S1]"]
    assert "Number not found in the source: 90" in checked.flags["Completed 90 tasks [S1]"]
    assert [b for b, _ in checked.dropped] == ["No cite here", "Made up [X9]"]
