"""Cycle 7 (notes, Prompt Book): long titles never block a save; a retry is not a second copy."""

from __future__ import annotations

from fastapi.testclient import TestClient

from ppos.application.idempotency import MAX_TITLE, RecentCreates, fit_title
from ppos.bootstrap import Container
from ppos.domain.book import NodeKind


def test_fit_title_cuts_the_base_and_keeps_the_label() -> None:
    assert fit_title("Short", " (my copy)") == "Short (my copy)"
    long = "x" * 400
    out = fit_title(long, " (my copy 12)")
    assert len(out) == MAX_TITLE and out.endswith(" (my copy 12)")


def test_a_copy_of_a_long_page_title_fits_and_can_be_edited(container: Container) -> None:
    b = container.book.create_book("Long")
    base = "t" * 298
    page = container.book.create_node(b.id, NodeKind.PAGE, base, body="x")
    copy = container.book.create_node(b.id, NodeKind.PAGE, base, body="y", copy_label="my copy")
    assert len(copy.title) <= MAX_TITLE and copy.title.endswith(" (my copy)")
    again = container.book.create_node(b.id, NodeKind.PAGE, base, body="z", copy_label="my copy")
    assert again.title != copy.title and len(again.title) <= MAX_TITLE
    # editing the body, and the title as it is, is accepted
    saved = container.book.update_node(copy.id, {"title": copy.title, "body": "more"})
    assert saved.body == "more" and page.title == base


def test_the_api_cuts_a_too_long_title_on_create_instead_of_refusing(client: TestClient) -> None:
    book = client.post("/api/books", json={"title": "B"}).json()
    r = client.post(
        "/api/book-nodes",
        json={"book_id": book["id"], "kind": "page", "title": "q" * 450, "body": "kept"},
    )
    assert r.status_code == 201
    assert len(r.json()["title"]) <= MAX_TITLE
    copy = client.post(
        "/api/book-nodes",
        json={"book_id": book["id"], "kind": "page", "title": "q" * 450, "copy_label": "my copy"},
    )
    assert copy.status_code == 201 and len(copy.json()["title"]) <= MAX_TITLE
    # a title over the limit in a save is still a clear 422 (the web page cuts it before sending)
    bad = client.patch(f"/api/book-nodes/{r.json()['id']}", json={"title": "z" * 301, "body": "n"})
    assert bad.status_code == 422


def test_a_long_note_title_copy_fits(client: TestClient) -> None:
    r = client.post("/api/notes", json={"title": "n" * 369, "copy_label": "my copy", "body": "b"})
    assert r.status_code == 201 and len(r.json()["title"]) <= MAX_TITLE
    assert r.json()["title"].endswith(" (my copy)")


def test_a_retried_page_copy_with_the_same_key_is_not_made_twice(client: TestClient) -> None:
    book = client.post("/api/books", json={"title": "Idem"}).json()
    body = {
        "book_id": book["id"],
        "kind": "page",
        "title": "Draft",
        "copy_label": "unsaved copy",
        "body": "my text",
        "client_key": "key-aaaa-0001",
    }
    first = client.post("/api/book-nodes", json=body).json()
    second = client.post("/api/book-nodes", json=body).json()
    assert first["id"] == second["id"]
    # another text under the same key is a new page (never swallowed), a new key too
    other = client.post("/api/book-nodes", json={**body, "body": "other text"}).json()
    assert other["id"] != first["id"] and other["body"] == "other text"
    fresh = client.post("/api/book-nodes", json={**body, "client_key": "key-aaaa-0002"}).json()
    assert fresh["id"] not in (first["id"], other["id"])
    titles = [n["title"] for n in client.get(f"/api/books/{book['id']}/tree").json()["nodes"]]
    assert len(titles) == len(set(titles)) == 3
    # deleted since: the key makes a page again instead of returning a deleted one
    client.delete(f"/api/book-nodes/{first['id']}")
    again = client.post("/api/book-nodes", json=body).json()
    assert again["id"] != first["id"]


def test_a_retried_note_copy_with_the_same_key_is_not_made_twice(client: TestClient) -> None:
    body = {
        "title": "Doc",
        "copy_label": "unsaved copy",
        "body": "text",
        "client_key": "key-note-001",
    }
    a = client.post("/api/notes", json=body).json()
    b = client.post("/api/notes", json=body).json()
    assert a["id"] == b["id"]
    c = client.post("/api/notes", json={**body, "body": "different"}).json()
    assert c["id"] != a["id"]


def test_the_recent_creates_memory_forgets_after_its_window() -> None:
    t = [0.0]
    memory = RecentCreates(now=lambda: t[0])
    memory.remember("k1", "id1")
    assert memory.get("k1") == "id1" and memory.get(None) is None
    t[0] = 10_000.0
    assert memory.get("k1") is None
