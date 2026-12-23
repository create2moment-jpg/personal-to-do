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
