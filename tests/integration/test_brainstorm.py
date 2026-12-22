"""B-060: the local model proposes themes, ideas and a summary; nothing changes until approved."""

import importlib.util
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field, replace
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.ai.runtime import LLMConfig
from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container

_spec = importlib.util.spec_from_file_location(
    "fake_llm", Path(__file__).parents[2] / "scripts" / "fake_llm.py"
)
assert _spec and _spec.loader
fake_llm = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fake_llm)


class Quiet(fake_llm.Handler):  # type: ignore[name-defined, misc]
    def log_message(self, *args: object) -> None:
        pass


@dataclass
class Seen:
    """What the model was sent, and an answer to give instead of the fake model's."""

    prompts: list[str] = field(default_factory=list)
    answer: str | None = None


@pytest.fixture
def seen() -> Seen:
    return Seen()


@pytest.fixture
def ai(client: TestClient, seen: Seen, monkeypatch: pytest.MonkeyPatch) -> Iterator[Container]:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    c: Container = client.app.state.container  # type: ignore[attr-defined]
    url = f"http://127.0.0.1:{srv.server_port}/v1"
    c.ai.apply(LLMConfig(enabled=True, base_url=url))
    generate = c.ai.generate

    def spy(system: str, user: str, **kw: Any) -> Any:
        seen.prompts.append(user)
        r = generate(system, user, **kw)
        return r if seen.answer is None else replace(r, text=seen.answer)

    monkeypatch.setattr(c.ai, "generate", spy)
    yield c
    srv.shutdown()


def _sticky(iid: str, text: str, y: float = 0, **kw: Any) -> dict[str, Any]:
    return {"id": iid, "kind": "sticky", "text": text, "x": 20, "y": y, "w": 180, "h": 80} | kw


def _board(c: Container) -> str:
    b = c.boards.create("Summer party")
    c.boards.apply_changes(
        b.id,
        [
            {"id": "f", "kind": "frame", "text": "Ideas", "w": 900, "h": 600},
            _sticky("a", "Food: tacos", 20),
            _sticky("b", "Food: 40 cakes", 120),
            _sticky("c", "Music: a band", 220),
            _sticky("d", "Music: a DJ", 320),
            _sticky("p", "Pinned rule", 420, style={"pinned": True}),
            _sticky("out", "Weather plan", 2000),
        ],
        [],
    )
    return b.id


def _state(c: Container, bid: str) -> Any:
    d = c.boards.get(bid)
    return d.board.version, d.items, c.notes.find(NoteQuery())


def test_themes_are_proposed_then_applied_and_undone(
    client: TestClient, ai: Container, seen: Seen
) -> None:
    bid = _board(ai)
    before = _state(ai, bid)
    r = client.post(f"/api/boards/{bid}/brainstorm/themes", json={"frame_id": "f"})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["themes"] == [
        {"name": "Food", "item_ids": ["a", "b"]},
        {"name": "Music", "item_ids": ["c", "d"]},
    ]
    assert p["read"] == 4 and p["ungrouped"] == []
    assert "Pinned rule" not in seen.prompts[-1] and "Weather" not in seen.prompts[-1]
    assert _state(ai, bid) == before  # only a proposal

    url = f"/api/boards/{bid}/outcomes/themes"
    made = client.post(url, json={"key": "key-0001", "themes": p["themes"][:1]}).json()
    assert made["moved"] == ["a", "b"] and len(made["item_ids"]) == 1
    client.post("/api/boards/outcomes/undo", json={"undo": made["undo"]})
    after = {i.id: (i.x, i.y, i.text) for i in ai.boards.get(bid).items}
    assert after == {i.id: (i.x, i.y, i.text) for i in before[1]}


