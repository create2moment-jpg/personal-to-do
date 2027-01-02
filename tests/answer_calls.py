"""The calls that ``tests/api/test_answer_models.py`` makes, one area at a time, over demo data.

Each area names what it ``covers`` (method and route) and yields every answer with that name.
"""

from __future__ import annotations

import base64
import json
import shutil
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.ai.runtime import Check, TestReport
from ppos.infrastructure import scratch

Answers = Iterator[tuple[tuple[str, str], Any]]


@dataclass
class Area:
    covers: list[tuple[str, str]]
    run: Callable[[TestClient], Answers]


def _mandalas(c: TestClient) -> Answers:
    added = c.post("/api/mandalas", json={"topic": "Calibration"})
    yield ("POST", "/api/mandalas"), added
    one = f"/api/mandalas/{added.json()['id']}"
    cell = c.put(f"{one}/cells/3.5", json={"text": "Ask for the data", "base": {"text": ""}})
    yield ("PUT", "/api/mandalas/{chart_id}/cells/{place}"), cell
    made = c.post(f"{one}/cells/3.5/task")
    yield ("POST", "/api/mandalas/{chart_id}/cells/{place}/task"), made
    ticked = c.put(f"{one}/cells/3.5/done", json={"done": True})
    yield ("PUT", "/api/mandalas/{chart_id}/cells/{place}/done"), ticked
    yield ("GET", "/api/mandalas"), c.get("/api/mandalas")
    yield ("GET", "/api/mandalas/{chart_id}"), c.get(one)
    c.delete(one)
    yield ("POST", "/api/mandalas/{chart_id}/restore"), c.post(f"{one}/restore")


def _renewals(c: TestClient) -> Answers:
    added = c.post(
        "/api/renewals", json={"name": "Cloud", "due_on": "2026-12-31", "every_months": 12}
    )
    yield ("POST", "/api/renewals"), added
    one = f"/api/renewals/{added.json()['id']}"
    yield ("GET", "/api/renewals"), c.get("/api/renewals")
    yield ("PATCH", "/api/renewals/{renewal_id}"), c.patch(one, json={"cost": "20"})
    done = c.post(f"{one}/renew", json={"seen_due": "2026-12-31"})
    yield ("POST", "/api/renewals/{renewal_id}/renew"), done
    back = {"seen_due": done.json()["due_on"], "due_on": "2026-12-31", "month_day": 31}
    yield ("POST", "/api/renewals/{renewal_id}/unrenew"), c.post(f"{one}/unrenew", json=back)
    c.delete(one)
    yield ("POST", "/api/renewals/{renewal_id}/restore"), c.post(f"{one}/restore")


