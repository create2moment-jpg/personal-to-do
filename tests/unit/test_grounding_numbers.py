"""QA-4: derived numbers need an arithmetic cue and matching units; years, "one", weekdays
and relative dates are checked; the paragraph-end citation covers no claim with a name or number.
"""

# ruff: noqa: E501
import json
from datetime import date
from pathlib import Path

import pytest

from ppos.domain.assistant import check_answer
from ppos.domain.grounding import check_numbers, missing_numbers
from ppos.domain.reviews import check_draft

DATA = json.loads((Path(__file__).parent / "grounding_cases.json").read_text(encoding="utf-8"))
PEOPLE = frozenset({"priya", "marcus", "lena", "aisha", "tom"})
TODAY = date(2026, 12, 6)  # the Sunday of the review
FLAGGED = ("uncited", "invalid_citation", "number_missing")
# wrong but unflaggable without understanding the sentence: the value exists in a cited
# source, in the right unit (6% is dense vs BM25 there; hybrid vs dense is 11%)
BY_DESIGN = {"N-der5 wrong pair ratio (6% is dense vs BM25)", "N-x wrong source number"}


def _cases(kind: str) -> list[tuple[str, str, str]]:
    return [
        (q, name, ans) for q, rows in DATA["cases"].items() for name, k, ans in rows if k == kind
    ]


def _flagged(q: str, ans: str) -> list[str]:
    srcs = DATA["sources"][q]
    chk = check_answer(ans, len(srcs), srcs, PEOPLE, today=TODAY)
    return [s.status for s in chk.sentences if s.status in FLAGGED]


@pytest.mark.parametrize(("q", "name", "ans"), _cases("ok"), ids=lambda x: str(x)[:30])
def test_correct_answers_are_never_flagged(q: str, name: str, ans: str) -> None:
    assert _flagged(q, ans) == [], name


@pytest.mark.parametrize(
    ("q", "name", "ans"),
    [c for c in _cases("fab") if c[1].startswith("N-")],
    ids=lambda x: str(x)[:30],
)
def test_wrong_numbers_are_flagged(q: str, name: str, ans: str) -> None:
    if name in BY_DESIGN:
        assert _flagged(q, ans) == [], name
    else:
        assert _flagged(q, ans) == ["number_missing"], name


STATS = [
    "Summary, November\n19 tasks done. Actual time was 125% of the estimate: 28h 40m logged against 23h estimated. Meetings: 14h 30m of 189h (8%).",
    "Retrieval benchmark\nRecall@10: BM25 0.62, dense 0.66, hybrid 0.73. Improved recall@10 by 11 percent. Report dated 2026-12-03 16:00, 30 min.",
    "Retrieval Platform\n9 tasks done, 12h 36m logged.",
    "Model Evaluation\n8 tasks done, 14h 46m logged.",
    "Recall table\nRecall@10: BM25 0.62, dense 0.66, hybrid 0.73.",
]


@pytest.mark.parametrize(
    ("claim", "cites", "arithmetic"),
    [
        ("Work took 25% longer than estimated [1].", [0], "125% − 100% = 25%"),
        ("You logged 5h 40m more than estimated [1].", [0], "28h 40m − 23h = 5h 40m"),
        ("Hybrid is 0.11 higher than BM25 on recall@10 [5].", [4], "0.73 − 0.62 = 0.11"),
        (
            "Hybrid beat BM25 by 11 points (0.73 vs 0.62) [2].",
            [1],
            "(0.73 − 0.62) × 100 = 11 points",
        ),
        ("17 tasks done across both projects [3][4].", [2, 3], "9 + 8 = 17"),
        ("Both projects together took 27h 22m [3][4].", [2, 3], "12h 36m + 14h 46m = 27h 22m"),
    ],
)
def test_derived_numbers_with_a_cue_show_their_arithmetic(
    claim: str, cites: list[int], arithmetic: str
) -> None:
    got = check_numbers(claim, [STATS[i] for i in cites], today=TODAY)
    assert got.missing == [] and arithmetic in got.derived


