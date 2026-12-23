"""The boards home (B-062): sketches without words, search, stars and folders, own templates."""

from __future__ import annotations

import json
from typing import Any

from fastapi.testclient import TestClient

SECRET = "walnut orchard"


def _board(client: TestClient, title: str, template: str = "blank") -> str:
    return client.post("/api/boards", json={"title": title, "template": template}).json()["id"]


def _sticky(client: TestClient, board: str, text: str) -> None:
    item = {"id": "s1", "kind": "sticky", "x": 0, "y": 0, "w": 160, "h": 100, "text": text}
    assert client.post(f"/api/boards/{board}/changes", json={"upserts": [item]}).status_code == 200


def _sketch(client: TestClient, board: str) -> list[dict[str, Any]]:
    r = client.get(f"/api/boards/{board}/sketch")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    return r.json()["items"]


def _found(client: TestClient, q: str) -> list[str]:
    return [f["id"] for f in client.get("/api/boards/search", params={"q": q}).json()]


def test_a_sketch_has_no_words_and_follows_the_board(client: TestClient) -> None:
    b = _board(client, "Plans")
    assert _sketch(client, b) == []
    _sticky(client, b, SECRET)
    drawn = _sketch(client, b)
    assert [d["k"] for d in drawn] == ["sticky"] and drawn[0]["n"] == 1
    assert "walnut" not in json.dumps(drawn)


def test_every_template_can_be_made_and_has_a_picture(client: TestClient) -> None:
    pictures = client.get("/api/boards/templates/sketches").json()["templates"]
    for key in client.get("/api/boards/templates").json():
        b = _board(client, "", key)
        assert _sketch(client, b) == pictures[key]
    assert any(d["k"] == "line" for d in pictures["fishbone"])


def test_a_locked_board_has_no_picture_and_no_words_in_search(client: TestClient) -> None:
    client.post("/api/lock/setup", json={"password": "office secret 42"})
    b = _board(client, "Plans")
    _sticky(client, b, SECRET)
    assert _sketch(client, b) and _found(client, "WALNUT") == [b]
    assert client.post(f"/api/boards/{b}/lock").status_code == 200
    service = client.app.state.container.boards  # type: ignore[attr-defined]
    assert b not in service._sketches  # gone from memory, not only hidden
    assert _sketch(client, b) == [] and _found(client, "walnut") == []
    assert client.post(f"/api/boards/{b}/copy", json={"template": True}).status_code == 422
    # starring and filing are not edits: they need no password
    client.post("/api/lock/lock")
    assert client.patch(f"/api/boards/{b}/home", json={"starred": True}).json()["starred"]


def test_stars_and_folders_are_not_edits(client: TestClient) -> None:
    b = _board(client, "Plans")
    before = client.get(f"/api/boards/{b}").json()["board"]
    project = client.post("/api/projects", json={"name": "Launch"}).json()["id"]
    url = f"/api/boards/{b}/home"
    out = client.patch(url, json={"starred": True, "project_id": project}).json()
    assert (out["starred"], out["project_id"]) == (True, project)
    assert (out["updated_at"], out["version"]) == (before["updated_at"], before["version"])
    assert client.patch(url, json={"starred": False}).json()["project_id"] == project
    assert client.patch(url, json={"project_id": None}).json()["project_id"] is None
    assert client.patch(url, json={"area_id": "nothing"}).status_code == 404


def test_save_as_template_and_start_from_it(client: TestClient) -> None:
    b = _board(client, "Weekly sync")
    _sticky(client, b, "agenda")
    template = client.post(f"/api/boards/{b}/copy", json={"template": True}).json()
    assert template["is_template"] and template["title"] == "Weekly sync (template)"
    made = client.post(f"/api/boards/{template['id']}/copy", json={}).json()
    assert not made["is_template"] and made["title"] == "Weekly sync 2"
    assert client.get(f"/api/boards/{made['id']}").json()["items"][0]["text"] == "agenda"
