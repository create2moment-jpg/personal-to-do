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
    # past meetings are safe; the touched one is listed too, but is only marked cancelled
    assert [m.title for m in preview.removable] == ["Future sync", "Future retro"]
    assert "Future sync" in _titles(c)

    done = c.meetings.import_ics("cal.ics", smaller, remove_missing=True)
    assert done.cancelled == 1 and done.marked_cancelled == 1 and done.removable == []
    assert _titles(c) == ["Architecture review", "Future retro", "Only event"]
    retro = next(
        m
        for m in c.meetings.between(datetime(2026, 12, 3).date(), datetime(2026, 12, 4).date())[0]
        if m.title == "Future retro"
    )
    assert retro.source_cancelled and retro.note == "bring numbers"  # kept, shown as cancelled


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
    assert client.delete(f"/api/people/{other}").status_code == 200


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


def test_moved_meeting_updates_in_place_by_uid(container: Container) -> None:
    c = container
    c.meetings.import_ics("cal.ics", _ics(("m", "Design sync", "20261208", "100000", "110000")))
    first = c.meetings.between(datetime(2026, 12, 8).date(), datetime(2026, 12, 9).date())[0][0]
    c.meetings.update(first.id, {"note": "agenda", "people": ["Aisha"]})
    r = c.meetings.import_ics("cal.ics", _ics(("m", "Design sync", "20261209", "140000", "150000")))
    assert (r.created, r.updated, r.removable) == (0, 1, [])
    ms = c.meetings.between(datetime(2026, 12, 7).date(), datetime(2026, 12, 12).date())[0]
    assert [(m.id, m.start_at.day, m.note) for m in ms] == [(first.id, 9, "agenda")]


def test_recurring_instance_moved_keeps_its_identity(container: Container) -> None:
    c = container
    base = (
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\nBEGIN:VEVENT\nUID:wk@t\nSUMMARY:Weekly\n"
        "DTSTART:20261208T100000Z\nDTEND:20261208T103000Z\nRRULE:FREQ=WEEKLY;COUNT=3\nEND:VEVENT\n"
    )
    moved = (
        "BEGIN:VEVENT\nUID:wk@t\nRECURRENCE-ID:20261215T100000Z\nSUMMARY:Weekly\n"
        "DTSTART:20261216T150000Z\nDTEND:20261216T153000Z\nEND:VEVENT\n"
    )
    c.meetings.import_ics("w.ics", base + "END:VCALENDAR\n")
    r = c.meetings.import_ics("w.ics", base + moved + "END:VCALENDAR\n")
    ms = c.meetings.between(datetime(2026, 12, 7).date(), datetime(2026, 12, 30).date())[0]
    assert sorted(m.start_at.strftime("%d %H") for m in ms) == ["08 10", "16 15", "22 10"]
    assert r.created == 0  # the moved instance is the same meeting as before


def test_cancelled_event_is_marked_cancelled_and_keeps_notes(container: Container) -> None:
    c = container
    day = (datetime(2026, 12, 10).date(), datetime(2026, 12, 11).date())
    c.meetings.import_ics("cal.ics", _ics(("d", "Hiring debrief", "20261210", "100000", "103000")))
    m = c.meetings.between(*day)[0][0]
    c.meetings.update(m.id, {"note": "bring scorecards", "people": ["Aisha"]})
    cancelled = (
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\nBEGIN:VEVENT\nUID:d@t\nSTATUS:CANCELLED\n"
        "SUMMARY:Hiring debrief\nDTSTART:20261210T100000Z\nDTEND:20261210T103000Z\n"
        "END:VEVENT\nEND:VCALENDAR\n"
    )
    c.meetings.import_ics("cal.ics", cancelled)
    got, _ = c.meetings.between(*day)
    assert len(got) == 1 and got[0].source_cancelled and got[0].note == "bring scorecards"
    assert got[0].counted_minutes(None) == 0
    aisha = next(x for x in c.people.all() if x.person.name == "Aisha")
    assert aisha.next_meeting is None  # a cancelled meeting is not "Next"
    # a reinstated event comes back
    c.meetings.import_ics("cal.ics", _ics(("d", "Hiring debrief", "20261210", "100000", "103000")))
    assert not c.meetings.between(*day)[0][0].source_cancelled


