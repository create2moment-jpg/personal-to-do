"""A meeting and a series can belong to a project (B-179, migration 0052)."""

from __future__ import annotations

import io
import json
import sqlite3
import zipfile
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.cli import main as cli
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.shared.clock import FixedClock
from tests.integration.test_project_page import made, project

ICS = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:sync-1
SUMMARY:Sync
DTSTART:{day}T090000Z
DTEND:{day}T093000Z
RRULE:FREQ=WEEKLY;COUNT=3
END:VEVENT
END:VCALENDAR
"""


def week_of(client: TestClient, start: str, end: str) -> list[dict[str, Any]]:
    return client.get(f"/api/meetings?start={start}&end={end}").json()


def projects_of(client: TestClient, key: str) -> list[str | None]:
    found = week_of(client, "2026-11-01", "2026-12-31")
    return [m["project_id"] for m in found if m["series_key"] == key]


def scheduled(client: TestClient, clock: FixedClock, **more: Any) -> dict[str, Any]:
    body = {
        "title": "Standup",
        "day": clock.today().isoformat(),
        "start_time": "09:00",
        "minutes": 15,
        **more,
    }
    return made(client, "/api/meetings/schedule", body)


def test_a_meeting_and_a_call_take_a_project(client: TestClient, clock: FixedClock) -> None:
    pid = project(client)["id"]
    one = scheduled(client, clock, project_id=pid)["meeting"]
    assert one["project_id"] == pid
    call = made(
        client,
        "/api/meetings",
        {"title": "Ring", "start_at": clock.now().isoformat(), "minutes": 5, "project_id": pid},
    )
    assert call["project_id"] == pid
    r = client.patch(f"/api/meetings/{call['id']}", json={"project_id": None})
    assert r.json()["project_id"] is None
    r = client.patch(f"/api/meetings/{call['id']}", json={"rating": 4})
    assert r.json()["project_id"] is None
    assert client.patch(f"/api/meetings/{one['id']}", json={"project_id": "no"}).status_code == 404


def test_an_occurrence_follows_the_series_until_it_is_changed_itself(
    client: TestClient, clock: FixedClock
) -> None:
    atlas, other = project(client)["id"], project(client, "Other")["id"]
    key = scheduled(client, clock, project_id=atlas, recurrence={"freq": "daily", "count": 4})[
        "series_key"
    ]
    assert projects_of(client, key) == [atlas] * 4
    second = [m for m in week_of(client, "2026-11-01", "2026-12-31") if m["series_key"] == key][1]
    client.patch(f"/api/meetings/{second['id']}", json={"project_id": other})
    r = client.patch(f"/api/meeting-series/{key}", json={"project_id": None})
    assert r.status_code == 200, r.text
    assert projects_of(client, key) == [None, other, None, None]
    r = client.patch(f"/api/meeting-series/{key}/plan", json={"project_id": atlas, "minutes": 20})
    assert r.status_code == 200, r.text
    assert projects_of(client, key) == [atlas, other, atlas, atlas]
    # chosen as the series' own again: it follows again
    client.patch(f"/api/meetings/{second['id']}", json={"project_id": atlas})
    client.patch(f"/api/meeting-series/{key}", json={"project_id": other})
    assert projects_of(client, key) == [other] * 4
    listed = client.get("/api/meeting-series").json()
    assert [s["project_id"] for s in listed] == [other]


def test_a_meeting_left_out_of_the_project_stays_out(client: TestClient, clock: FixedClock) -> None:
    atlas = project(client)["id"]
    key = scheduled(client, clock, project_id=atlas, recurrence={"freq": "daily", "count": 2})[
        "series_key"
    ]
    first = next(m for m in week_of(client, "2026-11-01", "2026-12-31") if m["series_key"] == key)
    client.patch(f"/api/meetings/{first['id']}", json={"project_id": None})
    assert projects_of(client, key) == [None, atlas]


def test_deleting_a_project_clears_it_and_deletes_nothing(
    client: TestClient, clock: FixedClock
) -> None:
    atlas, other = project(client)["id"], project(client, "Other")["id"]
    one = scheduled(client, clock, project_id=atlas)["meeting"]
    key = scheduled(client, clock, project_id=atlas, recurrence={"freq": "daily", "count": 3})[
        "series_key"
    ]
    moved = next(m for m in week_of(client, "2026-11-01", "2026-12-31") if m["series_key"] == key)
    client.patch(f"/api/meetings/{moved['id']}", json={"project_id": other})
    assert client.delete(f"/api/projects/{other}").status_code < 300
    assert projects_of(client, key) == [atlas] * 3  # it follows its series again
    assert client.delete(f"/api/projects/{atlas}").status_code < 300
    assert projects_of(client, key) == [None] * 3
    assert client.get(f"/api/meetings/{one['id']}").json()["project_id"] is None


def test_an_import_again_keeps_the_project(client: TestClient, clock: FixedClock) -> None:
    atlas = project(client)["id"]
    text = ICS.format(day=clock.today().strftime("%Y%m%d"))
    made(client, "/api/calendar/import", {"filename": "a.ics", "content": text})
    key = client.get("/api/meeting-series").json()[0]["series_key"]
    client.patch(f"/api/meeting-series/{key}", json={"project_id": atlas})
    r = client.post("/api/calendar/import", json={"filename": "a.ics", "content": text})
    assert r.status_code == 200, r.text
    assert projects_of(client, key) == [atlas] * 3


def test_plus_project_in_quick_capture(client: TestClient) -> None:
    pid = project(client, "Data Platform")["id"]
    got = made(client, "/api/capture", {"text": "meeting: Plan with Ana +data-platform ~1h"})
    assert got["meeting"]["project_id"] == pid and got["meeting"]["people"] == ["Ana"]
    assert got["meeting"]["title"] == "Plan"
    got = made(client, "/api/capture", {"text": "call: Priya / review +data-platform ~15m"})
    assert got["meeting"]["project_id"] == pid and got["meeting"]["title"] == "review"
    got = made(client, "/api/capture", {"text": "meeting: Retro +data-platform weekly 3 times"})
    assert projects_of(client, got["series"]["series_key"]) == [pid] * 3
    got = made(client, "/api/capture", {"text": "call: Priya / ring +49 30 12 +nowhere"})
    assert (
        got["meeting"]["project_id"] is None
        and got["meeting"]["title"] == "ring +49 30 12 +nowhere"
    )
    assert any("nowhere" in w for w in got["warnings"])
    # "+Ben" is not a project: it stays where it was typed, and a real project is still taken
    got = made(client, "/api/capture", {"text": "call: Priya +Ben"})
    assert (got["meeting"]["people"], got["meeting"]["title"]) == (["Priya"], "+Ben")
    got = made(client, "/api/capture", {"text": "meeting: Plan +Ben +data-platform +data-platform"})
    assert got["meeting"]["project_id"] == pid
    assert got["meeting"]["title"] == "Plan +Ben +data-platform"
    seen = client.post("/api/capture/preview", json={"text": "call: Priya +Ben"}).json()
    assert (seen["project_hint"], seen["project_name"], seen["title"]) == ("Ben", None, "+Ben")


def test_export_carries_the_project_and_import_reads_it(
    client: TestClient, container: Container, clock: FixedClock, tmp_path: Any
) -> None:
    atlas = project(client)["id"]
    scheduled(client, clock, project_id=atlas, recurrence={"freq": "daily", "count": 2})
    r = client.post("/api/export-all", json={})
    assert r.status_code == 200, r.text[:200]
    with zipfile.ZipFile(io.BytesIO(r.content)) as archive:
        for wanted in ("meetings.csv", "meeting series.csv"):
            name = next(n for n in archive.namelist() if n.lower().endswith(wanted))
            table = archive.read(name).decode("utf-8-sig")
            assert "Project" in table and "Atlas" in table
    source = tmp_path / "old.json"
    meeting = {
        "ref": "m1",
        "title": "Carried",
        "start": "2026-11-01T10:00:00+00:00",
        "minutes": 30,
        "project": "Atlas",
    }
    head = {"format": "ppos-import", "version": 1, "source": "Old tool"}
    source.write_text(json.dumps(head | {"meetings": [meeting]}))
    assert (
        cli(
            ["--data-dir", str(container.settings.local_data_dir), "import", str(source), "--apply"]
        )
        == 0
    )
    found = week_of(client, "2026-11-01", "2026-11-01")
    assert [(m["title"], m["project_id"]) for m in found] == [("Carried", atlas)]


def test_migration_up_down_and_up_again(
    client: TestClient, settings: Settings, clock: FixedClock
) -> None:
    atlas = project(client)["id"]
    scheduled(client, clock, project_id=atlas, recurrence={"freq": "daily", "count": 2})
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    conn = sqlite3.connect(settings.db_path, isolation_level=None)
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        count = "SELECT count(*) FROM meetings"
        assert conn.execute(count).fetchone()[0] == 2
        mig.downgrade(conn, migrations, steps=mig.current_version(conn) - 51)
        columns = [r[1] for r in conn.execute("PRAGMA table_info(meetings)")]
        assert "project_id" not in columns and "project_own" not in columns
        assert conn.execute(count).fetchone()[0] == 2
        mig.upgrade(conn, migrations)
        assert conn.execute(count).fetchone()[0] == 2
        assert conn.execute("SELECT what FROM recorded_since").fetchall() == [("board_edits",)]
    finally:
        conn.close()


def _series(*days: tuple[str, str], uid: str = "move") -> str:
    """One calendar entry: a single meeting, or (with two days or more) a weekly one."""
    day, start = days[0]
    end = f"{int(start[:2]) + 1:02d}{start[2:]}"
    rule = f"RRULE:FREQ=WEEKLY;COUNT={len(days)}\n" if len(days) > 1 else ""
    return (
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\nBEGIN:VEVENT\n"
        f"UID:{uid}@t\nSUMMARY:Sync\nDTSTART:{day}T{start}Z\nDTEND:{day}T{end}Z\n{rule}"
        "END:VEVENT\nEND:VCALENDAR\n"
    )


def _listed(client: TestClient) -> list[tuple[str, str | None]]:
    rows = week_of(client, "2026-11-24", "2027-01-31")
    return [(m["start_at"][:10], m["project_id"]) for m in rows if not m["source_cancelled"]]


@pytest.mark.parametrize("remove_missing", [False, True])
def test_a_single_meeting_made_repeating_keeps_its_project(
    client: TestClient, container: Container, remove_missing: bool
) -> None:
    pid = project(client, "Atlas")["id"]
    container.meetings.import_ics("cal.ics", _series(("20261201", "100000")))
    ident = week_of(client, "2026-12-01", "2026-12-01")[0]["id"]
    assert client.patch(f"/api/meetings/{ident}", json={"project_id": pid}).status_code == 200
    weekly = _series(("20261202", "100000"), ("20261209", "100000"), ("20261216", "100000"))
    r = container.meetings.import_ics("cal.ics", weekly, remove_missing=remove_missing)
    assert [m.id for m in r.removable if m.project_own] == []
    got = _listed(client)
    assert [p for d, p in got if d >= "2026-12-02"] == [pid, pid, pid], got


def test_a_moved_day_with_its_own_project_keeps_it(
    client: TestClient, container: Container
) -> None:
    pid = project(client, "Atlas")["id"]
    weekly = _series(("20261201", "100000"), ("20261208", "100000"))
    container.meetings.import_ics("cal.ics", weekly)
    ident = week_of(client, "2026-12-01", "2026-12-01")[0]["id"]
    assert client.patch(f"/api/meetings/{ident}", json={"project_id": pid}).status_code == 200
    # the whole series moves a day: the days are new meetings, one a week for one a week
    container.meetings.import_ics(
        "cal.ics", _series(("20261202", "100000"), ("20261209", "100000")), remove_missing=True
    )
    got = _listed(client)
    assert got == [("2026-12-02", pid), ("2026-12-09", None)], got
