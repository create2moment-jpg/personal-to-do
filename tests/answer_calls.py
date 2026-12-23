"""The calls that ``tests/api/test_answer_models.py`` makes, one area at a time, over demo data.

Each area names what it ``covers`` (method and route) and yields every answer with that name.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Any

from fastapi.testclient import TestClient

Answers = Iterator[tuple[tuple[str, str], Any]]


@dataclass
class Area:
    covers: list[tuple[str, str]]
    run: Callable[[TestClient], Answers]


def _people_habits(c: TestClient) -> Answers:
    added = c.post("/api/habits", json={"name": "Walk", "emoji": "x"})
    yield ("POST", "/api/habits"), added
    c.post(f"/api/habits/{added.json()['id']}/check", json={"done": True})
    yield ("GET", "/api/habits"), c.get("/api/habits")

    yield ("POST", "/api/checklists/starters"), c.post("/api/checklists/starters")
    one = c.post("/api/checklists", json={"name": "Release", "lines": "tag\nnotes"})
    yield ("POST", "/api/checklists"), one
    yield (
        ("PUT", "/api/checklists/{checklist_id}"),
        c.put(f"/api/checklists/{one.json()['id']}", json={"name": "Release", "lines": "tag"}),
    )
    yield ("GET", "/api/checklists"), c.get("/api/checklists")

    name = "Ada Lovelace"
    person = c.post("/api/people-overview", json={"name": name, "role": "peer"})
    yield ("POST", "/api/people-overview"), person
    pid = person.json()["id"]
    for day, hour in (("2026-11-20", "10"), ("2026-11-30", "11")):  # one behind, one ahead
        c.post(
            "/api/meetings",
            json={"people": [name], "start_at": f"{day}T{hour}:00:00Z", "minutes": 30, "rating": 4},
        )
    c.post("/api/tasks", json={"title": f"Send the draft to {name}"})
    c.post("/api/notes", json={"title": "1:1", "body": f"Talked with {name} about it."})
    yield ("GET", "/api/people-overview"), c.get("/api/people-overview")
    yield ("GET", "/api/people-overview/{person_id}"), c.get(f"/api/people-overview/{pid}")
    made = c.post(f"/api/people-overview/{pid}/prep-note").json()
    if made["undo"] is None:  # a new note: once more, so that there is a version to go back to
        c.post("/api/tasks", json={"title": f"Ask {name} about the plan"})
        made = c.post(f"/api/people-overview/{pid}/prep-note").json()
    undo = {"note_id": made["id"], "rev": made["rev"], "version": made["undo"]}
    yield (
        ("POST", "/api/people-overview/{person_id}/prep-note/undo"),
        c.post(f"/api/people-overview/{pid}/prep-note/undo", json=undo),
    )


AREAS: dict[str, Area] = {
    "people_habits": Area(
        [
            ("GET", "/api/habits"),
            ("POST", "/api/habits"),
            ("GET", "/api/checklists"),
            ("POST", "/api/checklists"),
            ("POST", "/api/checklists/starters"),
            ("PUT", "/api/checklists/{checklist_id}"),
            ("GET", "/api/people-overview"),
            ("POST", "/api/people-overview"),
            ("GET", "/api/people-overview/{person_id}"),
            ("POST", "/api/people-overview/{person_id}/prep-note/undo"),
        ],
        _people_habits,
    ),
}
