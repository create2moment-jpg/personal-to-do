"""A project's page (B-179): one read that gathers what is there, and the two new fields."""

from __future__ import annotations

import io
import sqlite3
import zipfile
from typing import Any

from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.shared.clock import FixedClock

PASSWORD = "correct horse battery"


def made(client: TestClient, path: str, body: dict[str, Any]) -> dict[str, Any]:
    r = client.post(path, json=body)
    assert r.status_code < 300, r.text
    return r.json()


def project(client: TestClient, name: str = "Atlas", **fields: Any) -> dict[str, Any]:
    return made(client, "/api/projects", {"name": name, **fields})


def page(client: TestClient, pid: str, query: str = "") -> dict[str, Any]:
    r = client.get(f"/api/projects/{pid}/page{query}")
    assert r.status_code == 200, r.text
    return r.json()


def task(client: TestClient, pid: str, title: str, **fields: Any) -> dict[str, Any]:
    return made(client, "/api/tasks", {"title": title, "project_id": pid, **fields})


def titles(rows: list[dict[str, Any]]) -> list[str]:
    return [r["title"] for r in rows]


def test_a_new_project_has_an_empty_page(client: TestClient) -> None:
    p = project(client)
    assert (p["kind"], p["next_step"]) == ("outcome", "")
    got = page(client, p["id"])
    assert got["project"] == p
    assert got["open"] == got["done"] == 0
    assert got["in_progress"] == got["blocked"] == got["next"] == got["recent"] == []
    assert got["notes"] == got["boards"] == []


def test_an_unknown_project_is_not_found(client: TestClient) -> None:
    assert client.get("/api/projects/nothing/page").status_code == 404


def test_now_in_progress_blocked_and_next(client: TestClient, clock: FixedClock) -> None:
    pid = project(client)["id"]
    other = project(client, "Other")["id"]
    task(client, other, "Elsewhere", status="in_progress")
    task(client, pid, "Running", status="in_progress")
    task(client, pid, "Stuck", status="blocked")
    waits = task(client, pid, "Waits", status="planned", priority=1)
    first = task(client, other, "Ask for the data")
    r = client.put(f"/api/tasks/{waits['id']}/dependencies/{first['id']}")
    assert r.status_code < 300, r.text
    task(client, pid, "Backlog P3", priority=3)
    task(client, pid, "Backlog P1", priority=1)
    task(client, pid, "Planned later", status="planned", scheduled_date="2026-12-01")
    task(client, pid, "Planned soon", status="planned", scheduled_date="2026-11-25")
    for i in range(3):
        task(client, pid, f"Someday {i}", priority=4)
    whole = task(client, pid, "With a step", priority=2)
    task(client, pid, "A step", parent_id=whole["id"])
    task(client, pid, "Finished", status="done")
    got = page(client, pid)
    assert titles(got["in_progress"]) == ["Running"]
    assert [(b["task"]["title"], b["waits_for"]) for b in got["blocked"]] == [
        ("Waits", ["Ask for the data"]),
        ("Stuck", []),
    ]
    assert titles(got["next"]) == [
        "Planned soon", "Planned later", "Backlog P1", "With a step", "Backlog P3",
    ]  # fmt: skip
    assert (got["next_total"], len(got["next"])) == (8, 5)
    assert (got["open"], got["done"], got["done_week"]) == (11, 1, 1)
    assert client.get("/api/projects/stats").json()[pid] == {"open": 11, "done": 1}
    everything = page(client, pid, "?all_next=true")
    assert len(everything["next"]) == everything["next_total"] == 8


