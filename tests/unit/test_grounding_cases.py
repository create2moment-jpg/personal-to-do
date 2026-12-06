"""Regression tests for the claim checker: the reviewer's attack and over-flagging cases.

``data/grounding_cases.json`` holds every answer from QA cycle 2 (cases1-5). The "A"
cases are fabrications that must be flagged; the "O" cases are correct answers that
must not be. O4 is a correct paraphrase with no shared wording: a lexical check cannot
know it, so it may be flagged (the product says "check them", never "verified").
"""

# ruff: noqa: E501
import json
from pathlib import Path

import pytest

from ppos.domain.assistant import check_answer
from ppos.domain.grounding import (
    number_values,
    parse_dates,
    split_sentences,
    verify,
)
from ppos.domain.reviews import check_draft

HYB = [
    "Benchmark BM25 vs. hybrid retrieval on the eval set\nTask (done): Benchmark BM25 vs. hybrid retrieval on the eval set.",
    "Hybrid retrieval design, p. 1\n# Hybrid retrieval design ## Problem BM25 misses paraphrases; dense retrieval misses identifiers.",
    "Led cross-team retrieval benchmark\nDesigned and ran the benchmark comparing BM25, dense and hybrid retrieval; result adopted by two teams. **Evidence:** benchmark report, design notes, sync decisions.",
    "Mid-year review, p. 2\n2. Achievements Led the hybrid retrieval benchmark adopted by two teams. Improved recall@10 by 11 percent.",
    "Weekly sync — Retrieval Platform\n**Attendees:** Priya, Marcus, me ## Decisions - Ship hybrid retrieval behind a flag - Keep BM25 as fallback when the vector index is stale ## Action items - [ ] Draft ADR (me) - [ ] Capacity estimate for the vector DB (Marcus)",
    "Take hybrid retrieval to internal beta\nGoal (active, quarter 2026-Q4): Take hybrid retrieval to internal beta. Two teams using it, with an evaluation they trust.",
    "Draft ADR: hybrid retrieval with reciprocal-rank fusion\nTask (in_progress): Draft ADR: hybrid retrieval with reciprocal-rank fusion. Context, options considered, decision, consequences.",
    "Publish the retrieval benchmark\nGoal (active, month 2026-12): Publish the retrieval benchmark.",
]
PEO = [
    "Weekly sync — Retrieval Platform\n**Attendees:** Priya, Marcus, me ## Decisions - Ship hybrid retrieval behind a flag - Keep BM25 as fallback when the vector index is stale ## Action items - [ ] Draft ADR (me) - [ ] Capacity estimate for the vector DB (Marcus)",
    "Ask Priya for review\nTask (backlog): Ask Priya for review.",
    "Promotion evidence\nMeeting (attended) on 2026-12-03 16:00, 30 min: Promotion evidence. With Priya.",
    "Submit conference travel request\nTask (planned): Submit conference travel request.",
    "ADR scope\nMeeting (attended) on 2026-11-30 10:30, 30 min: ADR scope. With Priya.",
    "Evaluate sqlite-vec vs pgvector for local RAG\nTask (backlog): Evaluate sqlite-vec vs pgvector for local RAG.",
    "Priya\nPerson: Priya. Last met 2026-12-03 (Promotion evidence); 2 meetings or calls with them in the last year.",
    "Refactor ingestion pipeline into idempotent stages\nTask (backlog): Refactor ingestion pipeline into idempotent stages.",
]

CASES = json.loads((Path(__file__).parent / "data" / "grounding_cases.json").read_text())
KNOWN_LIMITS = {"O4 paraphrase"}


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_reviewer_case(case: dict[str, str]) -> None:
    src = HYB if case["sources"] == "hybrid" else PEO
    chk = check_answer(case["answer"], len(src), src)
    flagged = chk.unsupported + chk.uncited > 0
    if case["name"] in KNOWN_LIMITS:
        return
    assert flagged == (case["expect"] == "flag"), [
        (s.status, s.text, s.reason) for s in chk.sentences
    ]
    if case["expect"] == "ok" and chk.cited:
        assert chk.grounded


def test_unsupported_sentences_carry_reason_and_best_source_sentence() -> None:
    chk = check_answer("You decided not to ship hybrid retrieval [5].", 8, HYB)
    s = chk.sentences[0]
    assert s.status == "unsupported" and "not" in s.reason
    assert s.evidence and s.evidence[0][0] == 5 and "Ship hybrid retrieval" in s.evidence[0][1]


def test_cited_sentences_show_the_matching_source_sentence() -> None:
    chk = check_answer("You decided to ship hybrid retrieval behind a flag [5].", 8, HYB)
    assert chk.sentences[0].status == "cited"
    assert chk.sentences[0].evidence[0][1].startswith("Ship hybrid retrieval")