def _reminders(c: TestClient) -> Answers:
    prefs = {"enabled": True, "meetings": True, "meeting_lead": 5, "timeboxes": True}
    c.put(
        "/api/reminders/prefs",
        json={**prefs, "due_today": True, "renewals": True, "desktop": False},
    )
    yield ("GET", "/api/reminders/here"), c.get("/api/reminders/here?page=a&can=yes")
    yield ("POST", "/api/reminders/test"), c.post("/api/reminders/test")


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
    handed = {"title": f"Draft for {name}", "with_person_id": pid}
    c.post("/api/tasks", json=handed)
    sheet = c.get(f"/api/prepare?person={pid}")
    yield ("GET", "/api/prepare"), sheet
    # a series somebody has joined: the lines of the meeting before are only counted, and those
    # typed on the coming one before they joined stand apart
    day = (datetime.now(timezone.utc) + timedelta(days=1)).date()
    often = {"freq": "daily", "count": 2}
    series = {"title": "Joined", "day": str(day), "start_time": "12:00", "minutes": 30}
    c.post("/api/meetings/schedule", json={**series, "people": [name], "recurrence": often})
    found = c.get(f"/api/meetings?start={day}&end={day + timedelta(days=3)}").json()
    first, later = sorted((m for m in found if m["title"] == "Joined"), key=lambda m: m["start_at"])
    for m, text in ((first, "noted"), (later, "noted before they came")):
        c.put("/api/prepare/lines", json={"key": f"meeting:{m['id']}", "text": text})
    c.patch(f"/api/meetings/{first['id']}", json={"status": "skipped"})
    c.patch(f"/api/meetings/{later['id']}", json={"people": [name, "Somebody New"]})
    yield ("GET", "/api/prepare"), c.get(f"/api/prepare?meeting={later['id']}")
    key = sheet.json()["draft_key"]
    c.put("/api/prepare/lines", json={"key": key, "text": "one line", "base": {"text": ""}})
    yield ("GET", "/api/prepare/lines"), c.get(f"/api/prepare/lines?key={key}")
    keys = [x["key"] for s in sheet.json()["sections"] for x in s["lines"]]
    body = {"person_id": pid, "keys": keys, "lines": ["one line"]}
    put = c.post("/api/prepare/note", json=body).json()
    if put["undo"] is None:
        put = c.post("/api/prepare/note", json={**body, "lines": ["another line"]}).json()
    yield (
        ("POST", "/api/prepare/note/undo"),
        c.post(
            "/api/prepare/note/undo",
            json={"note_id": put["id"], "rev": put["rev"], "version": put["undo"]},
        ),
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
    scratch_folder = data.parent / "scratch"
    (scratch_folder / f"{scratch.PREFIX}backup-1-1-x").mkdir(parents=True)  # nobody's: only named
    with pytest.MonkeyPatch.context() as env:
        env.setenv("PPOS_STAGING_DIR", str(scratch_folder))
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


def _planning(c: TestClient) -> Answers:
    today, yesterday = "2026-11-24", "2026-11-23"
    yield ("GET", "/api/tasks/count"), c.get("/api/tasks/count")
    c.post("/api/tasks", json={"title": "No estimate"})
    c.patch("/api/settings", json={"default_estimate_minutes": 25})
    yield ("GET", "/api/tasks/without-estimate"), c.get("/api/tasks/without-estimate")
    given = c.post("/api/tasks/default-estimate")
    yield ("POST", "/api/tasks/default-estimate"), given
    undo = {"minutes": 25, "items": given.json()["items"]}
    yield (
        ("POST", "/api/tasks/default-estimate/undo"),
        c.post("/api/tasks/default-estimate/undo", json=undo),
    )
    gone = c.post("/api/tasks", json={"title": "Bin me"}).json()
    c.delete(f"/api/tasks/{gone['id']}")
    listed = c.get("/api/tasks/trash").json()
    query = {"until": listed["snapshot"], "expect": listed["total"]}
    yield ("DELETE", "/api/tasks/trash"), c.delete("/api/tasks/trash", params=query)

    c.post("/api/tasks", json={"title": "Late", "scheduled_date": yesterday})
    day = c.post(f"/api/days/{yesterday}/roll-over", json={"to": today})
    yield ("POST", "/api/days/{day}/roll-over"), day
    c.post("/api/tasks", json={"title": "Later still", "scheduled_date": "2026-11-18"})
    week = c.post("/api/weeks/2026-11-18/roll-over")
    yield ("POST", "/api/weeks/{day}/roll-over"), week
    items = {"items": week.json()["undo"]}
    yield ("POST", "/api/weeks/roll-over/undo"), c.post("/api/weeks/roll-over/undo", json=items)
    yield ("GET", "/api/days/{day}/review-draft"), c.get(f"/api/days/{today}/review-draft")
    yield ("GET", "/api/calendar/month/{month}"), c.get("/api/calendar/month/2026-11")
    yield ("GET", "/api/projects/stats"), c.get("/api/projects/stats")

    assistant = c.app.state.container.assistant  # type: ignore[attr-defined]
    assistant.capture_line = lambda text: ("ring the bank tomorrow at 3", "a model")
    read = c.post("/api/capture/ai", json={"text": "tomorrow ring the bank"})
    yield ("POST", "/api/capture/ai"), read

    path = "/api/meetings/schedule"
    base = {"title": "Planning", "day": today, "start_time": "10:00", "minutes": 30}
    yield ("POST", path), c.post(path, json=base)
    weekly = base | {"title": "Sync", "recurrence": {"freq": "weekly"}}
    series = c.post(path, json=weekly)
    yield ("POST", path), series
    key = series.json()["series_key"]
    one = f"/api/meeting-series/{key}"
    yield (
        ("PATCH", "/api/meeting-series/{series_key}/plan"),
        c.patch(f"{one}/plan", json={"title": "Sync two"}),
    )
    yield ("PATCH", "/api/meeting-series/{series_key:path}"), c.patch(one, json={"rating": 4})
    yield ("DELETE", "/api/meeting-series/{series_key}"), c.delete(one)

    yield ("GET", "/api/calendar/last-import"), c.get("/api/calendar/last-import")
    ics = (
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a1\r\nSUMMARY:Review\r\n"
        "DTSTART:20261125T100000Z\r\nDTEND:20261125T103000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    )
    c.post("/api/calendar/import", json={"filename": "a.ics", "content": ics})
    yield ("GET", "/api/calendar/last-import"), c.get("/api/calendar/last-import")
    person = c.get("/api/people").json()[0]
    yield ("DELETE", "/api/people/{person_id}"), c.delete(f"/api/people/{person['id']}")


def _boards(c: TestClient) -> Answers:
    board = c.post("/api/boards", json={"title": "Plan"}).json()
    one = f"/api/boards/{board['id']}"
    task = c.post("/api/tasks", json={"title": "Card task"}).json()
    note = c.post("/api/notes", json={"title": "Card note", "body": "words"}).json()
    box = {"x": 0, "y": 0, "w": 100, "h": 80}
    upserts = [
        {"id": "s1", "kind": "sticky", "text": "Make me a task", **box},
        {"id": "c1", "kind": "card", "ref_type": "task", "ref_id": task["id"], **box},
        {"id": "c2", "kind": "card", "ref_type": "note", "ref_id": note["id"], **box},
        {"id": "c3", "kind": "card", "ref_type": "task", "ref_id": "gone", **box},
        {"id": "bad", "kind": "nothing", **box},
        {"id": "s2", "kind": "sticky", "text": "And me", **box},
    ]
    path = "/api/boards/{board_id}"
    saved = c.post(f"{one}/changes", json={"upserts": upserts, "deletes": []})
    yield ("POST", f"{path}/changes"), saved
    # an edit on top of an older revision is merged; a delete of one is refused and "kept"
    base = saved.json()["revisions"]["s1"]
    moved = {"id": "s1", "base": base, "x": 5, "base_values": {"x": 0}}
    c.post(f"{one}/changes", json={"upserts": [moved], "deletes": []})
    late = {"id": "s1", "base": base, "color": "#fff", "base_values": {"color": None}}
    body = {"upserts": [late], "deletes": [], "delete_bases": {}}
    yield ("POST", f"{path}/changes"), c.post(f"{one}/changes", json=body)
    stale = {"upserts": [], "deletes": ["s1"], "delete_bases": {"s1": base}}
    yield ("POST", f"{path}/changes"), c.post(f"{one}/changes", json=stale)
    yield ("GET", path), c.get(one)
    yield ("GET", f"{path}/revision"), c.get(f"{one}/revision")
    yield ("POST", f"{path}/items/{{item_id}}/to-task"), c.post(f"{one}/items/s2/to-task")
    c.post(f"{one}/versions", json={"name": "before"})
    number = c.get(f"{one}/versions").json()[0]["number"]
    yield ("GET", f"{path}/versions/{{number}}"), c.get(f"{one}/versions/{number}")
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5E"
        "rkJggg=="
    )
    yield ("POST", f"{path}/images"), c.post(f"{one}/images", content=png)
    yield (
        ("POST", "/api/boards/import"),
        c.post(
            "/api/boards/import", params={"filename": "a.csv"}, content=b"First idea\nSecond idea\n"
        ),
    )
    removal = {"before": "2030-01-01T00:00:00Z"}
    yield (
        ("POST", "/api/boards/versions/remove"),
        c.post("/api/boards/versions/remove", json=removal),
    )
    c.delete(one)
    gone = c.get("/api/boards/trash").json()[0]
    purge = {"boards": [{"id": gone["id"], "deleted_at": gone["deleted_at"]}]}
    yield ("POST", "/api/boards/trash/purge"), c.post("/api/boards/trash/purge", json=purge)


def _notes(c: TestClient) -> Answers:
    made = c.post("/api/notes", json={"title": "Hub", "body": "# Head\n#tag [[Spoke]] [[Nowhere]]"})
    hub = made.json()
    c.post("/api/notes", json={"title": "Spoke", "body": "back to [[Hub|the hub]]"})
    c.post("/api/notes", json={"title": "Loose", "body": "the Hub, unlinked"})
    path = "/api/notes"
    yield ("GET", f"{path}/tags"), c.get(f"{path}/tags")
    yield ("GET", f"{path}/titles"), c.get(f"{path}/titles")
    yield ("GET", f"{path}/graph"), c.get(f"{path}/graph")
    one = f"{path}/{hub['id']}/connections"
    yield ("GET", f"{path}/{{note_id}}/connections"), c.get(one)
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5E"
        "rkJggg=="
    )
    yield ("POST", f"{path}/attachments"), c.post(f"{path}/attachments", content=png)
    md = b"# From a file\ntext"
    yield (
        ("POST", f"{path}/import"),
        c.post(f"{path}/import", params={"filename": "a.md"}, content=md),
    )
    c.delete(f"{path}/{hub['id']}")
    listed = c.get(f"{path}/trash")
    yield ("GET", f"{path}/trash"), listed
    query = {"until": listed.json()["snapshot"], "expect": listed.json()["total"]}
    yield ("DELETE", f"{path}/trash"), c.delete(f"{path}/trash", params=query)