def test_delete_and_undo_restores_the_same_record(client: TestClient) -> None:
    m = client.post(
        "/api/meetings",
        json={
            "title": "Chat",
            "people": ["Ana"],
            "start_at": "2026-11-20T10:00:00Z",
            "minutes": 45,
            "note": "n",
            "rating": 4,
        },
    ).json()
    assert client.delete(f"/api/meetings/{m['id']}").status_code == 204
    assert (
        client.get("/api/meetings", params={"start": "2026-11-20", "end": "2026-11-21"}).json()
        == []
    )
    back = client.post(f"/api/meetings/{m['id']}/restore").json()
    assert (
        back["id"] == m["id"]
        and back["note"] == "n"
        and back["rating"] == 4
        and back["people"] == ["Ana"]
    )
    assert back["duration_minutes"] == 45


def _weekly(hour: str, extra: str = "") -> str:
    return (
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\nBEGIN:VEVENT\nUID:one1@t\n"
        "SUMMARY:1:1 Priya\n"
        f"DTSTART:20261103T{hour}0000Z\nDTEND:20261103T{int(hour) + 1:02d}0000Z\n"
        f"RRULE:FREQ=WEEKLY;COUNT=10\nEND:VEVENT\n{extra}END:VCALENDAR\n"
    )


def _series(c: Container) -> list[tuple[str, str, str]]:
    ms = c.meetings.between(datetime(2026, 10, 25).date(), datetime(2027, 1, 30).date())[0]
    return [(m.id, m.start_at.strftime("%m-%d %H"), m.note) for m in ms if m.title == "1:1 Priya"]


def test_series_time_change_updates_every_occurrence_in_place(container: Container) -> None:
    """N-5: Outlook's "change all occurrences" must not duplicate past meetings or lose notes."""
    c = container
    c.meetings.import_ics("cal.ics", _weekly("12"))
    before = _series(c)
    assert len(before) == 10
    past, future = before[2], before[6]  # 17 Nov (past) and 15 Dec
    c.meetings.update(past[0], {"note": "past note", "rating": 4})
    c.meetings.update(future[0], {"note": "future note"})

    r = c.meetings.import_ics("cal.ics", _weekly("14"))  # the whole series moves to 14:00
    assert (r.created, r.updated) == (0, 10) and r.removable == []
    after = _series(c)
    assert [a[0] for a in after] == [b[0] for b in before]  # the same records, same ids
    assert {a[1][-2:] for a in after} == {"14"}
    notes = {a[0]: a[2] for a in after}
    assert notes[past[0]] == "past note" and notes[future[0]] == "future note"
    assert c.meetings.get(past[0])[0].rating == 4


def test_old_style_keys_are_adopted_on_the_next_import(container: Container) -> None:
    """Data imported before keys became UID + date is matched, not duplicated."""
    c = container
    c.meetings.import_ics("cal.ics", _weekly("12"))
    with c.uow() as uow:
        for m in uow.meetings.occurrences("one1@t"):
            old_key = f"one1@t|{m.start_at.isoformat()}"
            uow.meetings._c.execute(  # type: ignore[attr-defined]
                "UPDATE meetings SET external_key = ? WHERE id = ?", (old_key, m.id)
            )
        uow.commit()
    before = [m[0] for m in _series(c)]
    r = c.meetings.import_ics("cal.ics", _weekly("14"))
    assert r.created == 0 and [m[0] for m in _series(c)] == before
    again = c.meetings.import_ics("cal.ics", _weekly("14"))
    assert again.created == 0 and len(_series(c)) == 10


def test_a_multi_day_all_day_event_shows_on_every_day(container: Container) -> None:
    """B5-9: "Offsite" 14-16 Dec (DTEND is exclusive) is one band per day, and re-importing it
    updates those bands in place."""
    c = container
    ics = (
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\nBEGIN:VEVENT\nUID:off@t\n"
        "SUMMARY:Offsite\nDTSTART;VALUE=DATE:20261214\nDTEND;VALUE=DATE:20261217\n"
        "END:VEVENT\nEND:VCALENDAR\n"
    )
    c.meetings.import_ics("cal.ics", ics)
    c.meetings.import_ics("cal.ics", ics)
    days = {}
    for day in (14, 15, 16, 17):
        ms, _ = c.meetings.between(datetime(2026, 12, day).date(), datetime(2026, 12, day).date())
        days[day] = [m.title for m in ms if "Offsite" in m.title]
    assert days[14] == ["Offsite (day 1 of 3)"]
    assert days[15] == ["Offsite (day 2 of 3)"] and days[16] == ["Offsite (day 3 of 3)"]
    assert days[17] == []  # the end date is exclusive
