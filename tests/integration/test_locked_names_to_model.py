"""Every other call that shows the model several records, or names: what locked things are called
is blanked there too. All data made up."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application.ask_veil import Veil
from tests.integration.test_ask import Model, _lock_on, _note, _now, _task

NAME = "Papagei Fusion"


@pytest.fixture
def model(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> Model:
    m = Model()
    ai = client.app.state.container.ai  # type: ignore[attr-defined]
    ai._provider = m
    object.__setattr__(ai._config, "base_url", "http://127.0.0.1:9/v1")

    def embed(texts: list[str], name: str) -> list[list[float]]:
        m.sent.extend(texts)
        return [[1.0, 0.0] for _ in texts]

    m.embed = embed  # type: ignore[attr-defined]
    monkeypatch.setattr("ppos.ai.runtime.OpenAICompatibleProvider", Model)
    return m


@pytest.fixture(autouse=True)
def locked(client: TestClient) -> str:
    _lock_on(client)
    note = _note(client, NAME, "x")
    assert client.post(f"/api/notes/{note}/lock").status_code == 200
    return note


def _board(client: TestClient, *texts: str) -> str:
    board = client.post("/api/boards", json={"title": "Plans"}).json()["id"]
    items = [
        {"id": f"s{i}", "kind": "sticky", "x": i * 200, "y": 0, "w": 90, "h": 90, "text": t}
        for i, t in enumerate(texts)
    ]
    r = client.post(f"/api/boards/{board}/changes", json={"upserts": items})
    assert r.status_code == 200, r.text
    return board


def _sent(model: Model) -> str:
    sent = "\n".join(model.sent)
    assert "papagei" not in sent.lower(), sent
    return sent


def _ok(r: Any) -> None:
    assert r.status_code < 300 or r.status_code in (422, 502, 503), (
        r.text
    )  # what came back is not asked


def test_plan_my_day(client: TestClient, model: Model) -> None:
    today = _now(client).date().isoformat()
    _task(client, f"Prepare {NAME} slides", scheduled_date=today)
    client.put(f"/api/days/{today}", json={"objective": f"finish {NAME}"})
    client.post(
        "/api/meetings",
        json={"title": f"{NAME} sync", "start_at": _now(client).isoformat(), "minutes": 30},
    )
    model.says = ['{"top": []}']
    _ok(client.post("/api/assistant/plan-day", json={"day": today}))
    assert _sent(model).count("⟦") >= 2


def test_review_draft(client: TestClient, model: Model) -> None:
    client.post(
        "/api/meetings",
        json={"title": f"{NAME} sync", "start_at": _now(client).isoformat(), "minutes": 30},
    )
    task = _task(client, f"Send {NAME} numbers", scheduled_date=_now(client).date().isoformat())
    client.patch(f"/api/tasks/{task}", json={"status": "done"})
    monday = _now(client).date() - timedelta(days=_now(client).date().weekday())
    model.says = ["WINS\n- done [T1]"]
    _ok(client.post(f"/api/reviews/week/{monday.isoformat()}/draft"))
    assert "⟦" in _sent(model)


@pytest.mark.parametrize("what", ["themes", "ideas", "summary"])
def test_brainstorm(client: TestClient, model: Model, what: str) -> None:
    board = _board(client, f"ask about {NAME}", "rain", "x " * 150 + NAME + " end")
    model.says = ["nothing to read"]
    _ok(client.post(f"/api/boards/{board}/brainstorm/{what}", json={}))
    assert "⟦" in _sent(model)


def test_drawing_from_words_gives_the_label_back(client: TestClient, model: Model) -> None:
    board = _board(client, "x")
    current = f"Start -> {NAME}\n{NAME} -> Done"
    model.says = [lambda prompt: "Start -> ⟦¤1⟧\n⟦¤1⟧ -> Done\nDone -> Later"]
    r = client.post(
        f"/api/boards/{board}/diagram/draft", json={"wish": "add Later", "current": current}
    )
    assert "⟦¤1⟧" in _sent(model)
    assert r.status_code == 200 and r.json()["text"].count(NAME) == 2, r.text
    model.says = ["nothing"]
    _ok(client.post(f"/api/boards/{board}/diagram/suggest", json={"current": current}))
    _sent(model)


def test_minutes_summary(client: TestClient, model: Model) -> None:
    meeting = client.post(
        "/api/meetings",
        json={"title": f"{NAME} sync", "start_at": _now(client).isoformat(), "minutes": 30},
    ).json()["id"]
    note = client.post(f"/api/meetings/{meeting}/note", json={}).json()["note_id"]
    client.patch(f"/api/notes/{note}", json={"body": f"We talked about {NAME} and rain."})
    model.says = ["- rain [1]"]
    _ok(client.post(f"/api/notes/{note}/minutes/summary"))
    assert "⟦" in _sent(model)


def test_note_tidy(client: TestClient, model: Model) -> None:
    client.post("/api/projects", json={"name": NAME})
    note = _note(client, "Loose", "a " * 1490 + NAME + " about rain")
    _note(client, "Other", f"see {NAME} #{'rain'}")
    model.says = ["PLACE 1\nTAGS rain"]
    _ok(client.post(f"/api/notes/tidy/{note}/model"))
    assert "⟦" in _sent(model)


def test_search_by_meaning_and_suggestions(client: TestClient, model: Model) -> None:
    c = client.app.state.container  # type: ignore[attr-defined]
    object.__setattr__(c.ai._config, "embedding_model", "e")
    _note(client, "Loose", f"about {NAME} and rain")
    _task(client, f"Call about {NAME}")
    assert client.post("/api/assistant/index").status_code < 300
    c.skills._meaning.warm([f"knows {NAME} well"])
    assert "⟦" in _sent(model)


def test_the_list_of_locked_titles_is_read_without_the_texts(client: TestClient) -> None:
    c = client.app.state.container  # type: ignore[attr-defined]
    with c.ask._uow.read() as uow:
        uow.notes.find = None  # type: ignore[assignment]
        assert Veil(uow).scrub(NAME) == "⟦¤1⟧"


def test_alt_and_title_of_a_raw_tag(client: TestClient) -> None:
    with client.app.state.container.ask._uow.read() as uow:  # type: ignore[attr-defined]
        veil = Veil(uow)
    out = veil.scrub(f'<img alt="{NAME}" data-alt="kept"> <b title="{NAME}">x</b>')
    assert "Papagei" not in out and 'data-alt="kept"' in out
