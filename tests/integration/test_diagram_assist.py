"""Smart drawing, step 3: the local model writes only the text of a drawing; nothing is stored."""

from typing import Any

from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.domain.diagram_draft import MAX_SOURCE, draft_text, proposals
from tests.integration.test_brainstorm import Seen, ai, seen  # noqa: F401


def _board(client: TestClient) -> str:
    bid = client.post("/api/boards", json={"title": "Secret plans"}).json()["id"]
    note = {"id": "s1", "kind": "sticky", "x": 0, "y": 0, "w": 100, "h": 100, "text": "PAYROLL"}
    assert client.post(f"/api/boards/{bid}/changes", json={"upserts": [note]}).status_code == 200
    return str(bid)


def _draft(client: TestClient, bid: str, **body: str) -> Any:
    return client.post(f"/api/boards/{bid}/diagram/draft", json={"wish": "ship it", **body})


def test_only_the_wish_and_the_drawing_reach_the_model(
    client: TestClient,
    ai: Container,  # noqa: F811
    seen: Seen,  # noqa: F811
) -> None:
    bid = _board(client)
    r = _draft(client, bid, current="A -> B")
    assert r.status_code == 200 and r.json()["text"].startswith("Start -> Check?")
    assert "ship it" in seen.prompts[0] and "A -> B" in seen.prompts[0]
    assert "PAYROLL" not in seen.prompts[0] and "Secret plans" not in seen.prompts[0]
    assert "could not be read" not in seen.prompts[0]
    assert _draft(client, bid, error='Line 1 "x": no').status_code == 200
    assert 'could not be read: Line 1 "x": no' in seen.prompts[1]
    # nothing on the board changed
    assert [i["id"] for i in client.get(f"/api/boards/{bid}").json()["items"]] == ["s1"]


def test_suggestions_are_at_most_three(client: TestClient, ai: Container) -> None:  # noqa: F811
    bid = _board(client)
    r = client.post(f"/api/boards/{bid}/diagram/suggest", json={"current": "A -> Done"})
    assert r.status_code == 200
    assert [p["title"] for p in r.json()["proposals"]] == [
        "Add a review step", "Broken", "Run it to the right",
    ]  # fmt: skip


def test_unusable_and_away(client: TestClient, ai: Container, seen: Seen) -> None:  # noqa: F811
    bid = _board(client)
    seen.answer = "  \n"
    assert _draft(client, bid).status_code == 502
    seen.answer = "x" * (MAX_SOURCE + 1)
    assert _draft(client, bid).status_code == 502
    ai.ai.apply(type(ai.ai.config)(enabled=False))
    assert _draft(client, bid).status_code == 503


def test_never_for_a_locked_board(
    client: TestClient,
    ai: Container,  # noqa: F811
    seen: Seen,  # noqa: F811
) -> None:
    bid = _board(client)
    assert client.post("/api/lock/setup", json={"password": "correct horse 1"}).status_code < 300
    assert client.post(f"/api/boards/{bid}/lock", json={}).status_code < 300
    for r in (
        _draft(client, bid),
        client.post(f"/api/boards/{bid}/diagram/suggest", json={"current": "A -> B"}),
    ):
        assert r.status_code >= 400
    assert seen.prompts == []


def test_taking_the_wrapping_off() -> None:
    assert draft_text("Sure:\n```text\nA -> B\n```\nHope it helps") == "A -> B"
    assert draft_text("A\n  B") == "A\n  B"
    assert draft_text("```\n```") is None
    assert proposals("no heads at all") == []
    assert proposals("=== one\nA -> B\n=== same\nA -> B") == [("one", "A -> B")]
