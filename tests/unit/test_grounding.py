"""Claim-level grounding for assistant answers and AI review drafts (QA findings 2, 3)."""

from ppos.domain.assistant import check_answer
from ppos.domain.grounding import supported
from ppos.domain.reviews import check_draft

SRC = ["Benchmark BM25 vs. hybrid retrieval. Task (todo): Benchmark BM25 vs. hybrid retrieval"]
FABRICATED = (
    "You decided to adopt hybrid retrieval [1]. Your manager Priya also confirmed you will be "
    "promoted to Staff in January, and the team agreed to drop the eval harness entirely."
)


def test_one_citation_no_longer_grounds_a_whole_answer() -> None:
    chk = check_answer(FABRICATED, 8, SRC)
    assert chk.cited == [1] and chk.invalid == []
    assert not chk.grounded and chk.uncited == 1
    # "adopt" is not what the task says, so even the cited sentence is flagged now
    assert [s.status for s in chk.sentences] == ["unsupported", "uncited"]
    assert "".join(s.text for s in chk.sentences) == FABRICATED  # nothing is lost


def test_fully_cited_supported_answer_is_grounded() -> None:
    text = "I mentored Ana through her first design review in October. [1]"
    chk = check_answer(
        text, 1, ["Pairing with Ana. I mentored Ana through her first design review in October."]
    )
    assert chk.grounded and chk.sentences[0].status == "cited"


def test_citation_to_unrelated_source_is_unsupported() -> None:
    chk = check_answer(
        "You were promoted to principal engineer and praised by the CTO [1].",
        1,
        ["4 tasks completed, 2h 5m estimated"],
    )
    assert chk.unsupported == 1 and not chk.grounded


def test_invalid_citation_and_non_claims() -> None:
    assert not check_answer("Yes it is done today [5].", 2, ["a", "b"]).grounded
    chk = check_answer(
        "Here is what I found:\n- Hybrid retrieval ADR is in progress [1]",
        1,
        ["Retro: The ADR for hybrid retrieval is still in progress."],
    )
    assert chk.grounded and chk.sentences[0].status == "note"
    assert check_answer("I couldn't find that in your records.", 0, []).uncited == 0


def test_supported_requires_numbers_and_words() -> None:
    assert supported("Completed 4 tasks", ["4 tasks completed, 2h logged"])
    assert not supported("Completed 40 tasks", ["4 tasks completed, 2h logged"])
    assert not supported("Praised by the CTO as principal", ["4 tasks completed, 2h logged"])


def test_review_draft_drops_bullets_unrelated_to_what_they_cite() -> None:
    items = {
        "S1": "4 tasks completed, 2h 5m estimated, 2h logged",
        "T1": "Completed: Benchmark BM25 vs. hybrid retrieval",
    }
    raw = {
        "highlights": [
            "Was promoted to principal engineer and praised by the CTO [S1]",
            "Completed 4 tasks and logged 2h [S1]",
            "Finished the hybrid retrieval benchmark [T1]",
        ],
        "challenges": ["Had a serious conflict with the whole team [S1]"],
    }
    checked = check_draft(raw, items)
    assert checked.sections["highlights"] == [
        "Completed 4 tasks and logged 2h [S1]",
        "Finished the hybrid retrieval benchmark [T1]",
    ]
    assert checked.sections["challenges"] == []
    assert sum("does not match" in r for _, r in checked.dropped) == 2


def test_a_done_status_in_the_source_backs_a_claim_that_it_is_done() -> None:
    # "done" is filler in ordinary prose but a verdict word here: the record's own label must count
    src = [
        "Benchmark BM25 vs. hybrid retrieval on the eval set\n"
        "Task (done): Benchmark BM25 vs. hybrid retrieval on the eval set."
    ]
    assert supported("Task (done): Benchmark BM25 vs.", src)
    assert supported("The benchmark is done.", src)
    assert supported("You completed the BM25 benchmark.", src)
    # and an open task still cannot be reported as done
    open_src = ["Benchmark BM25\nTask (todo): Benchmark BM25."]
    assert not supported("The benchmark is done.", open_src)