def test_where_i_left_off_is_read_from_the_data(client: TestClient, clock: FixedClock) -> None:
    pid = project(client)["id"]
    old = task(client, pid, "Old task")
    gone = task(client, pid, "Deleted task")
    client.delete(f"/api/tasks/{gone['id']}")
    clock.advance(hours=1)
    note = made(client, "/api/notes", {"title": "A note", "project_id": pid})
    clock.advance(hours=1)
    board = made(client, "/api/boards", {"title": "A board"})
    assert (
        client.patch(f"/api/boards/{board['id']}/home", json={"project_id": pid}).status_code == 200
    )
    clock.advance(hours=1)
    client.post(f"/api/tasks/{old['id']}/move", json={"status": "done"})
    got = page(client, pid)
    assert [(r["kind"], r["title"], r["what"]) for r in got["recent"]] == [
        ("task", "Old task", "done"),
        ("board", "A board", "added"),
        ("note", "A note", "added"),
    ]
    assert titles(got["notes"]) == ["A note"] and titles(got["boards"]) == ["A board"]
    assert (got["notes_total"], got["boards_total"]) == (1, 1)
    clock.advance(hours=1)
    client.patch(f"/api/notes/{note['id']}", json={"body": "more", "base_rev": note["rev"]})
    assert page(client, pid)["recent"][0] | {"at": ""} == {
        "kind": "note", "id": note["id"], "title": "A note", "at": "", "what": "edited",
        "locked": False,
    }  # fmt: skip
    clock.advance(hours=1)
    for i in range(5):
        task(client, pid, f"New {i}")
    got = page(client, pid)
    assert [r["what"] for r in got["recent"]] == ["added"] * 5


def test_locked_notes_and_boards_show_their_title_and_nothing_else(
    client: TestClient, clock: FixedClock
) -> None:
    pid = project(client)["id"]
    secret = "zebrasecretwords"
    assert client.post("/api/lock/setup", json={"password": PASSWORD}).status_code < 300
    made(client, "/api/notes", {"title": "Sealed note", "body": secret, "project_id": pid,
                                "locked": True})  # fmt: skip
    plain = made(client, "/api/notes", {"title": "Open note", "body": "openbodywords",
                                        "project_id": pid})  # fmt: skip
    board = made(client, "/api/boards", {"title": "Sealed board", "locked": True})
    client.patch(f"/api/boards/{board['id']}/home", json={"project_id": pid})
    for open_still in (True, False):
        if not open_still:
            assert client.post("/api/lock/lock").status_code < 300
        answer = client.get(f"/api/projects/{pid}/page")
        assert answer.status_code == 200
        assert secret not in answer.text and "openbodywords" not in answer.text
        got = answer.json()
        assert {(n["title"], n["locked"]) for n in got["notes"]} == {
            ("Sealed note", True),
            ("Open note", False),
        }
        assert [(b["title"], b["locked"]) for b in got["boards"]] == [("Sealed board", True)]
    assert plain["title"] == "Open note"


def test_the_next_step_is_one_line_and_another_window_is_not_overwritten(
    client: TestClient,
) -> None:
    p = project(client, kind="ongoing")
    url = f"/api/projects/{p['id']}"
    r = client.patch(
        url, json={"next_step": " Ask Ana\nfor the numbers ", "base": {"next_step": ""}}
    )
    assert r.status_code == 200 and r.json()["next_step"] == "Ask Ana for the numbers"
    r = client.patch(url, json={"next_step": "Something else", "base": {"next_step": ""}})
    assert r.status_code == 409
    assert page(client, p["id"])["project"]["next_step"] == "Ask Ana for the numbers"
    assert client.patch(url, json={"kind": "outcome"}).json()["kind"] == "outcome"
    assert client.patch(url, json={"kind": "sprint"}).status_code == 422
    assert client.patch(url, json={"next_step": "x" * 501}).status_code == 422


def test_an_archived_or_deleted_project(client: TestClient) -> None:
    pid = project(client)["id"]
    t = task(client, pid, "Kept")
    client.patch(f"/api/projects/{pid}", json={"status": "archived"})
    assert titles(page(client, pid)["next"]) == ["Kept"]
    assert client.delete(f"/api/projects/{pid}").status_code == 204
    assert client.get(f"/api/projects/{pid}/page").status_code == 404
    assert client.get(f"/api/tasks/{t['id']}").json()["project_id"] is None


def test_the_migration_goes_up_down_and_up_again_with_data(
    container: Container, settings: Settings
) -> None:
    container.projects.create("Atlas", kind="ongoing", next_step="Read the log")
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    conn = sqlite3.connect(settings.db_path, isolation_level=None)
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        mig.downgrade(conn, migrations, steps=mig.current_version(conn) - 50)
        columns = [r[1] for r in conn.execute("PRAGMA table_info(projects)")]
        assert "kind" not in columns and "next_step" not in columns
        assert conn.execute("SELECT name FROM projects").fetchall() == [("Atlas",)]
        mig.upgrade(conn, migrations)
        assert conn.execute("SELECT kind, next_step FROM projects").fetchall() == [("outcome", "")]
    finally:
        conn.close()


