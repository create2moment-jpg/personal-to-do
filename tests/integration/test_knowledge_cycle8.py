"""Cycle 8 (notes, Prompt Book): a page whose chapter was deleted elsewhere can still save its
text; titles are cut by character; half an emoji is a clear refusal; a note keeps its first text."""

from __future__ import annotations

from fastapi.testclient import TestClient
from httpx import Response

from ppos.application.idempotency import MAX_TITLE, cut_graphemes, fit_title
from ppos.bootstrap import Container
from ppos.domain.book import NodeKind
from tests.conftest import FixedClock


def _chapter_with_page(container: Container) -> tuple[str, str, str]:
    b = container.book.create_book("Branch")
    ch = container.book.create_node(b.id, NodeKind.CHAPTER, "Chapter")
    sec = container.book.create_node(b.id, NodeKind.SECTION, "Section", parent_id=ch.id)
    page = container.book.create_node(b.id, NodeKind.PAGE, "Inside", parent_id=sec.id, body="Base.")
    return b.id, ch.id, page.id


def test_restoring_a_page_inside_a_deleted_chapter_brings_the_chapter_back(
    container: Container,
) -> None:
    book_id, chapter, page = _chapter_with_page(container)
    container.book.delete_node(chapter)
    assert container.book.where_is(page)["state"] == "trashed"
    assert container.book.where_is(page)["root_id"] == chapter
    back = container.book.restore_deleted(page)  # only the chapter is in the trash
    assert back.id == page and back.body == "Base."
    nodes = {n.id: n for n in container.book.tree(book_id)[1]}
    assert chapter in nodes and nodes[page].parent_id is not None
    assert container.book.where_is(page)["state"] == "live"
    assert container.book.trashed(book_id) == []


def test_the_state_check_always_answers(client: TestClient) -> None:
    r = client.get("/api/book-nodes/nope/state")
    assert r.status_code == 200 and r.json()["state"] == "gone"


def test_a_copy_whose_chapter_is_deleted_goes_to_the_book_root(container: Container) -> None:
    book_id, chapter, _page = _chapter_with_page(container)
    container.book.delete_node(chapter)
    copy = container.book.create_node(
        book_id, NodeKind.PAGE, "Inside", parent_id=chapter, body="mine", copy_label="unsaved copy"
    )
    assert copy.parent_id is None and copy.body == "mine"
    # an ordinary create under a missing parent is still refused (a typo is not silently moved)
    import pytest

    from ppos.shared.errors import ValidationError

    with pytest.raises(ValidationError):
        container.book.create_node(book_id, NodeKind.PAGE, "x", parent_id=chapter)


def test_titles_are_cut_by_character_never_inside_an_emoji() -> None:
    title = "x" * 297 + "👨‍👩‍👧"  # one family emoji: seven code points
    out = fit_title(title, "")
    assert out == title or out.endswith("…")
    assert "‍" not in out[-2:] and not out.rstrip("…").endswith("‍")
    flag = "🇸🇪"
    assert cut_graphemes("ab" + flag, 3) == "ab"  # not half a flag
    assert cut_graphemes("ée", 1) == ""  # not a bare letter without its accent
    assert len(fit_title("y" * 400, " (my copy)")) == MAX_TITLE


def _raw(client: TestClient, method: str, url: str, text: str) -> Response:
    """A request whose JSON carries an escaped lone surrogate (as a browser can send)."""
    return client.request(method, url, content=text, headers={"Content-Type": "application/json"})


def test_half_an_emoji_is_a_422_not_a_500(client: TestClient) -> None:
    note = client.post("/api/notes", json={"title": "N", "body": "ok"}).json()
    r = _raw(client, "PATCH", f"/api/notes/{note['id']}", '{"body": "bad \\ud83d end"}')
    assert r.status_code == 422 and "emoji" in r.json()["detail"]
    r = _raw(client, "POST", "/api/notes", '{"title": "t\\ude00", "body": "x"}')
    assert r.status_code == 422
    book = client.post("/api/books", json={"title": "B"}).json()
    page = client.post(
        "/api/book-nodes", json={"book_id": book["id"], "kind": "page", "body": "ok"}
    ).json()
    r = _raw(client, "PATCH", f"/api/book-nodes/{page['id']}", '{"body": "\\ud83d"}')
    assert r.status_code == 422
    assert client.get(f"/api/book-nodes/{page['id']}").json()["body"] == "ok"  # nothing half-saved
    assert client.get(f"/api/notes/{note['id']}").json()["body"] == "ok"


def test_a_rating_can_be_cleared(client: TestClient) -> None:
    book = client.post("/api/books", json={"title": "B"}).json()
    page = client.post("/api/book-nodes", json={"book_id": book["id"], "kind": "page"}).json()
    assert client.patch(f"/api/book-nodes/{page['id']}", json={"rating": 4}).json()["rating"] == 4
    cleared = client.patch(f"/api/book-nodes/{page['id']}", json={"rating": None})
    assert cleared.status_code == 200 and cleared.json()["rating"] is None


def test_the_text_a_note_was_created_with_stays_in_history(
    container: Container, clock: FixedClock
) -> None:
    n = container.notes
    note = n.create(title="Draft", body="Created with this.")
    clock.advance(seconds=10)
    n.update(note.id, {"body": "Edit one"})
    clock.advance(seconds=10)
    n.update(note.id, {"body": "Totally different now"})
    versions = {v.version: v.body for v in n.versions(note.id)}
    assert versions[1] == "Created with this."
    assert versions[2] == "Totally different now"  # the two edits share one editing window
    # a note created empty has nothing worth keeping as a version of its own
    empty = n.create(title="Blank", body="")
    clock.advance(seconds=5)
    n.update(empty.id, {"body": "typed"})
    assert [v.version for v in n.versions(empty.id)] == [1]


def test_the_ai_status_names_the_model_before_any_call(client: TestClient) -> None:
    st = client.get("/api/ai/status").json()
    assert "model" in st  # a disabled test setup answers; the fake server answers in the e2e run