def _settings(c: TestClient) -> Answers:
    yield ("GET", "/api/lock"), c.get("/api/lock")
    secret = {"password": "correct horse battery"}
    yield ("POST", "/api/lock/setup"), c.post("/api/lock/setup", json=secret)
    yield ("POST", "/api/lock/unlock"), c.post("/api/lock/unlock", json=secret)
    yield ("POST", "/api/lock/use"), c.post("/api/lock/use")
    change = {"new_password": "staple gun battery", "current_password": "correct horse battery"}
    yield ("POST", "/api/lock/password"), c.post("/api/lock/password", json=change)
    yield ("PATCH", "/api/lock"), c.patch("/api/lock", json={"idle_minutes": 10})

    yield ("GET", "/api/workflows/schedules"), c.get("/api/workflows/schedules")
    yield ("POST", "/api/documents/reindex"), c.post("/api/documents/reindex?outdated=false")
    named = {"filename": "a.txt"}
    doc = c.post("/api/documents", params=named, content=b"some words to find").json()["document"]
    path = "/api/documents/{doc_id}/reindex"
    yield ("POST", path), c.post(f"/api/documents/{doc['id']}/reindex")

    ai = c.app.state.container.ai  # type: ignore[attr-defined]
    ai.reachable = lambda: False
    ai.detect_model = lambda: None
    state = c.get("/api/ai/config")
    yield ("GET", "/api/ai/config"), state
    body = state.json()["config"] | {"enabled": False}
    yield ("PUT", "/api/ai/config"), c.put("/api/ai/config", json=body)
    checks = [Check("models", False, 3, "no")]
    ai.test = lambda *a, **k: TestReport(False, "m", 3, "", "no answer", ["m"], checks)
    yield ("POST", "/api/ai/test"), c.post("/api/ai/test", json=body)
    yield ("GET", "/api/ai/status"), c.get("/api/ai/status")

    goal = c.post("/api/goals", json={"title": "Aim", "horizon": "quarter"}).json()
    yield ("DELETE", "/api/goals/{goal_id}"), c.delete(f"/api/goals/{goal['id']}")
    skill = c.post("/api/skills", json={"name": "Weaving"}).json()
    accepted = c.get("/api/facts", params={"status": "accepted"}).json()
    proof = ("achievement", "responsibility", "competency", "strength")
    fact = next(f["id"] for f in accepted if f["kind"] in proof)
    one = f"/api/skills/{skill['id']}"
    yield (
        ("POST", "/api/skills/{skill_id}/evidence"),
        c.post(f"{one}/evidence", json={"fact_id": fact}),
    )
    yield ("DELETE", "/api/skills/{skill_id}"), c.delete(one)
    wanted = {"level": "senior", "text": "Explains things"}
    exp = c.post("/api/career/expectations", json=wanted).json()
    one = f"/api/career/expectations/{exp['id']}"
    path = "/api/career/expectations/{expectation_id}"
    yield ("POST", f"{path}/evidence"), c.post(f"{one}/evidence", json={"fact_id": fact})
    yield ("DELETE", path), c.delete(one)


