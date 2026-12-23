"""tag:, person: and in:, words spelled a bit differently, and what a search says it left out."""

import pytest

from ppos.bootstrap import Container
from ppos.domain.search_query import Filter, parse
from ppos.infrastructure.search_similar import distance


def _titles(c: Container, q: str) -> set[str]:
    return {h.title for h in c.search(q)}


@pytest.fixture
def world(container: Container) -> Container:
    c = container
    p = c.projects.create("Apollo")
    c.tasks.create("Ship retrieval", tags=["work/search"], project_id=p.id)
    c.tasks.create("Call Priya Shah about retrieval")
    c.notes.create(title="Retrieval plan", body="with Priya Shah #work")
    c.notes.create(title="Garden", body="retrieval of bulbs", tags=["home"])
    c.boards.create("Retrieval board")
    return c


def test_parsing() -> None:
    q = parse('tag:#Work person:"Priya  Shah" -tag:old in: note:x http://a "b c" -d')
    assert q.filters == (
        Filter("tag", "work", False, "tag:#Work"),
        Filter("person", "priya shah", False, 'person:"Priya  Shah"'),
        Filter("tag", "old", True, "tag:old"),
    )
    assert [t.words for t in q.wanted] == [("note",), ("x",), ("http",), ("a",), ("b", "c")]
    assert [t.words for t in q.left_out] == [("d",)]
    for odd in ('tag:"', 'person:""', 'in:"open', ":", "-:", 'tag:a"b', "tag::"):
        parse(odd)


def test_operators(world: Container) -> None:
    c = world
    assert _titles(c, "tag:work") == {"Ship retrieval", "Retrieval plan"}
    assert _titles(c, "tag:work retrieval -ship") == {"Retrieval plan"}
    assert _titles(c, "retrieval -tag:work in:notes") == {"Garden"}
    assert _titles(c, 'person:"priya shah"') == {
        "Call Priya Shah about retrieval",
        "Retrieval plan",
    }
    assert _titles(c, "person:priya in:tasks") == {"Call Priya Shah about retrieval"}
    assert _titles(c, "retrieval in:boards") == {"Retrieval board"}
    assert _titles(c, "retrieval in:apollo") == {"Ship retrieval"}
    assert _titles(c, "in:tasks in:boards retrieval") == {
        "Ship retrieval",
        "Call Priya Shah about retrieval",
        "Retrieval board",
    }
    # unknown operators and unknown places are plain words
    assert _titles(c, "in:bulbs") == set()  # "in" and "bulbs" are both looked for
    assert _titles(c, "colour:blue") == set()
    assert _titles(c, "-tag:work") == set()  # nothing asked for


def test_words_spelled_a_bit_differently(world: Container) -> None:
    c = world
    found = c.find("retreival")
    assert not found.hits
    assert {h.title for h in found.similar} >= {"Ship retrieval", "Retrieval plan"}
    assert c.find('"retreival"').similar == []  # quoted words are meant as written
    assert c.find("retrieval").similar == []  # enough was found
    assert {h.title for h in c.find("gardne").similar} == {"Garden"}
    assert {h.title for h in c.find("retreival in:boards").similar} == {"Retrieval board"}
    assert distance("abcd", "acbd", 2) == 1 and distance("abc", "xyz", 1) == 2


def test_locked_items_stay_out_and_it_is_said(world: Container) -> None:
    c = world
    c.locks.setup("correct horse")
    secret = c.notes.create(title="Zyzzyva retrieval secret", body="x", tags=["work"])
    c.notes.lock(secret.id)
    assert "Zyzzyva retrieval secret" not in _titles(c, "tag:work")
    assert c.find("zyzzyv").hits  # its title is found as before
    assert c.find("zyzzyav").similar == []  # but never by a similar word
    words = c.search_words()
    assert "work" in words.tags and "Apollo" in words.places
    said = " ".join(c.find("tag:work").notices)
    assert "left out" in said and "Zyzzyva" not in said
    assert any("title only" in n for n in c.find("retrieval").notices)


def test_cut_off_is_said(world: Container) -> None:
    for i in range(25):
        world.tasks.create(f"many {i}")
    assert any("more matches" in n for n in world.find("many").notices)
    assert any("12 words" in n for n in world.find("a b c d e f g h i j k l m").notices)