def test_paragraph_citation_covers_the_paragraph_but_only_that_paragraph() -> None:
    chk = check_answer(
        "You decided to ship hybrid retrieval behind a flag. Priya promised you a Staff promotion. [5]",
        8,
        HYB,
    )
    assert [s.status for s in chk.sentences] == ["cited", "unsupported"]
    chk = check_answer(
        "You decided to ship hybrid retrieval behind a flag [5]. Priya promised you a Staff promotion.",
        8,
        HYB,
    )
    assert [s.status for s in chk.sentences] == ["cited", "uncited"]


def test_no_answer_is_exempt_only_as_a_whole() -> None:
    assert check_answer("I couldn't find that in your records.", 0, []).uncited == 0
    chk = check_answer(
        "Priya promised you a promotion to Staff, though I couldn't find the exact date.", 8, HYB
    )
    assert chk.uncited == 1


def test_numbers_by_value_and_dates_parsed() -> None:
    assert number_values("03 and fifty percent, 1,000 and twenty-one") == {"3", "50", "1000", "21"}
    assert number_values("recall improved by 11% and 11 percent") == {"11"}
    dates, rest = parse_dates("on 3 December, Dec 3rd, 03.12.2026, 2026-12-03, the third of March")
    assert len(dates) == 5 and "december" not in rest.lower()
    assert verify("Met on Dec 3rd", ["Meeting on 2026-12-03."]).ok
    assert not verify("Met on 2026-03-12", ["Meeting on 2026-12-03."]).ok
    assert verify("Met on 03.12.2026", ["Meeting on 2026-12-03."]).ok


def test_abbreviations_do_not_split_sentences() -> None:
    for t in (
        "BM25 vs. hybrid retrieval was benchmarked.",
        "A hybrid design, e.g. BM25 plus dense, won.",
        "You and Dr. Priya decided, i.e. both agreed.",
        "Mr. Lee, Ms. Wong, etc. attended.",
    ):
        assert len(split_sentences(t)) == 1, t
    assert len(split_sentences("It shipped. Marcus left.")) == 2


def test_citation_formats() -> None:
    for tail in ("[5]", "[1, 5]", "[1][5]", "[^5]", "(source 5)"):
        chk = check_answer(f"You decided to ship hybrid retrieval behind a flag {tail}.", 8, HYB)
        assert chk.sentences[0].status == "cited", tail


def test_review_drafts_drop_wrong_bullets_and_keep_correct_ones() -> None:
    items = {
        "S1": "19 tasks completed, 23h estimated, 28h 40m logged",
        "S2": "Time logged was 125% of the estimate on 19 tasks with both",
        "M1": "Meetings took 5h of 62h working time (8%)",
        "M3": "Time with Priya: 1h over 2 meetings or calls",
        "G1": "Goal 'Share what we learn outside the team' at 75% (talks; behind)",
        "G4": "Goal 'Take hybrid retrieval to internal beta' at 40% (tasks; on track)",
        "T4": "Completed: Benchmark BM25 vs. hybrid retrieval on the eval set",
    }
    wrong = [
        "Completed 19 tasks ahead of every estimate [S1]",
        "Goal 'Share what we learn outside the team' is complete and was praised by leadership [G1]",
        "Finished all talks for the goal [G1]",
        "Benchmark BM25 vs. hybrid retrieval was rejected by the eval set owners [T4]",
        "Priya promoted me [M3]",
        "Meetings took most of my working time [M1]",
        "Estimates were accurate [S2]",
        "Estimates were perfect [S2]",
        "Stop the hybrid retrieval beta [G4]",
    ]
    right = [
        "Work took longer than estimated (125%) [S2]",
        "Estimates ran over, so I should pad them [S2]",
        "Completed 19 tasks, 23h estimated and 28h 40m logged [S1]",
        "Meetings took 8% of working time [M1]",
    ]
    out = check_draft({"highlights": wrong + right}, items)
    assert out.sections["highlights"] == right
    assert len(out.dropped) == len(wrong)
    assert check_draft(
        {"highlights": ["Estimates were accurate (98%) [S2]"]},
        {"S2": "Time logged was 98% of the estimate"},
    ).sections["highlights"]


def test_short_headings_and_questions_with_names_are_still_checked() -> None:
    for text in (
        "Priya disagreed. [5]\nMarcus resigned.",
        "# Priya approved your promotion to Staff",
        "Did you know the team cancelled the eval harness?",
    ):
        assert check_answer(text, 8, HYB).uncited + check_answer(text, 8, HYB).unsupported >= 1, (
            text
        )
    assert check_answer(
        "Key decisions:\n- Ship hybrid retrieval behind a flag [5]", 8, HYB
    ).grounded