def _scratch_export(c: TestClient) -> Answers:
    pads = "/api/scratch"
    one = c.post(pads, json={"body": "keep me for later"}).json()
    c.post(f"{pads}/{one['id']}/archive", json={"base_rev": one["rev"]})
    yield ("POST", f"{pads}/archive/query"), c.post(f"{pads}/archive/query", json={"q": ""})
    gone = c.post(pads, json={"body": "throw me away"}).json()
    c.delete(f"{pads}/{gone['id']}")
    listed = c.get(f"{pads}/trash")
    yield ("GET", f"{pads}/trash"), listed
    query = {"until": listed.json()["snapshot"], "expect": listed.json()["total"]}
    yield ("DELETE", f"{pads}/trash"), c.delete(f"{pads}/trash", params=query)
    c.post("/api/boards", json={"title": "To draw"})
    yield ("GET", "/api/export-all/boards"), c.get("/api/export-all/boards")


def _dialogues(c: TestClient) -> Answers:
    base = "/api/dialogues"
    today = "2026-11-24"
    head = {"title": "Dialogue", "day": today, "period_from": "2026-01-01", "period_to": today}
    pid = c.post("/api/people-overview", json={"name": "Kim Roe"}).json()["id"]
    c.post("/api/tasks", json={"title": "Handed to Kim", "with_person_id": pid})
    task = c.post("/api/tasks", json={"title": "Finished for the page"}).json()["id"]
    c.patch(f"/api/tasks/{task}", json={"status": "done"})
    c.post(
        base, json={"id": "dialogue-before", **head, "day": "2026-06-01", "period_to": "2026-06-01"}
    )
    c.post(f"{base}/dialogue-before/items", json={"id": "line-before", "kind": "own", "text": "x"})
    note = c.post(f"{base}/dialogue-before/page", json={}).json()
    c.patch(f"/api/notes/{note['id']}", json={"body": "- [ ] agreed\n"})
    made = c.post(base, json={"id": "dialogue-now", **head})
    yield ("POST", base), made
    one = f"{base}/dialogue-now"
    line = {"id": "line-one", "kind": "task", "ref": task}
    c.post(f"{one}/items", json=line)
    yield ("GET", base), c.get(base)
    yield ("GET", f"{base}/{{ident}}/holds"), c.get(f"{one}/holds")
    yield ("GET", f"{base}/{{ident}}/holds/all"), c.get(f"{one}/holds/all?person={pid}")
    yield ("GET", f"{base}/{{ident}}/field"), c.get(f"{one}/field?name=ask")
    written = c.post(f"{one}/page", json={})
    yield ("POST", f"{base}/{{ident}}/page"), written
    c.patch(f"/api/notes/{written.json()['id']}", json={"body": "emptied\n"})  # "was in the note"
    yield ("GET", f"{base}/{{ident}}"), c.get(one)
    token = c.delete(one)
    yield ("DELETE", f"{base}/{{ident}}"), token
    back = {"token": token.json()["undo_token"]}
    yield ("POST", f"{base}/undo"), c.post(f"{base}/undo", json=back)


