"""B-118: "exact words" and -word in search, and odd input that must stay harmless."""

import pytest

from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container, build_container
from ppos.infrastructure.config import Settings
from ppos.infrastructure.fts_query import has_operators, to_fts_query
from ppos.infrastructure.jobs import InlineJobRunner
from ppos.shared.clock import FixedClock

ODD = ['"', "-", '""', '-""', '" "', "- ", "-word", '-"two words"', 'a "b', 'b" a', "--x", "a - b",
       "AND OR NOT", "NEAR(a b)", "title:x", "a*", "(a", "a)", "^a", '"a" -', "col : -a", "{a}",
       "a\\", "'", "-_", "_", '"_"', 'x "_"', "x -_", "%", '"""', 'a ""b"" c']  # fmt: skip


@pytest.fixture
def c(settings: Settings, clock: FixedClock) -> Container:
    c = build_container(settings, clock, jobs=InlineJobRunner())
    c.notes.create(title="Release plan", body="The release review moves to Friday.")
    c.notes.create(title="Review notes", body="Friday was for the release. Draft only.")
    c.notes.create(title="Follow-up", body="Send the follow-up to the team.")
    return c


def titles(c: Container, q: str) -> list[str]:
    return sorted(h.title for h in c.search(q))


def test_plain_words_are_as_they_were() -> None:
    assert to_fts_query("rel rev") == '"rel"* "rev"*'
    assert to_fts_query("follow-up now") == '"follow"* "up"* "now"*'
    assert not has_operators("follow-up 2026-01-01 a - b")
    assert to_fts_query("") == ""


def test_exact_words_and_minus(c: Container) -> None:
    both = ["Release plan", "Review notes"]
    assert titles(c, "release review") == both
    assert titles(c, '"release review"') == ["Release plan"]
    assert titles(c, "release -draft") == ["Release plan"]
    assert titles(c, 'release -"release review"') == ["Review notes"]
    # a word that is left out is a whole word: half of it takes nothing away
    assert titles(c, "release -dra") == both
    assert titles(c, "follow-up") == ["Follow-up"]


def test_only_words_to_leave_out_find_nothing(c: Container) -> None:
    assert c.search("-draft") == []
    assert c.search('-"release review"') == []


@pytest.mark.parametrize("q", ODD)
def test_odd_input_is_harmless(c: Container, q: str) -> None:
    c.search(q)
    c.documents.search(q)
    with c.uow.read() as uow:
        uow.notes.page(NoteQuery(text=q))


def test_the_notes_filter_reads_the_same_way(c: Container) -> None:
    def found(text: str) -> list[str]:
        with c.uow.read() as uow:
            return sorted(n.title for n in uow.notes.page(NoteQuery(text=text)))

    assert found('"release review"') == ["Release plan"]
    assert found("release -draft") == ["Release plan"]
    assert found("-draft") == []
    assert found("releas") == ["Release plan", "Review notes"]
    assert found('"') == []


def test_a_task_is_searched_the_same_way(c: Container) -> None:
    c.tasks.create("Order the venue chairs")
    c.tasks.create("Order chairs for the venue")
    assert titles(c, '"venue chairs"') == ["Order the venue chairs"]


def test_a_times_sign_between_numbers_is_found_however_it_is_written(c: Container) -> None:
    # typing "1920x1080" in a note was stored as "1920×1080" for a while
    c.notes.create(title="Sign", body="Screen of 1920×1080, part AB12×34, a box of 20 × 30 cm")
    c.notes.create(title="Letter", body="Screen of 1920x1080, part AB12x34, a box of 20 x 30 cm")
    for q in ("1920x1080", "1920×1080", "1920X1080", '"1920x1080"', '"1920×1080"', "AB12x34",
              "ab12×34", "screen 1920x10", "part AB12x34 screen", "20 x 30", "20 × 30",
              '"20 x 30 cm"', '"20 × 30 cm"'):  # fmt: skip
        assert titles(c, q) == ["Letter", "Sign"], q
    assert titles(c, "screen -1920x1080") == titles(c, 'screen -"1920×1080"') == []
    assert titles(c, "20x31") == titles(c, "x 1080") == []
    c.tasks.create("Order 10x20x30 boxes")
    assert titles(c, "10×20×30") == ["Order 10x20x30 boxes"]
