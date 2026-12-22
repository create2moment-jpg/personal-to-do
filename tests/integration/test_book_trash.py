"""Prompt Book: numbered copies are made on the server, and a deleted page can be brought back."""

from __future__ import annotations

import threading
from pathlib import Path

from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.domain.book import NodeKind
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR
from ppos.infrastructure.db import connect


def test_copies_are_numbered_on_the_server_even_when_made_at_once(container: Container) -> None:
    b = container.book.create_book("Copies")
    page = container.book.create_node(b.id, NodeKind.PAGE, "Draft", body="x")
    made: list[str] = []

    def make() -> None:
        n = container.book.create_node(
            b.id, NodeKind.PAGE, "Draft", body="y", copy_label="unsaved copy"
        )
        made.append(n.title)

    threads = [threading.Thread(target=make) for _ in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert len(set(made)) == 8
    assert "Draft (unsaved copy)" in made and "Draft (unsaved copy 2)" in made
    assert page.title == "Draft"


def test_a_deleted_chapter_comes_back_with_its_pages_and_history(container: Container) -> None:
    book = container.book
    b = book.create_book("Trash")
    ch = book.create_node(b.id, NodeKind.CHAPTER, "Chapter")
    pg = book.create_node(b.id, NodeKind.PAGE, "Page", parent_id=ch.id, body="one")
    book.update_node(pg.id, {"body": "two"})
    rev = book.node(pg.id).rev
    book.delete_node(ch.id)
    assert book.tree(b.id)[1] == []
    assert [t["id"] for t in book.trashed(b.id)] == [ch.id]
    back = book.restore_deleted(ch.id)
    assert back.id == ch.id and book.trashed(b.id) == []
    got = book.node(pg.id)
    assert (got.body, got.rev, got.parent_id) == ("two", rev, ch.id)
    assert len(book.versions(pg.id)) >= 1


def test_a_page_whose_parent_is_gone_comes_back_at_the_top(container: Container) -> None:
    book = container.book
    b = book.create_book("Trash")
    ch = book.create_node(b.id, NodeKind.CHAPTER, "Chapter")
    pg = book.create_node(b.id, NodeKind.PAGE, "Page", parent_id=ch.id, body="one")
    book.delete_node(pg.id)
    book.delete_node(ch.id)
    assert book.restore_deleted(pg.id).parent_id is None


def test_trash_api(client: TestClient) -> None:
    b = client.post("/api/books", json={"title": "Prompts"}).json()
    pg = client.post(
        "/api/book-nodes",
        json={"book_id": b["id"], "kind": "page", "title": "Keep me", "body": "text"},
    ).json()
    assert client.delete(f"/api/book-nodes/{pg['id']}").status_code == 204
    assert client.get(f"/api/book-nodes/{pg['id']}").status_code == 404
    assert [
        t["title"] for t in client.get(f"/api/book-trash?book_id={b['id']}").json()["items"]
    ] == ["Keep me"]
    r = client.post(f"/api/book-trash/{pg['id']}/restore")
    assert r.status_code == 200 and r.json()["body"] == "text"
    assert client.get(f"/api/book-trash?book_id={b['id']}").json()["items"] == []
    assert client.post(f"/api/book-trash/{pg['id']}/restore").status_code == 404
    copy = client.post(
        "/api/book-nodes",
        json={"book_id": b["id"], "kind": "page", "title": "Keep me", "copy_label": "my copy"},
    ).json()
    assert copy["title"] == "Keep me (my copy)"


def test_migration_book_trash_reverses(tmp_path: Path) -> None:
    conn = connect(tmp_path / "m.db")
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    mine = next(m for m in migrations if m.name.endswith("book_trash"))
    mig.upgrade(conn, migrations)
    assert conn.execute("SELECT count(*) FROM book_trash").fetchone()[0] == 0
    newer = len([m for m in migrations if m.version >= mine.version])
    mig.downgrade(conn, migrations, steps=newer)  # this one and anything added after it
    assert not conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'book_trash'").fetchone()
    mig.upgrade(conn, migrations)  # and forward again
    assert conn.execute("SELECT count(*) FROM book_trash").fetchone()[0] == 0


def test_deleted_pages_stay_until_the_trash_is_emptied(container: Container, clock) -> None:  # type: ignore[no-untyped-def]
    book = container.book
    b = book.create_book("B")
    page = book.create_node(b.id, NodeKind.PAGE, "Old page")
    book.delete_node(page.id)
    clock.advance(days=400)
    other = book.create_node(b.id, NodeKind.PAGE, "Another")
    book.delete_node(other.id)  # deleting must not sweep older entries
    assert {t["id"] for t in book.trashed(b.id)} == {page.id, other.id}
    assert book.empty_trash(b.id, until=container.clock.now().isoformat(), expect=2)["removed"] == 2
    assert book.trashed(b.id) == []
