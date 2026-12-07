"""Planning round 7: roll-over Undo is a server action; PATCH edges; anchor on first plan."""

from datetime import date

from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.domain.tasks import TaskStatus
from ppos.shared.clock import FixedClock

TODAY = date(2026, 11, 24)  # a Tuesday


def _routine(c: Container, rule: str, day: date) -> str:
    t = c.tasks.create("Routine", scheduled_date=day)
    c.tasks.update(t.id, {"recurrence": rule})
    return t.id


def test_week_undo_restores_the_routine_anchor_and_position(
    container: Container, clock: FixedClock
) -> None:
    c = container
    weekly = _routine(c, "FREQ=WEEKLY", date(2026, 11, 25))
    plain = c.tasks.create("Plain", scheduled_date=date(2026, 11, 26))
    clock.advance(minutes=1)
    before = {t: c.tasks.get(t) for t in (weekly, plain.id)}
    out = c.weeks.roll_over_week(TODAY)
    assert out.moved == 2
    assert c.tasks.get(weekly).repeat_anchor == date(2026, 12, 2)
    restored, skipped = c.weeks.undo_roll_over(out.undo)
    assert (restored, skipped) == (2, 0)
    for tid, was in before.items():
        now = c.tasks.get(tid)
        assert now.scheduled_date == was.scheduled_date
        assert now.repeat_anchor == was.repeat_anchor
        assert now.position == was.position


def test_late_undo_skips_tasks_changed_since(container: Container, clock: FixedClock) -> None:
    c = container
    a = c.tasks.create("A", scheduled_date=date(2026, 11, 25))
    b = c.tasks.create("B", scheduled_date=date(2026, 11, 26))
    k = c.tasks.create("Kept", scheduled_date=date(2026, 11, 27))
    clock.advance(minutes=1)
    out = c.weeks.roll_over_week(TODAY)
    clock.advance(minutes=5)
    c.tasks.move(a.id, status=TaskStatus.DONE)  # completed since
    c.tasks.move(b.id, scheduled_date=date(2026, 12, 3))  # re-planned since
    restored, skipped = c.weeks.undo_roll_over(out.undo)
    assert (restored, skipped) == (1, 2)
    assert c.tasks.get(a.id).status == TaskStatus.DONE
    assert c.tasks.get(b.id).scheduled_date == date(2026, 12, 3)
    assert c.tasks.get(k.id).scheduled_date == date(2026, 11, 27)


def test_week_undo_endpoint(client: TestClient) -> None:
    t = client.post("/api/tasks", json={"title": "X", "scheduled_date": "2026-11-25"}).json()
    r = client.post("/api/weeks/2026-11-24/roll-over").json()
    assert r["moved"] == 1 and r["target"] == "next_week" and len(r["undo"]) == 1
    u = client.post("/api/weeks/roll-over/undo", json={"items": r["undo"]}).json()
    assert u == {"restored": 1, "skipped": 0}
    assert client.get(f"/api/tasks/{t['id']}").json()["scheduled_date"] == "2026-11-25"


def test_task_out_exposes_repeat_anchor(client: TestClient) -> None:
    t = client.post(
        "/api/tasks",
        json={"title": "R", "scheduled_date": "2026-11-25", "recurrence": "FREQ=WEEKLY"},
    ).json()
    assert t["repeat_anchor"] == "2026-11-25"


def test_planning_a_backlog_routine_sets_its_anchor(container: Container) -> None:
    c = container
    t = c.tasks.create("Report")
    c.tasks.update(t.id, {"recurrence": "FREQ=WEEKLY;INTERVAL=2"})
    assert c.tasks.get(t.id).repeat_anchor is None
    c.tasks.move(t.id, scheduled_date=date(2026, 11, 26))
    assert c.tasks.get(t.id).repeat_anchor == date(2026, 11, 26)
    c.tasks.move(t.id, scheduled_date=date(2026, 11, 30))  # a later drag keeps the phase
    assert c.tasks.get(t.id).repeat_anchor == date(2026, 11, 26)