def test_export_and_import_carry_the_new_fields(client: TestClient) -> None:
    project(client, kind="ongoing", next_step="Read the log")
    r = client.post("/api/export-all", json={})
    assert r.status_code == 200, r.text[:200]
    with zipfile.ZipFile(io.BytesIO(r.content)) as archive:
        name = next(n for n in archive.namelist() if n.lower().endswith("projects.csv"))
        table = archive.read(name).decode("utf-8-sig")
    assert "Next step" in table and "ongoing" in table and "Read the log" in table


def test_the_last_done_are_listed_and_looking_at_a_board_is_no_edit(
    client: TestClient, clock: FixedClock
) -> None:
    pid = project(client)["id"]
    for i in range(12):
        task(client, pid, f"Finished {i}", status="done")
        clock.advance(minutes=2)
    board = made(client, "/api/boards", {"title": "Sketch"})
    r = client.patch(f"/api/boards/{board['id']}/home", json={"project_id": pid})
    assert r.status_code == 200, r.text
    clock.advance(hours=3)
    before = page(client, pid)
    assert titles(before["done_latest"]) == [f"Finished {i}" for i in range(11, 1, -1)]
    assert before["done"] == 12
    view = {"viewport": {"x": 40, "y": 2, "zoom": 2}}
    assert client.patch(f"/api/boards/{board['id']}", json=view).status_code == 200
    after = page(client, pid)
    assert after["recent"] == before["recent"] and after["boards"] == before["boards"]
    assert [r["what"] for r in after["recent"] if r["kind"] == "board"] in ([], ["added"])


def test_side_by_side_answers_for_every_project_in_one_read(
    client: TestClient, clock: FixedClock
) -> None:
    atlas = project(client, "Atlas", next_step="Ask Ana")["id"]
    quiet = project(client, "Quiet")["id"]
    old = project(client, "Old")["id"]
    client.patch(f"/api/projects/{old}", json={"status": "archived"})
    for i in range(7):
        task(client, atlas, f"Running {i}", status="in_progress", priority=4 if i else 1)
    first = task(client, atlas, "Ask for the data")
    waits = task(client, atlas, "Waits", status="planned")
    r = client.put(f"/api/tasks/{waits['id']}/dependencies/{first['id']}")
    assert r.status_code < 300, r.text
    columns = client.get("/api/projects/side-by-side").json()
    assert [c["project"]["name"] for c in columns] == ["Atlas", "Quiet"]
    a, q = columns
    assert a["project"]["next_step"] == "Ask Ana"
    assert (a["in_progress_total"], len(a["in_progress"])) == (7, 5)
    assert a["in_progress"][0]["title"] == "Running 0"
    assert [(t["title"], t["waits_for"]) for t in a["blocked"]] == [("Waits", ["Ask for the data"])]
    assert a["last_activity"] is not None
    assert (q["project"]["id"], q["last_activity"], q["in_progress"]) == (quiet, None, [])


def test_a_locked_voice_note_of_a_project_is_filed_there_once(
    client: TestClient, container: Container
) -> None:
    pid = project(client)["id"]
    assert client.post("/api/lock/setup", json={"password": PASSWORD}).status_code < 300
    sent = {
        "title": "Heard",
        "body": "secret egrets",
        "locked": True,
        "project_id": pid,
        "client_key": "spoken-key-1",
    }
    first = made(client, "/api/notes", sent)
    assert (first["project_id"], first["locked"]) == (pid, True)
    assert made(client, "/api/notes", sent)["id"] == first["id"]  # an answer that was lost
    client.post("/api/lock/lock")
    got = client.get(f"/api/projects/{pid}/page")
    assert titles(got.json()["notes"]) == ["Heard"] and got.json()["notes_total"] == 1
    assert "egrets" not in got.text


def test_a_new_board_is_filed_in_the_call_that_makes_it(client: TestClient) -> None:
    pid = project(client)["id"]
    board = made(client, "/api/boards", {"title": "Sketch", "project_id": pid})
    assert board["project_id"] == pid
    before = client.get("/api/boards").json()
    r = client.post("/api/boards", json={"title": "Nowhere", "project_id": "gone"})
    assert r.status_code == 404, r.text
    assert client.get("/api/boards").json() == before  # no unfiled board is left behind
