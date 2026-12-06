"""Re-importing a calendar must never silently hide meetings (QA finding 1)."""

from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from ppos.bootstrap import Container


def _ics(*events: tuple[str, str, str, str, str]) -> str:
    """(uid, summary, day, start, end) in UTC, e.g.("a", "Sync", "20261201", "100000", "110000")."""
    body = "".join(
        f"BEGIN:VEVENT\nUID:{u}@t\nSUMMARY:{s}\nDTSTART:{d}T{a}Z\nDTEND:{d}T{b}Z\nEND:VEVENT\n"
        for u, s, d, a, b in events
    )
    return f"BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\n{body}END:VCALENDAR\n"


def _titles(c: Container) -> list[str]:
    now = datetime(2026, 11, 24, tzinfo=timezone.utc)
    ms, _ = c.meetings.between((now - timedelta(days=30)).date(), (now + timedelta(days=60)).date())
    return sorted(m.title for m in ms)


FIRST = _ics(
    ("arch", "Architecture review", "20261120", "100000", "110000"),  # past
    ("future-a", "Future sync", "20261203", "100000", "110000"),
    ("future-b", "Future retro", "20261204", "100000", "110000"),
)


def test_reviewer_scenario_other_file_never_hides_meetings(container: Container) -> None:
    """Rated past meeting + a second, smaller file (a different export) hides nothing."""
    c = container
    c.meetings.import_ics("outlook-all.ics", FIRST)
    past = next(
        m
        for m in c.meetings.between(datetime(2026, 11, 19).date(), datetime(2026, 11, 21).date())[0]
        if m.title == "Architecture review"
    )
    c.meetings.update(
        past.id, {"rating": 5, "note": "Decided to adopt hybrid retrieval", "people": ["Marcus"]}
    )

    r = c.meetings.import_ics(
        "next-30-days.ics",
        _ics(("only", "Only event", "20261205", "090000", "093000")),
        remove_missing=True,
    )
    assert r.cancelled == 0 and r.removable == []
    assert _titles(c) == ["Architecture review", "Future retro", "Future sync", "Only event"]
    m = c.meetings.between(datetime(2026, 11, 19).date(), datetime(2026, 11, 21).date())[0][0]
    assert m.rating == 5 and m.note and m.people_ids


def test_same_file_drops_only_future_untouched_and_needs_confirmation(container: Container) -> None:
    c = container
    c.meetings.import_ics("cal.ics", FIRST)
    ms, _ = c.meetings.between(datetime(2026, 12, 3).date(), datetime(2026, 12, 4).date())
    retro = next(m for m in ms if m.title == "Future retro")
    c.meetings.update(retro.id, {"note": "bring numbers"})  # touched: kept
    smaller = _ics(("only", "Only event", "20261205", "090000", "093000"))

    preview = c.meetings.import_ics("cal.ics", smaller)  # not confirmed: nothing removed
    assert preview.cancelled == 0
    assert [m.title for m in preview.removable] == ["Future sync"]  # past + touched are safe
    assert "Future sync" in _titles(c)

    done = c.meetings.import_ics("cal.ics", smaller, remove_missing=True)
    assert done.cancelled == 1 and done.removable == []
    assert _titles(c) == ["Architecture review", "Future retro", "Only event"]


def test_import_api_reports_removable_and_confirms(client: TestClient) -> None:
    body = {"filename": "cal.ics", "content": FIRST}
    r = client.post("/api/calendar/import", json=body).json()
    assert r["created"] == 3 and r["removable"] == []
    smaller = {
        "filename": "cal.ics",
        "content": _ics(("only", "Only event", "20261205", "090000", "093000")),
    }
    r = client.post("/api/calendar/import", json=smaller).json()
    assert r["cancelled"] == 0 and {m["title"] for m in r["removable"]} == {
        "Future sync",
        "Future retro",
    }
    r = client.post("/api/calendar/import", json={**smaller, "remove_missing": True}).json()
    assert r["cancelled"] == 2 and r["removable"] == []


def test_call_people_deduped_and_person_rename(client: TestClient) -> None:
    r = client.post(
        "/api/meetings",
        json={
            "title": "x",
            "people": ["Priya", "priya"],
            "start_at": "2026-11-20T10:00:00Z",
            "minutes": 30,
            "note": "hello",
        },
    ).json()
    assert r["people"] == ["Priya"] and r["note"] == "hello"
    pid = client.get("/api/people").json()[0]["id"]
    assert (
        client.patch(f"/api/people-overview/{pid}", json={"name": "  Priya  S "}).status_code == 204
    )
    assert client.get(f"/api/people-overview/{pid}").json()["name"] == "Priya S"
    other = client.post("/api/people-overview", json={"name": "Lee"}).json()["id"]
    assert (
        client.patch(f"/api/people-overview/{other}", json={"name": "priya s"}).status_code == 422
    )
    assert client.patch(f"/api/people-overview/{other}", json={"name": " "}).status_code == 422
    assert client.delete(f"/api/people/{other}").status_code == 204


def test_edit_meeting_notes_people_title_time(client: TestClient) -> None:
    m = client.post(
        "/api/meetings", json={"title": "Chat", "start_at": "2026-11-20T10:00:00Z", "minutes": 30}
    ).json()
    r = client.patch(
        f"/api/meetings/{m['id']}",
        json={
            "title": "Chat 2",
            "note": "agreed",
            "people": ["Ana"],
            "minutes": 45,
            "start_at": "2026-11-20T11:00:00Z",
        },
    ).json()
    assert r["title"] == "Chat 2" and r["note"] == "agreed" and r["people"] == ["Ana"]
    assert r["duration_minutes"] == 45 and r["start_at"].startswith("2026-11-20T11:00")


def test_get_one_meeting(client: TestClient) -> None:
    m = client.post(
        "/api/meetings",
        json={"title": "Chat", "start_at": "2026-11-20T10:00:00Z", "minutes": 30, "note": "n"},
    ).json()
    got = client.get(f"/api/meetings/{m['id']}").json()
    assert got["title"] == "Chat" and got["note"] == "n" and got["source"] == "manual"
    assert client.get("/api/meetings/nope").status_code == 404
