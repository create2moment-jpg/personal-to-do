"""Lists and saved views over notes: filters, sorting, paging, previews (B-074, B-066)."""

import time
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container
from ppos.domain.note_homes import NoteFilter, NoteHome, NoteSort
from ppos.domain.notes import Note
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ValidationError


def _titles(c: Container, f: NoteFilter, **more: object) -> list[str]:
    return [n.title for n in c.notes.page(c.note_homes.query(f, **more))[0]]


def test_filters_combine(container: Container) -> None:
    c = container
    career = c.note_homes.add_area("Career")
    sub = c.note_homes.add_area("Feedback", career.id)
    p = c.projects.create("Website")
    c.notes.create("in top", "about zebras", home=NoteHome.AREA, area_id=career.id, tags=["work"])
    c.notes.create("in sub", home=NoteHome.AREA, area_id=sub.id, tags=["work/review", "2026"])
    c.notes.create("in project", project_id=p.id, tags=["work"])
    c.notes.create("inbox note")
    c.notes.create("old", "zebra", home=NoteHome.ARCHIVE)
    assert sorted(_titles(c, NoteFilter(area_id=career.id))) == ["in sub", "in top"]
    assert _titles(c, NoteFilter(home=NoteHome.INBOX)) == ["inbox note"]
    assert _titles(c, NoteFilter(tags=("work", "2026"))) == ["in sub"]
    assert _titles(c, NoteFilter(project_id=p.id)) == ["in project"]
    # the text is looked for in titles and texts; the archive stays out only when asked
    assert sorted(_titles(c, NoteFilter(text="zebra"))) == ["in top", "old"]
    assert _titles(c, NoteFilter(text="zebra"), hide_archived=True) == ["in top"]
    assert _titles(c, NoteFilter(text="n proj")) == ["in project"]  # any part of a title
    assert _titles(c, NoteFilter(text='"%_*')) == []


def test_by_person_finds_links_and_names(client: TestClient, container: Container) -> None:
    pid = client.post("/api/people-overview", json={"name": "Tom Weber"}).json()["id"]
    for title, body in [
        ("linked", "met [[Tom Weber|him]]"),
        ("named", "asked tom weber about it"),
        ("Tom Weber", ""),
        ("no", "Tom was away, Weber too"),
    ]:
        client.post("/api/notes", json={"title": title, "body": body})
    r = client.get("/api/notes", params={"person_id": pid})
    assert sorted(n["title"] for n in r.json()) == ["Tom Weber", "linked", "named"]
    assert client.get("/api/notes", params={"person_id": "nope"}).status_code == 404


def test_this_week_and_not_opened(container: Container, clock: FixedClock) -> None:
    c = container  # today is Tuesday 2026-11-24
    clock.advance(days=-300)
    old = c.notes.create("old")
    seen = c.notes.create("old but read")
    edited = c.notes.create("old but edited")
    clock.advance(days=298, hours=1)  # last Sunday
    c.notes.create("sunday")
    clock.advance(days=1)
    c.notes.create("monday")
    c.note_homes.opened(seen.id)
    c.notes.update(edited.id, {"body": "x"})
    clock.advance(days=1)
    week = NoteFilter(date_range="week")
    assert sorted(_titles(c, week)) == ["monday", "old but edited"]
    unopened = NoteFilter(date_field="opened", date_range="older_180d")
    assert _titles(c, unopened) == ["old"]
    before = c.notes.get(old.id)
    c.note_homes.opened(old.id)
    assert _titles(c, unopened) == []
    after = c.notes.get(old.id)
    assert (after.rev, after.updated_at, after.version) == (before.rev, before.updated_at, 1)
    first = NoteFilter(date_field="created", date_to=c.clock.today() - timedelta(days=100))
    assert len(_titles(c, first)) == 3
    day = c.clock.today() - timedelta(days=1)
    assert _titles(c, NoteFilter(date_from=day, date_to=day, text="mon")) == ["monday"]


