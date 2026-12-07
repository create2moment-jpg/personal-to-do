"""QA round 5 for notes: numbered copies made on the server, #tags shown on the note."""

from __future__ import annotations

import threading

from fastapi.testclient import TestClient

from ppos.bootstrap import Container


def test_a_copy_is_numbered_on_the_server(container: Container) -> None:
    n = container.notes
    n.create(title="Plan", body="x")
    titles = [n.create_copy("Plan", "my copy", "typed").title for _ in range(3)]
    assert titles == ["Plan (my copy)", "Plan (my copy 2)", "Plan (my copy 3)"]
    assert n.create_copy("Plan", "unsaved copy").title == "Plan (unsaved copy)"
    assert (
        n.create_copy("plan  ", "my copy").title == "plan (my copy 4)"
    )  # compared the way [[links]] are


def test_copies_made_at_the_same_moment_never_share_a_title(container: Container) -> None:
    n = container.notes
    made: list[str] = []
    lock = threading.Lock()

    def copy() -> None:
        title = n.create_copy("Race", "my copy", "typed").title
        with lock:
            made.append(title)

    threads = [threading.Thread(target=copy) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(made) == 8
    assert len(set(made)) == 8


def test_the_api_numbers_a_copy_and_returns_inline_tags(client: TestClient) -> None:
    first = client.post(
        "/api/notes", json={"title": "Doc", "copy_label": "my copy", "body": "see #inlinetagx"}
    ).json()
    second = client.post(
        "/api/notes", json={"title": "Doc", "copy_label": "my copy", "body": "b"}
    ).json()
    assert (first["title"], second["title"]) == ("Doc (my copy)", "Doc (my copy 2)")
    assert client.get(f"/api/notes/{first['id']}").json()["inline_tags"] == ["inlinetagx"]
    assert client.get(f"/api/notes/{second['id']}").json()["inline_tags"] == []