def test_roll_over_on_a_weekend_goes_to_next_week_and_says_so(
    clock: FixedClock, container: Container
) -> None:
    c = container
    clock.advance(days=4)  # Saturday 28 Nov
    t = c.tasks.create("Old", scheduled_date=date(2026, 11, 18))
    out = c.weeks.roll_over_week(date(2026, 11, 18))  # the week before: would be this (gone) week
    got = c.tasks.get(t.id).scheduled_date
    assert got is not None and got >= date(2026, 11, 30)
    assert out.target == "next_week"


def test_roll_over_of_an_old_week_into_this_one_says_this_week(container: Container) -> None:
    c = container
    c.tasks.create("Old", scheduled_date=date(2026, 11, 18))
    assert c.weeks.roll_over_week(date(2026, 11, 18)).target == "this_week"


def test_old_routine_occurrence_is_not_in_the_past(container: Container, clock: FixedClock) -> None:
    c = container
    clock.advance(days=2)  # Thursday 26 Nov
    tid = _routine(c, "FREQ=WEEKLY;BYDAY=TU", date(2026, 11, 17))
    c.weeks.roll_over_week(date(2026, 11, 17))
    got = c.tasks.get(tid).scheduled_date
    assert got is not None and got >= date(2026, 11, 26)


def test_today_roll_over_of_a_past_day_never_lands_in_the_past(container: Container) -> None:
    c = container
    t = c.tasks.create("Old", scheduled_date=date(2026, 11, 18))
    moved = c.days.roll_over(date(2026, 11, 18))
    assert moved[0].id == t.id and moved[0].scheduled_date == TODAY


def test_patch_edges(client: TestClient) -> None:
    back = client.post("/api/tasks", json={"title": "B"}).json()
    r = client.patch(f"/api/tasks/{back['id']}", json={"scheduled_date": None})
    assert r.status_code == 422
    r = client.patch(f"/api/tasks/{back['id']}", json={"timebox_start": "09:00"})
    assert r.status_code == 422
    r = client.patch(
        f"/api/tasks/{back['id']}", json={"title": "x", "scheduled_date": "2026-11-26"}
    )
    assert r.status_code == 422 and "/move" in r.text
    ok = client.patch(
        f"/api/tasks/{back['id']}", json={"scheduled_date": "2026-11-26", "timebox_start": "09:00"}
    )
    assert ok.status_code == 200 and ok.json()["timebox_start"] == "09:00"


def test_patch_undo_keeps_the_position(client: TestClient) -> None:
    first = client.post("/api/tasks", json={"title": "1", "scheduled_date": "2026-11-26"}).json()
    client.post("/api/tasks", json={"title": "2", "scheduled_date": "2026-11-26"})
    r = client.patch(
        f"/api/tasks/{first['id']}",
        json={"scheduled_date": "2026-11-26", "position": first["position"]},
    )
    assert r.json()["position"] == first["position"]


def test_capture_warns_when_planned_after_the_deadline(client: TestClient) -> None:
    p = client.post("/api/capture/preview", json={"text": "Ship @fri due:wed"}).json()
    assert p["scheduled_date"] == "2026-11-27" and p["due_date"] == "2026-11-25"
    assert p["warnings"] and "after its deadline" in p["warnings"][0]
    ok = client.post("/api/capture/preview", json={"text": "Ship @today due:wed"}).json()
    assert ok["warnings"] == []
    saved = client.post("/api/capture", json={"text": "Ship @fri due:wed"}).json()
    assert any("after its deadline" in w for w in saved["warnings"])


def test_capture_due_eod_means_the_same_as_at_eod(client: TestClient) -> None:
    a = client.post("/api/capture/preview", json={"text": "Ship @eod"}).json()
    b = client.post("/api/capture/preview", json={"text": "Ship due:eod"}).json()
    assert (a["scheduled_date"], a["due_date"]) == (b["scheduled_date"], b["due_date"])
    assert b["scheduled_date"] == "2026-11-24"


def test_capture_flags_a_bare_hour_after_at() -> None:
    from ppos.domain.capture import parse_capture

    assert parse_capture("Lunch at 12", TODAY).unparsed == ["at 12"]
    assert parse_capture("Look at 3 options", TODAY).unparsed == []
