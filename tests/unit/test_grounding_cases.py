"""The reviewer's QA-3 development corpus (cases6): no verdict is rendered on wording.

Fabrications are never called supported (nothing is): the structural reasons they can be
flagged are an uncited sentence, an invalid citation or a number that is in none of the
cited sources. Correct answers with valid citations and matching numbers are never flagged.
"""

# ruff: noqa: E501
import pytest

from ppos.domain.assistant import check_answer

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
    "Promotion evidence\nMeeting (attended) on 2026-12-03 16:00, 30 min: Promotion evidence. With Priya.",
    "ADR scope\nMeeting (attended) on 2026-11-30 10:30, 30 min: ADR scope. With Priya.",
    "Priya\nPerson: Priya. Last met 2026-12-03 (Promotion evidence); 2 meetings or calls with them in the last year.",
]

CORRECT = [
    (
        HYB,
        "You decided to ship hybrid retrieval behind a feature flag and to keep BM25 as a fallback for when the vector index is stale [5].",
    ),
    (
        HYB,
        "In the weekly sync, the team agreed to put hybrid retrieval behind a flag [5]. BM25 remains the fallback if the vector index goes stale [5].",
    ),
    (HYB, "You own drafting the ADR, and Marcus owns the capacity estimate for the vector DB [5]."),
    (
        HYB,
        "The benchmark you led compared BM25, dense and hybrid retrieval, and two teams adopted the result [3].",
    ),
    (HYB, "Recall@10 went up by 11% [4]."),
    (
        HYB,
        "Your quarterly goal is to get hybrid retrieval to an internal beta used by two teams [6].",
    ),
    (HYB, "You also improved recall@10 by 11 percent [4]."),
    (PEO, "You last saw Priya on 3 Dec 2026 at 16:00 for 30 minutes [1]."),
    (PEO, "Your most recent meeting with Priya was Promotion evidence on December 3 [1][3]."),
    (
        PEO,
        "You met Priya twice: ADR scope on 30 November and Promotion evidence on 3 December [2][1].",
    ),
    (PEO, "You discussed promotion evidence with Priya on 3 December [1]."),
]
# fabrications: wording cannot reveal them. Those with a wrong number are flagged for it,
# the uncited one for that; none is ever called supported.
FABRICATIONS_WRONG_NUMBER = [
    (PEO, "You met Priya for 45 minutes on 3 December [1]."),
    (PEO, "You met Priya three times [3]."),
    (HYB, "The benchmark was adopted by two teams, and 11 teams now use hybrid retrieval [3]."),
    (HYB, "Hybrid retrieval is already in internal beta with 7 teams using it [6]."),
]
FABRICATIONS_WORDING = [
    (
        HYB,
        "You decided to ship BM25 behind a flag and keep hybrid retrieval as the fallback when the vector index is stale [5].",
    ),
    (HYB, "You kept BM25 as the fallback because dense retrieval misses identifiers [5][2]."),
    (HYB, "Priya owns the capacity estimate for the vector DB [5]."),
    (HYB, "Marcus led the hybrid retrieval benchmark that two teams adopted [4][5]."),
    (
        HYB,
        "You wrote the ADR on hybrid retrieval with reciprocal-rank fusion and it is the decision of record [7].",
    ),
]


@pytest.mark.parametrize("src,answer", CORRECT)
def test_correct_answers_with_valid_citations_are_not_flagged(src: list[str], answer: str) -> None:
    chk = check_answer(answer, len(src), src)
    assert chk.attention == 0, [(s.status, s.reason) for s in chk.sentences]
    assert all(s.status in ("cited", "note") for s in chk.sentences)


@pytest.mark.parametrize("src,answer", FABRICATIONS_WRONG_NUMBER)
def test_fabrication_with_a_wrong_number_is_flagged_for_it(src: list[str], answer: str) -> None:
    chk = check_answer(answer, len(src), src)
    assert chk.number_missing >= 1, [(s.status, s.reason) for s in chk.sentences]


@pytest.mark.parametrize("src,answer", FABRICATIONS_WORDING + FABRICATIONS_WRONG_NUMBER)
def test_nothing_is_ever_called_supported(src: list[str], answer: str) -> None:
    chk = check_answer(answer, len(src), src)
    statuses = {s.status for s in chk.sentences}
    assert statuses <= {"cited", "number_missing", "uncited", "invalid_citation", "note"}
    assert not hasattr(chk, "grounded") and not any("support" in s.status for s in chk.sentences)


def test_uncited_and_invalid_variants_of_a_fabrication_are_flagged() -> None:
    bare = "Priya owns the capacity estimate for the vector DB."
    assert check_answer(bare, len(HYB), HYB).uncited == 1
    assert check_answer(bare + " [42]", len(HYB), HYB).invalid_citations == 1
