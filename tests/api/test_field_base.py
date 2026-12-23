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

    rev = post("/api/reviews", kind="month", period="2026-12")["id"]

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
        "points": ("PATCH", f"/api/people-overview/{who} talking_points", "a", "b\nb", "c",
                   lambda: get(f"/api/people-overview/{who}")["talking_points"]),
        "review": ("PATCH", f"/api/reviews/{rev} highlights", "a", "b\nb", "c",
                   lambda: get(f"/api/reviews/{rev}")["highlights"]),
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


MADE = [
    ("Milk", "task", "/api/tasks"),
    ("idea: a lamp", "note", "/api/notes"),
    ("meeting: Sync @10:00", "meeting", "/api/meetings"),
    ("call: Priya / budget ~30m", "meeting", "/api/meetings"),
    ("meeting: Weekly @10:00 weekly", "series", "/api/meeting-series"),
]


@pytest.mark.parametrize(("text", "kind", "url"), MADE)
def test_a_repeat_after_a_restart_after_a_delete_and_with_another_text(
    client: TestClient, text: str, kind: str, url: str
) -> None:
    from ppos_api.main import create_app

    body = {"text": text, "client_key": "key-00001"}
    who = "series_key" if kind == "series" else "id"
    first = client.post("/api/capture", json=body).json()[kind][who]
    again = create_app(client.app.state.workspace.container.settings)  # type: ignore[attr-defined]
    with TestClient(again, base_url=str(client.base_url), headers=client.headers) as other:
        assert other.post("/api/capture", json=body).json()[kind][who] == first
    for change in ({"text": f"{text} more"}, {"original": "my words"}):
        r = client.post("/api/capture", json=body | change)
        assert r.status_code == 409 and "another text" in r.json()["detail"], r.text
    assert client.delete(f"{url}/{first}").status_code < 300
    for _ in range(2):
        r = client.post("/api/capture", json=body)
        assert (r.status_code, r.json()["error"]) == (410, "GoneError"), r.text
    assert client.post("/api/capture", json=body | {"client_key": "key-00002"}).status_code == 201


def test_a_save_that_arrived_is_known_whatever_came_after(client: TestClient) -> None:
    """Its answer was lost, the old text was put back elsewhere: sent again, it changes nothing."""
    for n, (name, (method, where, first, theirs, mine, read)) in enumerate(fields(client).items()):
        url, field = where.split(" ")

        def save(
            value: Any, base: Any, key: str, *earlier: str, n=n, url=url, field=field, method=method
        ) -> str:  # type: ignore[no-untyped-def]
            keys = {"save_key": f"key-{n}-{key}", "earlier_keys": [f"key-{n}-{e}" for e in earlier]}
            r = client.request(method, url, json={field: value, "base": {field: base}, **keys})
            return "saved" if r.status_code < 300 else str(r.json()["error"])

        def put(value: Any, url=url, field=field, method=method) -> None:  # type: ignore[no-untyped-def]
            assert client.request(method, url, json={field: value}).status_code < 300

        put(first)
        assert save(mine, first, "one") == "saved", name
        assert save(mine, first, "one") == "AlreadySavedError", name
        put(first)  # as it was: the value alone cannot tell
        assert save(mine, first, "one") == "AlreadySavedError", name
        assert read() == first, name
        # more of the same typing: it was typed over what arrived, not over the old text
        assert save(theirs, first, "two", "one") == "ChangedElsewhereError", name
        assert read() == first, name
        put(mine)
        assert save(theirs, first, "two", "zero", "one") == "saved", name
        assert read() == theirs, name
        # an earlier one that never arrived says nothing
        assert save(mine, theirs, "three", "lost") == "saved", name


def test_a_review_that_is_final_still_knows_what_it_saved(client: TestClient) -> None:
    r = client.post("/api/reviews", json={"kind": "month", "period": "2026-12"}).json()
    url = f"/api/reviews/{r['id']}"
    body = {"highlights": "mine", "base": {"highlights": ""}, "save_key": "key-00001"}
    assert client.patch(url, json=body).status_code == 200
    client.post(f"{url}/finalize")
    assert client.patch(url, json=body).json()["error"] == "AlreadySavedError"
    other = body | {"save_key": "key-00002", "base": {"highlights": "mine"}}
    assert client.patch(url, json=other).status_code == 422


def test_a_refused_save_leaves_its_key_unused(client: TestClient) -> None:
    a, b = (client.post("/api/projects", json={"name": n}).json()["id"] for n in ("A", "B"))
    body = {"name": "B", "base": {"name": "A"}, "save_key": "key-00001"}
    assert client.patch(f"/api/projects/{a}", json=body).status_code == 422  # taken
    client.delete(f"/api/projects/{b}")
    assert client.patch(f"/api/projects/{a}", json=body).status_code == 200


def test_a_title_with_a_line_break_is_compared_as_it_was_stored(client: TestClient) -> None:
    where = fields(client)
    for name in ("title", "project", "board", "skill", "document"):
        method, address, *_, read = where[name]
        url, field = address.split(" ")
        for typed in ("one\ntwo", " one\r\n  two\n"):
            assert client.request(method, url, json={field: typed}).status_code < 300, name
            assert read() == "one two", name
            r = client.request(method, url, json={field: "next", "base": {field: typed}})
            assert r.status_code < 300, (name, r.text)


def save(client: TestClient, url: str, body: dict[str, Any], key: str, *earlier: str) -> str:
    r = client.patch(url, json=body | {"save_key": key, "earlier_keys": list(earlier)})
    return "saved" if r.status_code < 300 else str(r.json()["error"])


def test_a_save_that_comes_late_does_not_undo_a_later_one(client: TestClient) -> None:
    url = f"/api/tasks/{client.post('/api/tasks', json={'title': 'T'}).json()['id']}"

    def to(title: str) -> dict[str, Any]:
        return {"title": title, "base": {"title": "T"}}

    assert save(client, url, to("A"), "key-00001") == "saved"  # the answer got lost
    third = save(client, url, to("A"), "key-00003", "key-00001", "key-00002")
    assert third == "saved"
    # the second one comes now: A was typed after it
    assert save(client, url, to("B"), "key-00002", "key-00001") == "AlreadySavedError"
    assert client.get(url).json()["title"] == "A"
    # and more of the same typing goes on from what the last one left
    more = save(client, url, to("C"), "key-00004", "key-00001", "key-00002", "key-00003")
    assert more == "saved"
    assert client.get(url).json()["title"] == "C"


def test_a_key_counts_for_one_text_in_one_field_of_one_item(client: TestClient) -> None:
    a, b = (client.post("/api/tasks", json={"title": "T"}).json()["id"] for _ in range(2))
    body = {"title": "A", "base": {"title": "T"}}
    assert save(client, f"/api/tasks/{a}", body, "key-00001", "key-00000") == "saved"
    others = (
        (f"/api/tasks/{b}", body),  # another task
        (f"/api/tasks/{a}", {"notes": "A", "base": {"notes": ""}}),  # another field
        (f"/api/tasks/{a}", {"title": "B", "base": {"title": "A"}}),  # another text
    )
    for url, other in others:
        assert save(client, url, other, "key-00001") == "ChangedElsewhereError"
    # one that came too late as well: only for what it belonged to
    for url, other in others[:2]:
        assert save(client, url, other, "key-00000") == "ChangedElsewhereError"
    # as an earlier one of another item it says nothing
    assert save(client, f"/api/tasks/{b}", body, "key-00005", "key-00001") == "saved"
    assert client.get(f"/api/tasks/{a}").json()["title"] == "A"
