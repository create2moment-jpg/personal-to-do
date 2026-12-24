"""A project's page, step 2 (B-179): its meetings, the people met in them and the weeks."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.infrastructure import sqlite_repos
from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock
from ppos_api.main import create_app
from tests.integration.test_project_page import PASSWORD, made, page, project, task
from tests.integration.test_speed import Counter, Work, big


def meeting(client: TestClient, pid: str, title: str, at: str, **more: Any) -> dict[str, Any]:
    day, time = at.split(" ")
    body = {"title": title, "day": day, "start_time": time, "minutes": 30, "project_id": pid}
    return made(client, "/api/meetings/schedule", {**body, **more})


def activity(client: TestClient, pid: str, query: str = "") -> dict[str, Any]:
    r = client.get(f"/api/projects/{pid}/activity{query}")
    assert r.status_code == 200, r.text
    return r.json()


def log(settings: Settings, kind: str, ident: str, action: str, at: str, details: str) -> None:
    """A row of the history, at a chosen moment (the log itself takes the real time)."""
    conn = sqlite3.connect(settings.db_path)
    with conn:
        conn.execute(
            "INSERT INTO audit_log (at, actor, entity_type, entity_id, action, details)"
            " VALUES (?, 'user', ?, ?, ?, ?)",
            (at, kind, ident, action, details),
        )
    conn.close()


def says(settings: Settings, task_id: str, minutes: int) -> None:
    conn = sqlite3.connect(settings.db_path)
    with conn:
        conn.execute("UPDATE tasks SET actual_minutes = ? WHERE id = ?", (minutes, task_id))
    conn.close()


def test_a_later_correction_comes_off_the_earlier_weeks(
    client: TestClient, clock: FixedClock, settings: Settings
) -> None:
    now = clock.now()
    pid = project(client)["id"]
    ids = [task(client, pid, t)["id"] for t in ("Corrected", "Partly", "Undone")]

    def entry(ident: str, weeks_ago: int, a: int | None, b: int) -> None:
        details = json.dumps({"actual_minutes": {"from": str(a), "to": str(b)}})
        at = (now - timedelta(weeks=weeks_ago)).isoformat()
        log(settings, "task", ident, "update", at, details)

    entry(ids[0], 2, None, 600)
    entry(ids[0], 0, 600, 60)
    entry(ids[1], 20, 0, 100)  # before the twelve weeks
    entry(ids[1], 2, 100, 200)
    entry(ids[1], 1, 200, 260)
    entry(ids[1], 0, 260, 150)  # off the latest first: all of last week, 50 of the one before
    entry(ids[2], 1, 0, 90)  # and taken back without a record
    for ident, minutes in zip(ids, (60, 150, 0), strict=True):
        says(settings, ident, minutes)
    found = activity(client, pid)["weeks"]
    logged = [{t["title"]: t["minutes"] for t in w["logged"]} for w in found[-3:]]
    assert logged == [{"Corrected": 60, "Partly": 50}, {}, {}]


def test_next_and_last_meetings_points_and_people(
    client: TestClient, clock: FixedClock, container: Container
) -> None:
    today = clock.now().date()
    pid = project(client)["id"]
    empty = page(client, pid)
    assert empty["meetings_next"] == empty["meetings_last"] == empty["people"] == []
    day = lambda n: (today + timedelta(days=n)).isoformat()  # noqa: E731
    old = meeting(client, pid, "Kickoff", f"{day(-20)} 10:00", people=["Ana"])["meeting"]
    meeting(client, pid, "Review", f"{day(-3)} 10:00", people=["Ben", "Ana"])
    skipped = meeting(client, pid, "Skipped", f"{day(-2)} 10:00", people=["Zoe"])["meeting"]
    client.patch(f"/api/meetings/{skipped['id']}", json={"status": "skipped"})
    meeting(client, pid, "Weekly", f"{day(1)} 09:00", recurrence={"freq": "weekly"})
    meeting(client, pid, "Plan", f"{day(2)} 09:00", people=["Cy"])
    note = made(client, f"/api/meetings/{old['id']}/note", {})["note_id"]
    body = "## Open points\n- [ ] Send figures\n- [x] Book a room\n- [ ] Ask Ana\n"
    held = client.get(f"/api/notes/{note}").json()
    r = client.patch(f"/api/notes/{note}", json={"body": body, "base_rev": held["rev"]})
    assert r.status_code == 200, r.text
    got = page(client, pid)
    assert [m["title"] for m in got["meetings_next"]] == ["Weekly", "Plan"]  # one of a series
    assert [m["title"] for m in got["meetings_last"]] == ["Review", "Kickoff"]
    kickoff = got["meetings_last"][1]
    assert (kickoff["open_points"], kickoff["open_total"]) == (["Send figures", "Ask Ana"], 2)
    assert [(p["name"], p["meetings"]) for p in got["people"]] == [("Ana", 2), ("Ben", 1)]
    assert got["people_total"] == 2  # not Zoe (skipped) and not Cy (not met yet)


def test_the_weeks_and_what_is_in_them(
    client: TestClient, clock: FixedClock, settings: Settings
) -> None:
    now = clock.now()
    today = now.date()
    pid = project(client)["id"]
    other = project(client, "Other")["id"]
    clock.advance(days=-14)
    first = task(client, pid, "Older", status="done")
    note = made(client, "/api/notes", {"title": "Log", "body": "a", "project_id": pid})
    meeting(client, pid, "Held", f"{clock.now().date().isoformat()} 10:00", people=["Ana"])
    clock.advance(days=14)
    running = task(client, pid, "Running")
    task(client, other, "Elsewhere", status="done")
    meeting(client, pid, "Coming", f"{(today + timedelta(days=1)).isoformat()} 10:00")
    at = now.isoformat()
    spent = lambda a, b: json.dumps({"actual_minutes": {"from": str(a), "to": str(b)}})  # noqa: E731
    log(settings, "task", running["id"], "update", at, spent(0, 50))
    log(settings, "task", running["id"], "update", at, spent(50, 40))  # corrected
    log(settings, "task", first["id"], "update", at, spent(20, 0))  # taken away: not negative
    log(settings, "note", note["id"], "update", at, '{"fields": ["tags"]}')  # only tagged
    says(settings, running["id"], 40)

    weeks = page(client, pid)["weeks"]
    assert len(weeks) == 12
    monday = today - timedelta(days=today.weekday())
    assert weeks[-1]["week"] == monday.isoformat()
    assert [w["tasks"] for w in weeks[-3:]] == [1, 0, 0]
    assert [w["files"] for w in weeks[-3:]] == [1, 0, 0]
    assert [w["meetings"] for w in weeks[-3:]] == [1, 0, 0]  # the coming one is not held
    assert [w["logged_minutes"] for w in weeks[-3:]] == [0, 0, 40]

    log(settings, "note", note["id"], "update", at, '{"fields": ["body"]}')
    found = activity(client, pid, f"?week={today.isoformat()}")
    assert [w["week"] for w in found["weeks"]] == [monday.isoformat()]
    this = found["weeks"][0]
    assert [f["title"] for f in this["files"]] == ["Log"]
    assert [(t["title"], t["minutes"]) for t in this["logged"]] == [("Running", 40)]
    all_weeks = activity(client, pid)["weeks"]
    before = all_weeks[-3]
    assert [t["title"] for t in before["tasks"]] == ["Older"]
    assert [(m["title"], m["minutes"], m["people"]) for m in before["meetings"]] == [
        ("Held", 30, ["Ana"])
    ]
    assert client.get("/api/projects/nothing/activity").status_code == 404


def test_a_board_keeps_a_record_of_its_changes(
    client: TestClient, clock: FixedClock, settings: Settings
) -> None:
    pid = project(client)["id"]
    board = made(client, "/api/boards", {"title": "Sketch", "project_id": pid})
    item = {"id": "a" * 32, "kind": "sticky", "x": 1, "y": 1, "w": 100, "h": 100, "text": "one"}
    for ident, text in (("a" * 32, "one"), ("b" * 32, "two")):
        r = client.post(
            f"/api/boards/{board['id']}/changes",
            json={"upserts": [item | {"id": ident, "text": text}]},
        )
        assert r.status_code == 200, r.text
    conn = sqlite3.connect(settings.db_path)
    rows = conn.execute(
        "SELECT count(*) FROM audit_log WHERE entity_type = 'board' AND action = 'edit'"
    ).fetchone()
    with conn:  # recording began later than the oldest of the weeks
        conn.execute("UPDATE recorded_since SET at = ?", (clock.now().isoformat(),))
    conn.close()
    assert rows == (1,)  # not one for every save

    def recorded() -> int:
        """Rows since the last look; then forgotten, so that the next change is recorded."""
        conn = sqlite3.connect(settings.db_path)
        with conn:
            n = conn.execute(
                "SELECT count(*) FROM audit_log WHERE entity_type = 'board' AND action = 'edit'"
            ).fetchone()[0]
            conn.execute("DROP TRIGGER IF EXISTS audit_log_no_delete")
            conn.execute("DELETE FROM audit_log WHERE action = 'edit'")
        conn.close()
        return n

    recorded()
    assert client.post(f"/api/boards/{board['id']}/items/{'a' * 32}/to-task").status_code == 200
    assert recorded() == 1
    r = client.post(
        f"/api/boards/{board['id']}/outcomes/tasks",
        json={"key": "k" * 32, "items": [{"id": "b" * 32}]},
    )
    assert r.status_code == 200, r.text
    assert recorded() == 1
    assert client.delete(f"/api/boards/{board['id']}").status_code < 300
    recorded()
    assert client.post(f"/api/boards/trash/{board['id']}/restore").status_code == 200
    assert recorded() == 1
    found = activity(client, pid)
    assert found["boards_from"] == clock.now().date().isoformat()
    assert [f["title"] for f in found["weeks"][-1]["files"]] == ["Sketch"]


def test_nothing_of_a_locked_note_but_its_title(client: TestClient, clock: FixedClock) -> None:
    pid = project(client)["id"]
    day = (clock.now().date() - timedelta(days=1)).isoformat()
    m = meeting(client, pid, "Private", f"{day} 10:00")["meeting"]
    note = made(client, f"/api/meetings/{m['id']}/note", {})["note_id"]
    held = client.get(f"/api/notes/{note}").json()
    body = "- [ ] zebrawords to send\n"
    client.patch(f"/api/notes/{note}", json={"body": body, "base_rev": held["rev"]})
    assert client.post("/api/lock/setup", json={"password": PASSWORD}).status_code < 300
    r = client.post(f"/api/notes/{note}/lock", json={})
    assert r.status_code < 300, r.text
    client.post("/api/lock/lock")
    for path in (f"/api/projects/{pid}/page", f"/api/projects/{pid}/activity"):
        got = client.get(path)
        assert got.status_code == 200 and "zebrawords" not in got.text
    last = page(client, pid)["meetings_last"][0]
    assert (last["note_locked"], last["open_points"]) == (True, [])


# ------------------------------------------------------------------------------------ speed
@pytest.fixture(scope="module")
def full(tmp_path_factory: pytest.TempPathFactory) -> Iterator[tuple[TestClient, Counter]]:
    """5,000 notes, 10,000 tasks, 2,000 meetings of five years: a project with a good share of all
    of them and a long history of saves."""
    settings = big.build(tmp_path_factory.mktemp("weeks") / "data", tasks=10_000)
    conn = sqlite3.connect(settings.db_path)
    with conn:
        conn.execute("UPDATE meeting_series SET project_id = 'p1' WHERE rowid % 3 = 0")
        conn.execute(
            "UPDATE meetings SET project_id = 'p1', project_own = 1"
            " WHERE series_key IS NULL AND rowid % 4 = 0"
        )
        conn.execute("UPDATE notes SET home = 'project', project_id = 'p1' WHERE rowid % 5 = 0")
        conn.execute(
            "INSERT INTO meeting_notes (meeting_id, note_id) SELECT m.id, printf('n%07d', m.rowid)"
            " FROM meetings m WHERE m.rowid % 3 = 0"
        )
        stamp = "strftime('%Y-%m-%dT%H:%M:%S+00:00', ?, '-' || (n * 3) || ' days')"
        conn.execute(
            "WITH RECURSIVE k(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM k WHERE n < 39)"
            " INSERT INTO audit_log (at, actor, entity_type, entity_id, action, details)"
            f" SELECT {stamp}, 'user', 'note', notes.id, 'update', '{{\"fields\": [\"body\"]}}'"
            " FROM notes, k WHERE project_id = 'p1'",
            (big.NOW.isoformat(),),
        )
    conn.close()
    counter = Counter()
    with pytest.MonkeyPatch.context() as patch:
        app = create_app(settings, FixedClock(big.NOW))
        patch.setattr(sqlite_repos, "connect", counter.connect)
        headers = {"Authorization": f"Bearer {app.state.api_token}"}
        with TestClient(app, base_url="http://127.0.0.1", headers=headers) as client:
            client.get("/api/notes")
            yield client, counter


# path: (statements, rows, thousands of steps)
LIMITS = {"page": (44, 3500, 2900), "activity": (15, 3300, 2100)}


@pytest.mark.parametrize("what", LIMITS)
def test_the_work_of_a_full_page_stays_small(full: tuple[TestClient, Counter], what: str) -> None:
    client, counter = full
    counter.work = Work()
    r = client.get(f"/api/projects/p1/{what}")
    assert r.status_code == 200, r.text[:300]
    work = counter.work
    print(what, work)
    statements, rows, ksteps = LIMITS[what]
    assert 0 < work.statements <= statements, work
    assert work.rows <= rows, work
    assert work.ksteps <= ksteps, work
    got = r.json()
    weeks = got["weeks"]
    if what == "page":
        assert got["meetings_next"] is not None and got["people"]
        assert sum(w["meetings"] for w in weeks) > 10 and sum(w["files"] for w in weeks) > 100
