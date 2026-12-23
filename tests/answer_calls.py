"""The calls that ``tests/api/test_answer_models.py`` makes, one area at a time, over demo data.

Each area names what it ``covers`` (method and route) and yields every answer with that name.
"""

from __future__ import annotations

import json
import shutil
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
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


def _backup(c: TestClient) -> Answers:
    ws = c.app.state.workspace  # type: ignore[attr-defined]
    data = ws.settings.local_data_dir
    base = "/api/backup"
    made = c.post(base, json={})
    yield ("POST", base), made
    name = made.json()["created"]
    yield ("PUT", f"{base}/auto"), c.put(f"{base}/auto", json={"enabled": True, "keep": 5})

    # what only a bad day leaves behind: put there by hand, so that its shape is checked too
    ws.auto_backup.problem = {
        "message": "Automatic backup failed: x",
        "at": datetime.now(timezone.utc).isoformat(),
    }
    notice = {"outcome": "undone", "message": "x", "kept": None}
    (data / "cache").mkdir(exist_ok=True)
    (data / "cache" / "restore-notice.json").write_text(json.dumps(notice))
    kept = data.with_name(f"{data.name}.pre-restore-20261101-000000")
    shutil.copytree(data, kept)
    yield ("GET", base), c.get(base)
    ws.auto_backup.problem = None
    yield ("DELETE", f"{base}/notice"), c.delete(f"{base}/notice")

    check = c.get(f"{base}/previous/{kept.name}/check")
    yield ("GET", f"{base}/previous/{{name}}/check"), check
    yield (
        ("POST", f"{base}/previous/{{name}}/put-back"),
        c.post(f"{base}/previous/{kept.name}/put-back", json={"confirm": True}),
    )
    shutil.copytree(data, kept, ignore=shutil.ignore_patterns(".pre-restore-*"))
    yield ("DELETE", f"{base}/previous/{{name}}"), c.delete(f"{base}/previous/{kept.name}")

    restored = c.post(f"{base}/restore", json={"name": name, "confirm": True})
    yield ("POST", f"{base}/restore"), restored
    archive = (data / "backups" / name).read_bytes()
    yield (
        ("POST", f"{base}/restore-upload"),
        c.post(f"{base}/restore-upload", content=archive, headers={"X-Confirm-Restore": "yes"}),
    )
    safety = {"confirm": True, "names": []}
    yield ("POST", f"{base}/safety/clean"), c.post(f"{base}/safety/clean", json=safety)
    yield ("DELETE", f"{base}/file/{{name}}"), c.delete(f"{base}/file/{name}")

    second = data.parent / "second"
    second.mkdir()
    phrase = "a long phrase for the copies"
    copy = f"{base}/copy"
    yield ("GET", copy), c.get(copy)
    setup = {"folder": str(second), "passphrase": phrase}
    yield ("POST", copy), c.post(copy, json=setup)
    change = {"enabled": True, "folder": str(second), "keep": 30, "remind_days": 7}
    yield ("PUT", copy), c.put(copy, json=change)
    yield ("POST", f"{copy}/run"), c.post(f"{copy}/run")
    for _ in range(600):
        now = c.get(copy)
        if now.json()["last"] and not now.json()["running"]:
            break
        time.sleep(0.05)
    yield ("GET", copy), now
    yield ("POST", f"{copy}/check"), c.post(f"{copy}/check", json={"passphrase": phrase})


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
    "backup": Area(
        [
            ("GET", "/api/backup"),
            ("POST", "/api/backup"),
            ("PUT", "/api/backup/auto"),
            ("DELETE", "/api/backup/notice"),
            ("GET", "/api/backup/previous/{name}/check"),
            ("POST", "/api/backup/previous/{name}/put-back"),
            ("DELETE", "/api/backup/previous/{name}"),
            ("POST", "/api/backup/restore"),
            ("POST", "/api/backup/restore-upload"),
            ("POST", "/api/backup/safety/clean"),
            ("DELETE", "/api/backup/file/{name}"),
            ("GET", "/api/backup/copy"),
            ("POST", "/api/backup/copy"),
            ("PUT", "/api/backup/copy"),
            ("POST", "/api/backup/copy/run"),
            ("POST", "/api/backup/copy/check"),
        ],
        _backup,
    ),
}
