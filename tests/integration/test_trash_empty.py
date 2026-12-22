"""Emptying a trash removes exactly what the person was shown, never more (B-085)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from ppos.application.trash import plan_empty, require_same_stamp
from ppos.bootstrap import Container
from ppos.domain.book import NodeKind
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError, ValidationError

T0 = "2026-11-24T09:00:00+00:00"
T1 = "2026-11-24T09:05:00+00:00"


def _page(container: Container, book_id: str, title: str) -> str:
    return container.book.create_node(book_id, NodeKind.PAGE, title).id


# -- the shared rule ---------------------------------------------------------------------------
def test_plan_empty_takes_what_was_shown_and_skips_what_came_later() -> None:
    entries = [("a", T0), ("b", T0), ("late", T1)]
    plan = plan_empty(entries, T0, expect=2)
    assert plan.delete == ["a", "b"] and plan.skipped == ["late"]


def test_plan_empty_refuses_when_the_shown_set_changed() -> None:
    # one of the two shown items was restored and another deleted since: same count at the
    # server, but the later one is not part of what was shown
    with pytest.raises(ConflictError):
        plan_empty([("a", T0), ("late", T1)], T0, expect=2)
    with pytest.raises(ConflictError):
        plan_empty([("a", T0)], T0, expect=2)
    with pytest.raises(ConflictError):
        plan_empty([("a", T0), ("b", T0)], T0, expect=1)


def test_a_single_delete_forever_checks_the_stamp() -> None:
    require_same_stamp("x", T0, None)  # not asked: allowed
    require_same_stamp("x", T0, "2026-11-24T11:00:00+02:00")  # the same instant
    with pytest.raises(ConflictError):
        require_same_stamp("x", T1, T0)


# -- every trash behaves the same --------------------------------------------------------------
def test_notes_empty_keeps_a_note_deleted_after_the_list_and_refuses_a_swap(
    container: Container, clock: FixedClock
) -> None:
    n = container.notes
    a, b = n.create(title="A", body="x"), n.create(title="B", body="x")
    n.delete(a.id)
    n.delete(b.id)
    snapshot = clock.now().isoformat()  # the list the person looked at: A and B
    clock.advance(minutes=5)
    late = n.create(title="Late", body="x")
    n.delete(late.id)  # trashed after the list was made
    assert n.empty_trash(snapshot, 2) == {"removed": 2, "skipped": 1}
    assert [t["title"] for t in n.trashed()] == ["Late"]  # still restorable

    c = n.create(title="C", body="x")
    n.delete(c.id)
    snap2 = clock.now().isoformat()
    n.restore_deleted(c.id)  # restored in another tab ...
    d = n.create(title="D", body="x")
    clock.advance(minutes=1)
    n.delete(d.id)  # ... and another one deleted: same count, different set
    with pytest.raises(ConflictError):
        n.empty_trash(snap2, 2)
    assert {t["title"] for t in n.trashed()} == {"Late", "D"}  # nothing changed


def test_delete_forever_refuses_an_item_deleted_again(
    container: Container, clock: FixedClock
) -> None:
    n = container.notes
    a = n.create(title="A", body="x")
    n.delete(a.id)
    stamp = n.trashed()[0]["deleted_at"]
    n.restore_deleted(a.id)
    clock.advance(minutes=1)
    n.delete(a.id)  # deleted again, later
    with pytest.raises(ConflictError):
        n.purge_deleted(a.id, stamp)
    assert n.trash_count() == 1
    n.purge_deleted(a.id, n.trashed()[0]["deleted_at"])
    assert n.trash_count() == 0


def test_tasks_empty_keeps_tasks_deleted_after_the_list(
    container: Container, clock: FixedClock
) -> None:
    t = container.tasks
    a = t.create("A")
    t.delete(a.id)
    snapshot = clock.now().isoformat()
    clock.advance(minutes=5)
    late = t.create("Late")
    t.delete(late.id)
    assert t.empty_trash(snapshot, 1) == {"removed": 1, "skipped": 1}
    assert [x.id for x in t.trash()] == [late.id]
    with pytest.raises(ConflictError):
        t.purge(late.id, snapshot)  # not the stamp the list showed


def test_emptying_one_books_trash_leaves_the_other_books_alone(
    container: Container, clock: FixedClock
) -> None:
    book = container.book
    a, b = book.create_book("A"), book.create_book("B")
    pa, pb = _page(container, a.id, "In A"), _page(container, b.id, "In B")
    book.delete_node(pa)
    book.delete_node(pb)
    now = clock.now().isoformat()
    assert book.empty_trash(a.id, until=now, expect=1) == {"removed": 1, "skipped": 0}
    assert book.trashed(a.id) == []
    assert [t["id"] for t in book.trashed(b.id)] == [pb]  # still there, restorable
    assert book.restore_deleted(pb).id == pb


def test_a_book_trash_needs_a_book_and_the_numbers_that_were_shown(
    container: Container, clock: FixedClock
) -> None:
    book = container.book
    a = book.create_book("A")
    book.delete_node(_page(container, a.id, "One"))
    shown = clock.now().isoformat()
    with pytest.raises(ValidationError):
        book.empty_trash(until=shown, expect=1)  # which book?
    with pytest.raises(ConflictError):
        book.empty_trash(a.id, until=shown, expect=2)
    assert book.trash_count(a.id) == 1  # nothing was removed
    assert book.empty_trash(a.id, until=shown, expect=1)["removed"] == 1


def test_pages_of_a_deleted_book_are_listed_restorable_and_removable(
    container: Container, clock: FixedClock
) -> None:
    book = container.book
    gone, keep = book.create_book("Gone"), book.create_book("Keep")
    p1, p2 = _page(container, gone.id, "Lost 1"), _page(container, gone.id, "Lost 2")
    other = _page(container, keep.id, "Other")
    for p in (p1, p2, other):
        book.delete_node(p)
    book.delete_book(gone.id)
    assert book.trash_count(orphaned=True) == 2
    assert {t["id"] for t in book.trashed(orphaned=True)} == {p1, p2}
    assert book.trashed(keep.id)[0]["id"] == other  # not mixed in
    back = book.restore_deleted(p1)  # comes back into a book that exists
    assert {b.id: b.title for b in book.books()}[back.book_id] == "Recovered pages"
    now = clock.now().isoformat()
    assert book.empty_trash(orphaned=True, until=now, expect=1)["removed"] == 1
    assert book.trash_count(keep.id) == 1


# -- over HTTP ---------------------------------------------------------------------------------
def test_the_trash_lists_page_count_and_carry_a_snapshot(client: TestClient) -> None:
    ids = []
    for i in range(5):
        n = client.post("/api/notes", json={"title": f"N{i}", "body": "x"}).json()
        client.delete(f"/api/notes/{n['id']}")
        ids.append(n["id"])
    first = client.get("/api/notes/trash?limit=2").json()
    assert first["total"] == 5 and len(first["items"]) == 2 and first["snapshot"]
    second = client.get("/api/notes/trash?limit=2&offset=2").json()
    assert not {i["id"] for i in first["items"]} & {i["id"] for i in second["items"]}
    one = client.get(f"/api/notes/trash?ids={ids[0]}").json()
    assert [i["id"] for i in one["items"]] == [ids[0]]  # found whatever page it is on

    for i in range(4):
        t = client.post("/api/tasks", json={"title": f"T{i}"}).json()
        client.delete(f"/api/tasks/{t['id']}")
    tp = client.get("/api/tasks/trash?limit=3").json()
    assert (tp["roots"], tp["total"], len(tp["items"])) == (4, 4, 3) and tp["snapshot"]


def test_the_empty_endpoints_refuse_with_409_and_change_nothing(client: TestClient) -> None:
    n = client.post("/api/notes", json={"title": "N", "body": "x"}).json()
    client.delete(f"/api/notes/{n['id']}")
    t = client.post("/api/tasks", json={"title": "T"}).json()
    client.delete(f"/api/tasks/{t['id']}")
    book = client.post("/api/books", json={"title": "B"}).json()
    other = client.post("/api/books", json={"title": "C"}).json()
    for bk, title in ((book, "P"), (other, "Q")):
        pg = client.post(
            "/api/book-nodes",
            json={"book_id": bk["id"], "kind": "page", "title": title, "body": "t"},
        ).json()
        client.delete(f"/api/book-nodes/{pg['id']}")
    notes = client.get("/api/notes/trash").json()
    tasks = client.get("/api/tasks/trash").json()
    books = client.get(f"/api/book-trash?book_id={book['id']}").json()

    assert (
        client.delete(
            "/api/notes/trash", params={"until": notes["snapshot"], "expect": 9}
        ).status_code
        == 409
    )
    assert (
        client.delete(
            "/api/tasks/trash", params={"until": tasks["snapshot"], "expect": 9}
        ).status_code
        == 409
    )
    shown = {"until": books["snapshot"]}
    bad = {"book_id": book["id"], **shown, "expect": 9}
    assert client.delete("/api/book-trash", params=bad).status_code == 409
    assert client.delete("/api/book-trash", params={**shown, "expect": 1}).status_code == 422
    assert client.delete("/api/notes/trash?expect=1").status_code == 422  # until is required
    assert client.get("/api/notes/trash").json()["total"] == 1
    assert client.get("/api/tasks/trash").json()["total"] == 1

    ok = {"removed": 1, "skipped": 0}
    assert (
        client.delete("/api/notes/trash", params={"until": notes["snapshot"], "expect": 1}).json()
        == ok
    )
    assert (
        client.delete("/api/tasks/trash", params={"until": tasks["snapshot"], "expect": 1}).json()
        == ok
    )
    good = {"book_id": book["id"], **shown, "expect": 1}
    assert client.delete("/api/book-trash", params=good).json() == ok
    assert client.get(f"/api/book-trash?book_id={other['id']}").json()["total"] == 1
