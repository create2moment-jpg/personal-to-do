"""Weekly tidy of the Inbox: suggestions from the workspace's own records, not from locked text."""

from __future__ import annotations

from fastapi.testclient import TestClient

from ppos.domain.note_homes import NoteHome, Placement
from ppos.domain.note_tidy import Place, read_answer


def _note(client: TestClient, title: str, body: str = "", **more: object) -> dict:
    return client.post("/api/notes", json={"title": title, "body": body, **more}).json()


def test_suggests_a_home_and_tags_by_rules_and_changes_nothing(client: TestClient) -> None:
    career = client.post("/api/notes/areas", json={"name": "Career"}).json()
    filed = _note(client, "Feedback from review", tags=["growth"])
    move = {"items": [{"id": filed["id"], "home": "area", "area_id": career["id"]}]}
    assert client.post("/api/notes/move", json=move).status_code == 200
    linked = _note(client, "Things to practise", "See [[Feedback from review]] for growth")
    named = _note(client, "Career plan for spring")
    lost = _note(client, "Groceries")

    found = {i["id"]: i["suggestion"] for i in client.get("/api/notes/tidy").json()["items"]}
    for note in (linked, named):
        assert (found[note["id"]]["home"], found[note["id"]]["area_id"]) == ("area", career["id"])
        assert found[note["id"]]["label"].endswith("Career")
        assert found[note["id"]]["why"]
    assert found[linked["id"]]["tags"] == ["growth"]
    assert found[lost["id"]]["home"] is None
    assert client.get(f"/api/notes/{named['id']}").json()["home"] == "inbox"


def test_a_locked_note_is_known_by_its_title_only(client: TestClient) -> None:
    client.post("/api/notes/areas", json={"name": "Health"})
    assert client.post("/api/lock/setup", json={"password": "correct horse"}).status_code < 300
    secret = _note(client, "Private", "all about Health")
    assert client.post(f"/api/notes/{secret['id']}/lock").status_code < 300
    item = client.get("/api/notes/tidy").json()["items"][0]
    assert (item["locked"], item["snippet"], item["suggestion"]["home"]) == (True, "", None)
    assert item["suggestion"]["tags"] == []
    assert client.post(f"/api/notes/tidy/{secret['id']}/model").status_code >= 400


def test_only_a_listed_place_is_taken_from_the_model() -> None:
    places = [Place(Placement(NoteHome.AREA, area_id="a"), "A", "Areas › A")]
    assert read_answer("PLACE: 1\nTAGS: #One, two words, x", places) == (
        places[0],
        ["one", "two-words", "x"],
    )
    for answer in ("PLACE: 7", "PLACE: 0\nTAGS:", "move it to the moon"):
        assert read_answer(answer, places) == (None, [])