def test_ideas_for_the_whole_board(client: TestClient, ai: Container, seen: Seen) -> None:
    bid = _board(ai)
    before = _state(ai, bid)
    p = client.post(f"/api/boards/{bid}/brainstorm/ideas", json={"count": 2}).json()
    assert [i["text"].split(":")[0] for i in p["ideas"]] == ["Try the opposite of"] * 2
    shown = {s["item_id"]: s["text"] for s in p["sources"]}
    assert all(set(i["item_ids"]) <= set(shown) for i in p["ideas"])
    assert "Suggest 2 more ideas" in seen.prompts[-1] and "Weather" in seen.prompts[-1]
    assert _state(ai, bid) == before


def test_a_summary_cites_its_stickies(client: TestClient, ai: Container, seen: Seen) -> None:
    bid = _board(ai)
    ai.boards.apply_changes(
        bid, [{"id": "m", "kind": "comment", "to_id": "b", "text": "too many?"}], []
    )
    before = _state(ai, bid)
    p = client.post(f"/api/boards/{bid}/brainstorm/summary", json={"item_ids": ["a", "b"]}).json()
    assert p["title"] == "Summary: Summer party"
    first, second, invented = p["points"]
    assert first == {"text": "Food: tacos", "item_ids": ["a"], "flag": None}
    assert "[2] Food: 40 cakes\n[3] Comment: too many?" in seen.prompts[-1]
    assert second["flag"] is None and "98765" in invented["flag"]
    assert [d["text"] for d in p["dropped"]] == ["Everybody agrees", "The mayor will come"]
    texts = {s["item_id"]: s["text"] for s in p["sources"]}
    assert all(texts[i] for pt in p["points"] for i in pt["item_ids"])
    assert _state(ai, bid) == before

    body = {
        "key": "key-0001",
        "title": p["title"],
        "points": [{"text": x["text"], "item_ids": x["item_ids"]} for x in p["points"][:2]],
    }
    note = client.post(f"/api/boards/{bid}/outcomes/summary", json=body).json()
    text = ai.notes.get(note["note_id"]).body
    assert "\\[1\\]" in text and "## Based on" in text and "98765" not in text


def test_off_means_a_clear_message(client: TestClient) -> None:
    c: Container = client.app.state.container  # type: ignore[attr-defined]
    bid = _board(c)
    before = _state(c, bid)
    for what in ("themes", "ideas", "summary"):
        r = client.post(f"/api/boards/{bid}/brainstorm/{what}", json={})
        assert r.status_code == 503 and "Local AI is off" in r.text
    assert _state(c, bid) == before


def test_locked_text_never_reaches_the_model(client: TestClient, ai: Container, seen: Seen) -> None:
    bid = _board(ai)
    secret = ai.notes.create("Surprise for Ana", "x").id
    gone = ai.tasks.create("Cancelled work").id
    ai.boards.apply_changes(
        bid,
        [
            {"id": "n", "kind": "card", "ref_type": "note", "ref_id": secret, "y": 500},
            {"id": "t", "kind": "card", "ref_type": "task", "ref_id": gone, "y": 600},
        ],
        [],
    )
    ai.locks.setup("correct horse")
    ai.notes.lock(secret)
    ai.tasks.delete(gone)
    p = client.post(f"/api/boards/{bid}/brainstorm/ideas", json={}).json()
    assert p["not_read"] == 2
    assert "Surprise" not in seen.prompts[-1] and "Cancelled" not in seen.prompts[-1]
    ai.boards.lock(bid)
    asked = len(seen.prompts)
    for what in ("themes", "ideas", "summary"):  # also while the lock is open
        r = client.post(f"/api/boards/{bid}/brainstorm/{what}", json={})
        assert r.status_code == 422 and "locked" in r.text
    assert len(seen.prompts) == asked