def test_sorting_keeps_starred_notes_first(container: Container, clock: FixedClock) -> None:
    c = container
    ids = {}
    for t in ("banana", "Cherry", "apple"):
        ids[t] = c.notes.create(t).id
        clock.advance(minutes=1)
    c.notes.update(ids["banana"], {"body": "x"})
    every = NoteFilter()
    assert _titles(c, every) == ["banana", "apple", "Cherry"]
    assert _titles(c, every, sort=NoteSort.CREATED) == ["apple", "Cherry", "banana"]
    assert _titles(c, every, sort=NoteSort.TITLE) == ["apple", "banana", "Cherry"]
    c.notes.star(ids["Cherry"])
    assert _titles(c, every, sort=NoteSort.TITLE) == ["Cherry", "apple", "banana"]


def test_saved_views_are_kept_with_the_data(client: TestClient) -> None:
    r = client.post(
        "/api/notes/views",
        json={"name": " Work  ideas ", "filter": {"kind": "idea", "tags": ["Work"], "text": " a "}},
    )
    assert r.status_code == 201, r.text
    view = r.json()
    assert view["name"] == "Work ideas"
    assert view["filter"] == {"kind": "idea", "tags": ["work"], "text": "a"}
    r = client.patch(
        f"/api/notes/views/{view['id']}",
        json={"filter": {"home": "library", "date_field": "created", "date_range": "30d"}},
    )
    assert client.get("/api/notes/homes").json()["views"] == [r.json()]
    assert r.json()["name"] == "Work ideas" and r.json()["filter"]["date_range"] == "30d"
    bad = {"name": "x", "filter": {"date_range": "sometime"}}
    assert client.post("/api/notes/views", json=bad).status_code == 422
    assert client.delete(f"/api/notes/views/{view['id']}").status_code == 204
    assert client.delete(f"/api/notes/views/{view['id']}").status_code == 404


def test_a_view_from_a_newer_version_still_opens() -> None:
    f = NoteFilter.from_json({"home": "library", "something_new": 1})
    assert f == NoteFilter(home=NoteHome.LIBRARY)
    with pytest.raises(ValidationError):
        NoteFilter.from_json({"home": "attic"})


def test_a_list_row_has_a_preview_but_never_the_text(client: TestClient) -> None:
    client.post("/api/notes", json={"title": "Long", "body": "# Long\n\n" + "word " * 5000})
    row = client.get("/api/notes").json()[0]
    assert "body" not in row and row["preview"].startswith("word word")
    assert len(row["preview"]) <= 240 and row["home"] == "inbox"


def test_lists_stay_fast_with_5000_long_notes(container: Container, tmp_path: Path) -> None:
    c = container
    text = "\n\n".join("some words about the garden and the budget " * 10 for _ in range(20))
    with c.uow() as uow:
        for i in range(5000):
            at = c.clock.now() - timedelta(minutes=i)
            uow.notes.add(
                Note(f"n{i:05d}", f"Note {i}", at, at, body=text, tags=[f"t{i % 40}"],
                     home="inbox" if i % 3 else "library")
            )  # fmt: skip
        uow.commit()
    c.notes.tags()  # warm the caches a running app has
    limits = {
        "first page": NoteQuery(limit=100),
        "deep page": NoteQuery(limit=100, offset=4800),
        "one home": NoteQuery(limit=100, home=NoteHome.LIBRARY),
        "by title": NoteQuery(limit=100, sort=NoteSort.TITLE),
    }
    slow = {}
    for name, q in limits.items():
        start = time.perf_counter()
        rows, _total = c.notes.page(q)
        took = time.perf_counter() - start
        print(f"{name}: {took * 1000:.0f} ms")
        assert rows
        if took > 1.0:  # a generous ceiling: this machine is shared; locally each takes ~10-40 ms
            slow[name] = took
    start = time.perf_counter()
    c.note_homes.overview()
    print(f"overview: {(time.perf_counter() - start) * 1000:.0f} ms")
    assert not slow
