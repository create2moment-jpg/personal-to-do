"""A field says what its text was typed over; a quick add is one step, and is never made twice."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient

DAY = "2026-12-23"
Read = Callable[[], Any]


def fields(client: TestClient) -> dict[str, tuple[str, str, Any, Any, Any, Read]]:
    """name -> (method, address and field, first, theirs, mine, how to read it)."""

    def post(url: str, **data: Any) -> Any:
        r = client.post(url, json=data)
        assert r.status_code < 300, r.text
        return r.json()

    def get(url: str) -> Any:
        return client.get(url).json()

    def by_id(rows: list[dict[str, Any]], i: str) -> dict[str, Any]:
        return next(x for x in rows if x["id"] == i)

    t = post("/api/tasks", title="T")["id"]
    p = post("/api/projects", name="P")["id"]
    s = post("/api/sprints", goal="g")["id"]
    b = post("/api/boards", title="B")["id"]
    k = post("/api/skills", name="S", category="C")["id"]
    who = post("/api/people-overview", name="Priya")["id"]
    doc = client.post("/api/documents?filename=a.txt", content=b"some words").json()
    d = doc["document"]["id"]
    post("/api/capture", text="meeting: Sync @10:00 ~1h weekly")
    series = get("/api/meeting-series")[0]["series_key"]

    def week() -> Any:
        return get(f"/api/weeks/{DAY}")["plan"]

    def day() -> Any:
        return get(f"/api/today?day={DAY}")["plan"]

    def skill() -> Any:
        rows = [r for c in get("/api/skills")["categories"] for r in c["rows"]]
        return next(r["skill"]["category"] for r in rows if r["skill"]["id"] == k)

    task = f"/api/tasks/{t}"
    goals = [[{"text": x, "done": False}] for x in ("one", "two", "three")]
    return {
        "title": ("PATCH", f"{task} title", "a", "b", "c", lambda: get(task)["title"]),
        "notes": ("PATCH", f"{task} notes", "", "b\nb", "c", lambda: get(task)["notes"]),
        "area": ("PATCH", f"{task} area", None, "b", "c", lambda: get(task)["area"]),
        "tags": ("PATCH", f"{task} tags", ["a"], ["b"], ["c"], lambda: get(task)["tags"]),
        "project": ("PATCH", f"/api/projects/{p} name", "a", "b", "c",
                    lambda: by_id(get("/api/projects"), p)["name"]),
        "sprint": ("PATCH", f"/api/sprints/{s} goal", "a", "b", "c",
                   lambda: by_id(get("/api/sprints"), s)["goal"]),
        "board": ("PATCH", f"/api/boards/{b} title", "a", "b", "c",
                  lambda: by_id(get("/api/boards"), b)["title"]),
        "skill": ("PATCH", f"/api/skills/{k} category", "a", "b", "c", skill),
        "document": ("PATCH", f"/api/documents/{d} title", "a", "b", "c",
                     lambda: get(f"/api/documents/{d}")["title"]),
        "objective": ("PATCH", f"/api/days/{DAY} objective", "a", "b", "c",
                      lambda: day()["objective"]),
        "wins": ("PUT", f"/api/days/{DAY}/review wins", "a", "b", "c",
                 lambda: day()["review"]["wins"]),
        "lessons": ("PATCH", f"/api/weeks/{DAY} review_lessons", "a", "b", "c",
                    lambda: week()["review_lessons"]),
        "objectives": ("PATCH", f"/api/weeks/{DAY} objectives", *goals,
                       lambda: [{k: o[k] for k in ("text", "done")} for o in week()["objectives"]]),
        "topic": ("PATCH", f"/api/meeting-series/{series} topic", "a", "b", "c",
                  lambda: get("/api/meeting-series")[0]["topic"]),
        "role": ("PATCH", f"/api/people-overview/{who} role", "a", "b", "c",
                 lambda: get(f"/api/people-overview/{who}")["role"]),
    }  # fmt: skip


def test_a_save_over_a_newer_text_is_refused_in_every_field(client: TestClient) -> None:
    for name, (method, where, first, theirs, mine, read) in fields(client).items():
        url, field = where.split(" ")

        def save(value: Any, base: Any, url=url, field=field, method=method) -> int:  # type: ignore[no-untyped-def]
            based = {"base_role": base} if field == "role" else {"base": {field: base}}
            return client.request(method, url, json={field: value, **based}).status_code

        assert client.request(method, url, json={field: first}).status_code < 300, name
        assert save(theirs, first) < 300, name
        assert save(mine, first) == 409, name
        assert read() == theirs, name
        assert save(theirs, first) < 300, name  # sent twice: its answer was lost
        assert save(mine, theirs) < 300, name
        assert read() == mine, name


def test_how_a_text_was_written_down_is_no_change(client: TestClient) -> None:
    t = client.post("/api/tasks", json={"title": "Two  words ", "tags": ["#Home"]}).json()
    url = f"/api/tasks/{t['id']}"
    r = client.patch(url, json={"title": "x", "base": {"title": "Two  words "}})
    assert r.status_code == 200, r.text
    assert client.patch(url, json={"area": "x", "base": {"area": ""}}).status_code == 200
    r = client.patch(url, json={"tags": ["work"], "base": {"tags": ["home", "#HOME"]}})
    assert r.json()["tags"] == ["work"]
    # a line break is part of a longer text
    client.patch(url, json={"notes": "a\nb"})
    assert client.patch(url, json={"notes": "c", "base": {"notes": "a b"}}).status_code == 409


def tasks(client: TestClient) -> list[dict[str, Any]]:
    return list(client.get("/api/tasks").json())


def test_a_quick_add_is_made_whole_or_not_at_all(client: TestClient) -> None:
    p = client.post("/api/projects", json={"name": "Home"}).json()["id"]
    more = {"scheduled_date": "2026-12-28", "project_id": p}
    t = client.post("/api/capture", json={"text": "Paint ~2h", **more}).json()["task"]
    assert (t["scheduled_date"], t["project_id"], t["status"]) == ("2026-12-28", p, "planned")
    # what the text says goes first
    client.post("/api/projects", json={"name": "Work"})
    said = client.post("/api/capture", json={"text": "Call @tomorrow 14:00 +Work", **more})
    t = said.json()["task"]
    assert t["scheduled_date"] != "2026-12-28" and t["project_id"] != p
    before = len(tasks(client))
    r = client.post("/api/capture", json={"text": "Lost", "project_id": "gone"})
    assert r.status_code == 404
    assert len(tasks(client)) == before


@pytest.mark.parametrize(
    ("text", "kind"),
    [("Milk", "task"), ("idea: a lamp", "note"), ("meeting: Sync @10:00", "meeting"),
     ("meeting: Weekly @10:00 weekly", "series")],
)  # fmt: skip
def test_the_same_quick_add_sent_again_makes_nothing_twice(
    client: TestClient, text: str, kind: str
) -> None:
    def add(key: str) -> dict[str, Any]:
        r = client.post("/api/capture", json={"text": text, "client_key": key})
        assert r.status_code == 201, r.text
        return dict(r.json()[kind])

    who = "series_key" if kind == "series" else "id"
    first = add("key-00001")
    assert add("key-00001")[who] == first[who]
    assert add("key-00002")[who] != first[who]  # the same words typed again


def test_a_repeat_after_a_restart_or_a_delete(client: TestClient) -> None:
    from ppos_api.main import create_app

    body = {"text": "Milk", "client_key": "key-00001"}
    first = client.post("/api/capture", json=body).json()["task"]["id"]
    again = create_app(client.app.state.workspace.container.settings)  # type: ignore[attr-defined]
    with TestClient(again, base_url=str(client.base_url), headers=client.headers) as other:
        assert other.post("/api/capture", json=body).json()["task"]["id"] == first
    client.delete(f"/api/tasks/{first}")
    assert client.post("/api/capture", json=body).json()["task"]["id"] != first
    assert [t["title"] for t in tasks(client)] == ["Milk"]