@pytest.mark.parametrize(
    "claim",
    [
        "Meetings took 92% of working time [1].",  # 100 - 8, no arithmetic cue
        "Recall improved by 89 percent [2].",  # 100 - 11 needs "left/less/shorter"
        "Logged 51h 40m in total [1].",  # 23h + 28h40m are in one source
        "The goal has 59 tasks done [1].",
        "Recall improved by 21% [2].",  # 10 + 11: the 10 of recall@10 is a name, not a number
        "Recall improved by only 1% [2].",
        "The meeting lasted 1800 minutes [2].",  # 30 x 60
        "The meeting lasted 30 hours [2].",  # units differ: 30 min in the source
        "Two of three are below target [1][2].",  # 1 + 1 without a cue
    ],
)
def test_derived_numbers_without_a_cue_or_matching_units_are_flagged(claim: str) -> None:
    n = [int(c) - 1 for c in __import__("re").findall(r"\[(\d)\]", claim)]
    assert check_numbers(claim, [STATS[i] for i in n], today=TODAY).missing, claim


def test_one_years_and_weekdays_are_checked() -> None:
    src = [
        "Promotion evidence\nMeeting on 2026-12-03 16:00, 30 min. 2 meetings with Priya in 2026."
    ]
    assert missing_numbers("You met Priya in 2026.", src, today=TODAY) == []
    assert missing_numbers("You led it in 2024.", src, today=TODAY) == ["2024"]
    assert missing_numbers("Last met in December 2025.", src, today=TODAY) == ["2025"]
    assert missing_numbers("Only one meeting with Priya.", src, today=TODAY) == ["1"]
    assert missing_numbers("One of the meetings was about hiring.", src, today=TODAY) == []
    assert missing_numbers("Two meetings with Priya.", src, today=TODAY) == []
    assert missing_numbers("On Thursday 3 December.", src, today=TODAY) == []
    assert missing_numbers("On Friday 3 December.", src, today=TODAY) == ["Friday 3 December"]
    assert missing_numbers("Held 3 December, Friday.", src, today=TODAY) != []


def test_relative_dates_are_resolved_against_today() -> None:
    src = [
        "Promotion evidence\nMeeting on 2026-12-03 16:00, 30 min.",
        "ADR scope\nMeeting on 2026-11-30 10:30.",
    ]
    assert missing_numbers("You met 3 days ago.", src[:1], today=TODAY) == []
    assert missing_numbers("You met six days ago, on 30 November.", src[1:], today=TODAY) == []
    assert missing_numbers("You met 4 days ago.", src[:1], today=TODAY) == ["4 days ago"]
    assert missing_numbers("You met 3 days ago, on 30 November.", src, today=TODAY) != []
    assert missing_numbers("You met 3 days ago.", src[:1]) == ["3 days ago"]  # no "today" known


def test_check_answer_counts_a_paragraph_end_citation_only_for_plain_sentences() -> None:
    srcs = ["Meeting\nOn 2026-12-03 with Priya, 30 min.", "Note\nThe weekly sync went well."]
    text = "Priya approved your promotion. Marcus resigned last week. You last met Priya on 3 December [1]."
    chk = check_answer(text, 2, srcs, PEOPLE, today=TODAY)
    assert (chk.factual, chk.cited_sentences, chk.uncited) == (3, 1, 2)
    assert [s.status for s in chk.sentences] == ["uncited", "uncited", "cited"]
    plain = check_answer("That went well. The sync was friendly [2].", 2, srcs, PEOPLE, today=TODAY)
    assert (plain.factual, plain.cited_sentences, plain.shared, plain.uncited) == (2, 1, 1, 0)
    assert plain.sentences[0].shared and plain.attention == 0
    # a bullet list is never shared, and a number is never covered by a neighbour
    chk = check_answer("You met 3 times. The sync was friendly [2].", 2, srcs, PEOPLE)
    assert chk.uncited == 1


def test_review_drafts_show_arithmetic_and_flag_unsupported_numbers() -> None:
    items = {"S1": STATS[0], "S3": STATS[2], "S4": STATS[3], "M1": "Meetings: 14h 30m of 189h (8%)"}
    raw = {
        "highlights": [
            "Work took 25% longer than estimated [S1]",
            "Completed 17 tasks across Retrieval Platform and Model Evaluation [S3][S4]",
            "Meetings took 92% of working time [M1]",
            "Logged 51h 40m in total [S1]",
        ]
    }
    got = check_draft(raw, items, "November 2026", TODAY)
    assert list(got.flags) == [raw["highlights"][2], raw["highlights"][3]]
    assert got.derived[raw["highlights"][0]] == "125% − 100% = 25%"
    assert got.derived[raw["highlights"][1]] == "9 + 8 = 17"
