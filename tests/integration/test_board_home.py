"""The boards home (B-062): sketches without typed text, search, stars, folders, own templates."""

from __future__ import annotations

import json
import threading
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application import boards as boards_service
from ppos.infrastructure.backup import create_backup, export_json, restore_backup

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


def test_a_sketch_has_no_typed_text_and_follows_the_board(client: TestClient) -> None:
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


@pytest.mark.parametrize("meanwhile", ["lock", "edit", "delete"])
def test_a_picture_drawn_while_the_board_changes_is_not_kept(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, meanwhile: str
) -> None:
    client.post("/api/lock/setup", json={"password": "office secret 42"})
    b = _board(client, "Plans")
    _sticky(client, b, SECRET)
    service = client.app.state.container.boards  # type: ignore[attr-defined]
    drawing, go_on = threading.Event(), threading.Event()
    draw = boards_service.sketch

    def slow(items: Any) -> Any:
        drawn = draw(items)
        drawing.set()
        assert go_on.wait(10)
        return drawn

    monkeypatch.setattr(boards_service, "sketch", slow)
    got: list[Any] = []

    def look() -> None:
        try:
            got.append(service.sketch(b))
        except Exception as e:  # handed to the test
            got.append(e)

    thread = threading.Thread(target=look)
    thread.start()
    assert drawing.wait(10)
    if meanwhile == "lock":
        assert client.post(f"/api/boards/{b}/lock").status_code == 200
    elif meanwhile == "edit":
        item = {"id": "s2", "kind": "sticky", "x": 0, "y": 0, "w": 160, "h": 100}
        assert client.post(f"/api/boards/{b}/changes", json={"upserts": [item]}).is_success
    else:
        assert client.delete(f"/api/boards/{b}").is_success
    go_on.set()
    thread.join(10)
    assert not thread.is_alive() and b not in service._sketches
    if meanwhile == "lock":
        assert got == [[]]


def test_what_was_made_from_a_board_is_known_before_it_is_locked(client: TestClient) -> None:
    client.post("/api/lock/setup", json={"password": "office secret 42"})
    b = _board(client, "Plans")
    assert client.get(f"/api/boards/{b}/copies").json() == []
    copy = client.post(f"/api/boards/{b}/copy", json={"template": False}).json()["id"]
    own = client.post(f"/api/boards/{b}/copy", json={"template": True}).json()["id"]
    gone = client.post(f"/api/boards/{b}/copy", json={"template": False}).json()["id"]
    client.delete(f"/api/boards/{gone}")
    found = client.get(f"/api/boards/{b}/copies").json()
    assert [(f["id"], f["is_template"]) for f in found] == [(copy, False), (own, True)]
    client.post(f"/api/boards/{copy}/lock")
    assert [f["id"] for f in client.get(f"/api/boards/{b}/copies").json()] == [own]


def _filed(client: TestClient, board: str) -> tuple[str | None, str | None]:
    b = next(x for x in client.get("/api/boards").json() if x["id"] == board)
    return b["project_id"], b["area_id"]


def _area(client: TestClient, name: str) -> str:
    return client.post("/api/notes/areas", json={"name": name}).json()["id"]


def test_filed_boards_follow_a_merged_folder_and_come_back_with_undo(client: TestClient) -> None:
    old, stays = _area(client, "Old"), _area(client, "Stays")
    b = _board(client, "Plans")
    client.patch(f"/api/boards/{b}/home", json={"area_id": old})
    done = client.post(f"/api/notes/areas/{old}/merge", json={"into": stays}).json()
    assert _filed(client, b) == (None, stays)
    assert client.post("/api/notes/restructure/undo", json=done).is_success
    assert _filed(client, b) == (None, old)

    made = client.post(f"/api/notes/areas/{old}/project").json()
    assert _filed(client, b) == (made["new_project"], None)
    assert client.post("/api/notes/restructure/undo", json=made).is_success
    assert _filed(client, b) == (None, old)
    assert client.get("/api/projects").json() == []  # nothing left in it: it goes again

    # a board filed in the new project since then keeps it
    made = client.post(f"/api/notes/areas/{stays}/project").json()
    other = _board(client, "Later")
    client.patch(f"/api/boards/{other}/home", json={"project_id": made["new_project"]})
    undone = client.post("/api/notes/restructure/undo", json=made).json()
    assert undone["kept"] == ["Stays"] and _filed(client, other) == (made["new_project"], None)


def test_stars_folders_and_templates_survive_backup_restore_and_export(client: TestClient) -> None:
    settings = client.app.state.container.settings  # type: ignore[attr-defined]
    area = _area(client, "Work")
    b = _board(client, "Plans")
    client.patch(f"/api/boards/{b}/home", json={"starred": True, "area_id": area})
    own = client.post(f"/api/boards/{b}/copy", json={"template": True}).json()["id"]

    rows = json.loads(export_json(settings).read_text(encoding="utf-8"))["tables"]["boards"]
    by_id = {r["id"]: r for r in rows}
    assert (by_id[b]["starred"], by_id[b]["area_id"], by_id[b]["project_id"]) == (1, area, None)
    assert by_id[own]["is_template"] == 1

    info = create_backup(settings)
    client.patch(f"/api/boards/{b}/home", json={"starred": False, "area_id": None})
    client.delete(f"/api/boards/{own}")
    restore_backup(settings, info.path, force=True)
    now = {x["id"]: x for x in client.get("/api/boards").json()}
    assert now[b]["starred"] and now[b]["area_id"] == area and now[own]["is_template"]