AREAS: dict[str, Area] = {
    "dialogues": Area(
        [
            ("GET", "/api/dialogues"),
            ("POST", "/api/dialogues"),
            ("GET", "/api/dialogues/{ident}"),
            ("DELETE", "/api/dialogues/{ident}"),
            ("POST", "/api/dialogues/undo"),
            ("GET", "/api/dialogues/{ident}/holds"),
            ("GET", "/api/dialogues/{ident}/holds/all"),
            ("GET", "/api/dialogues/{ident}/field"),
            ("POST", "/api/dialogues/{ident}/page"),
        ],
        _dialogues,
    ),
    "mandalas": Area(
        [
            ("GET", "/api/mandalas"),
            ("POST", "/api/mandalas"),
            ("GET", "/api/mandalas/{chart_id}"),
            ("PUT", "/api/mandalas/{chart_id}/cells/{place}"),
            ("POST", "/api/mandalas/{chart_id}/cells/{place}/task"),
            ("PUT", "/api/mandalas/{chart_id}/cells/{place}/done"),
            ("POST", "/api/mandalas/{chart_id}/restore"),
        ],
        _mandalas,
    ),
    "renewals": Area(
        [
            ("GET", "/api/renewals"),
            ("POST", "/api/renewals"),
            ("PATCH", "/api/renewals/{renewal_id}"),
            ("POST", "/api/renewals/{renewal_id}/renew"),
            ("POST", "/api/renewals/{renewal_id}/unrenew"),
            ("POST", "/api/renewals/{renewal_id}/restore"),
        ],
        _renewals,
    ),
    "reminders": Area(
        [("GET", "/api/reminders/here"), ("POST", "/api/reminders/test")],
        _reminders,
    ),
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
            ("GET", "/api/prepare"),
            ("GET", "/api/prepare/lines"),
            ("POST", "/api/prepare/note/undo"),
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
    "planning": Area(
        [
            ("GET", "/api/tasks/count"),
            ("GET", "/api/tasks/without-estimate"),
            ("POST", "/api/tasks/default-estimate"),
            ("POST", "/api/tasks/default-estimate/undo"),
            ("DELETE", "/api/tasks/trash"),
            ("POST", "/api/days/{day}/roll-over"),
            ("POST", "/api/weeks/{day}/roll-over"),
            ("POST", "/api/weeks/roll-over/undo"),
            ("GET", "/api/days/{day}/review-draft"),
            ("GET", "/api/calendar/month/{month}"),
            ("GET", "/api/projects/stats"),
            ("POST", "/api/capture/ai"),
            ("POST", "/api/meetings/schedule"),
            ("PATCH", "/api/meeting-series/{series_key}/plan"),
            ("PATCH", "/api/meeting-series/{series_key:path}"),
            ("DELETE", "/api/meeting-series/{series_key}"),
            ("GET", "/api/calendar/last-import"),
            ("DELETE", "/api/people/{person_id}"),
        ],
        _planning,
    ),
    "boards": Area(
        [
            ("GET", "/api/boards/{board_id}"),
            ("POST", "/api/boards/{board_id}/changes"),
            ("GET", "/api/boards/{board_id}/revision"),
            ("POST", "/api/boards/{board_id}/items/{item_id}/to-task"),
            ("GET", "/api/boards/{board_id}/versions/{number}"),
            ("POST", "/api/boards/{board_id}/images"),
            ("POST", "/api/boards/import"),
            ("POST", "/api/boards/versions/remove"),
            ("POST", "/api/boards/trash/purge"),
        ],
        _boards,
    ),
    "notes": Area(
        [
            ("GET", "/api/notes/trash"),
            ("DELETE", "/api/notes/trash"),
            ("GET", "/api/notes/tags"),
            ("GET", "/api/notes/titles"),
            ("GET", "/api/notes/graph"),
            ("GET", "/api/notes/{note_id}/connections"),
            ("POST", "/api/notes/import"),
            ("POST", "/api/notes/attachments"),
        ],
        _notes,
    ),
    "settings": Area(
        [
            ("GET", "/api/lock"),
            ("POST", "/api/lock/setup"),
            ("POST", "/api/lock/unlock"),
            ("POST", "/api/lock/use"),
            ("POST", "/api/lock/password"),
            ("PATCH", "/api/lock"),
            ("GET", "/api/workflows/schedules"),
            ("POST", "/api/documents/reindex"),
            ("POST", "/api/documents/{doc_id}/reindex"),
            ("GET", "/api/ai/config"),
            ("PUT", "/api/ai/config"),
            ("POST", "/api/ai/test"),
            ("GET", "/api/ai/status"),
            ("DELETE", "/api/goals/{goal_id}"),
            ("POST", "/api/skills/{skill_id}/evidence"),
            ("DELETE", "/api/skills/{skill_id}"),
            ("POST", "/api/career/expectations/{expectation_id}/evidence"),
            ("DELETE", "/api/career/expectations/{expectation_id}"),
        ],
        _settings,
    ),
    "scratch_export": Area(
        [
            ("POST", "/api/scratch/archive/query"),
            ("GET", "/api/scratch/trash"),
            ("DELETE", "/api/scratch/trash"),
            ("GET", "/api/export-all/boards"),
        ],
        _scratch_export,
    ),
}