@pytest.mark.parametrize("answer", ["", "Sorry, I cannot.", '{"themes": []}', "{broken"])
def test_an_unusable_answer_changes_nothing(
    client: TestClient, ai: Container, seen: Seen, answer: str
) -> None:
    bid = _board(ai)
    before = _state(ai, bid)
    seen.answer = answer
    for what in ("themes", "ideas", "summary"):
        r = client.post(f"/api/boards/{bid}/brainstorm/{what}", json={})
        assert r.status_code == 502, (what, r.text)
    assert _state(ai, bid) == before


def test_big_boards_say_what_was_not_read(client: TestClient, ai: Container, seen: Seen) -> None:
    b = ai.boards.create("Big")
    ai.boards.apply_changes(
        b.id, [_sticky(f"s{n}", f"{n} " + "word " * 100, n * 100) for n in range(40)], []
    )
    p = client.post(f"/api/boards/{b.id}/brainstorm/summary", json={}).json()
    assert p["read"] + p["not_read"] == 40 and p["not_read"] > 0 and p["shortened"] == p["read"]


def test_requests_that_make_no_sense(client: TestClient, ai: Container, seen: Seen) -> None:
    bid = _board(ai)

    def status(what: str, body: dict[str, Any], board: str = bid) -> int:
        return client.post(f"/api/boards/{board}/brainstorm/{what}", json=body).status_code

    assert status("themes", {"frame_id": "f", "item_ids": ["a"]}) == 422
    assert status("themes", {"item_ids": ["a", "b"]}) == 422  # too few to group
    assert status("summary", {"frame_id": "zz"}) == 404
    assert status("ideas", {}, "gone") == 404
    assert status("ideas", {"count": 99}) == 422
    assert seen.prompts == []


@pytest.mark.parametrize("what", ["themes", "ideas", "summary"])
@pytest.mark.parametrize("how", ["lock", "delete", "card"])
def test_what_was_locked_or_deleted_while_the_model_worked_is_not_returned(
    client: TestClient, ai: Container, monkeypatch: pytest.MonkeyPatch, what: str, how: str
) -> None:
    bid = _board(ai)
    note = ai.notes.create("Surprise for Ana", "x").id
    ai.boards.apply_changes(
        bid, [{"id": "n", "kind": "card", "ref_type": "note", "ref_id": note, "y": 500}], []
    )
    ai.locks.setup("correct horse")
    run = ai.brainstorm._run

    def meanwhile(rel: str, values: dict[str, str]) -> Any:
        answer = run(rel, values)
        if how == "lock":
            ai.boards.lock(bid)
        elif how == "delete":
            ai.boards.delete(bid)
        else:
            ai.notes.lock(note)
        return answer

    monkeypatch.setattr(ai.brainstorm, "_run", meanwhile)
    r = client.post(f"/api/boards/{bid}/brainstorm/{what}", json={})
    assert r.status_code == (404 if how == "delete" else 422), r.text
    assert "Food" not in r.text and "Surprise" not in r.text


@pytest.mark.parametrize(
    "answer",
    [
        '{"%s":[{"name":"a","text":"a","notes":[' + "9" * 5000 + '],"from":[1]}]}',
        "[" * 100_000,
        "{" * 20_000,
        '{"%s":' + "[" * 50_000 + "]" * 50_000 + "}",
        '{"%s":[{"name":"\\ud800bad","text":"\\ud800bad","notes":[1,2],"from":[1]}]}',
        '{"%s":[{"name":"a\\u0000b","text":"a\\u0000b","notes":[1,2],"from":[1]}]}',
    ],
    ids=["huge number", "deep list", "braces", "deep value", "half character", "zero byte"],
)
def test_nonsense_answers_are_a_clear_error(
    client: TestClient, ai: Container, seen: Seen, answer: str
) -> None:
    bid = _board(ai)
    for what, key in (("themes", "themes"), ("ideas", "ideas"), ("summary", "points")):
        seen.answer = answer.replace("%s", key)
        r = client.post(f"/api/boards/{bid}/brainstorm/{what}", json={})
        assert r.status_code == 502 and "could not be used" in r.text, (what, r.text)
