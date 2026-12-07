"""Planning round 8: no-op roll-overs, every write bumps updated_at, anchor on any first plan,
Today's roll-over Undo and deadline rule, Undo validation and audit, PATCH edges."""

from datetime import date

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.domain.capture import parse_capture
from ppos.domain.tasks import TaskStatus
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ValidationError

TODAY = date(2026, 11, 24)  # a Tuesday


def _audit_actions(c: Container) -> list[str]:
    with c.uow() as uow:
        return [r[0] for r in uow.conn.execute("SELECT action FROM audit_log").fetchall()]


# -- NEW8-1 ----------------------------------------------------------------------------------
def test_a_second_roll_over_touches_nothing_and_keeps_the_first_undo_exact(
    container: Container, clock: FixedClock
) -> None:
    c = container
    held = c.tasks.create("Held", scheduled_date=date(2026, 11, 25), due_date=date(2026, 11, 26))
    plain = c.tasks.create("Plain", scheduled_date=date(2026, 11, 27))
    clock.advance(minutes=1)
    first = c.weeks.roll_over_week(TODAY)
    assert first.held == 1 and first.moved == 1 and len(first.undo) == 2
    stamp = c.tasks.get(held.id).updated_at
    clock.advance(minutes=1)
    second = c.weeks.roll_over_week(TODAY)
    assert (second.moved, second.held, second.past_due, second.undo) == (0, 0, 0, [])
    assert c.tasks.get(held.id).updated_at == stamp
    assert c.weeks.undo_roll_over(first.undo) == (2, 0)
    assert c.tasks.get(held.id).scheduled_date == date(2026, 11, 25)
    assert c.tasks.get(plain.id).scheduled_date == date(2026, 11, 27)


def test_start_time_count_ignores_a_task_that_keeps_its_start(
    container: Container, clock: FixedClock
) -> None:
    c = container
    a = c.tasks.create("A", scheduled_date=date(2026, 11, 26), due_date=date(2026, 11, 26))
    c.tasks.timebox(a.id, date(2026, 11, 26), "15:00")
    b = c.tasks.create("B", scheduled_date=date(2026, 11, 27))
    c.tasks.timebox(b.id, date(2026, 11, 27), "10:00")
    clock.advance(minutes=1)
    out = c.weeks.roll_over_week(TODAY)
    assert out.cleared_times == 1  # only B lost its start
    assert c.tasks.get(a.id).timebox_start == "15:00"


# -- NEW8-2 ----------------------------------------------------------------------------------
def test_every_task_write_bumps_updated_at(container: Container, clock: FixedClock) -> None:
    c = container
    t = c.tasks.create("T", scheduled_date=date(2026, 11, 25))
    other = c.tasks.create("U", scheduled_date=date(2026, 11, 25))
    for write in (
        lambda: c.tasks.move(t.id, status=TaskStatus.PLANNED, position=9.5),  # same-column reorder
        lambda: c.tasks.move(t.id, position=3.0),  # position only
        lambda: c.tasks.move(t.id, timebox_start="09:00"),  # start time only
        lambda: c.tasks.timebox(t.id, date(2026, 11, 25), "10:00"),
    ):
        before = c.tasks.get(t.id).updated_at
        clock.advance(minutes=1)
        write()
        assert c.tasks.get(t.id).updated_at > before
    assert c.tasks.get(other.id).updated_at < c.tasks.get(t.id).updated_at


def test_a_late_undo_skips_a_start_time_set_after_the_roll_over(
    container: Container, clock: FixedClock
) -> None:
    c = container
    g = c.tasks.create("G", scheduled_date=date(2026, 11, 25))
    clock.advance(minutes=1)
    out = c.weeks.roll_over_week(TODAY)
    clock.advance(minutes=1)
    c.tasks.move(c.tasks.get(g.id).id, timebox_start="09:00")
    assert c.weeks.undo_roll_over(out.undo) == (0, 1)
    assert c.tasks.get(g.id).timebox_start == "09:00"


def test_a_late_undo_skips_a_board_reorder(container: Container, clock: FixedClock) -> None:
    c = container
    g = c.tasks.create("G", scheduled_date=date(2026, 11, 25))
    clock.advance(minutes=1)
    out = c.weeks.roll_over_week(TODAY)
    clock.advance(minutes=1)
    c.tasks.move(g.id, status=TaskStatus.PLANNED, position=42.0)
    assert c.weeks.undo_roll_over(out.undo) == (0, 1)
    assert c.tasks.get(g.id).position == 42.0


# -- NEW8-3 ----------------------------------------------------------------------------------
def test_a_routine_first_planned_by_a_timebox_gets_its_anchor(container: Container) -> None:
    c = container
    t = c.tasks.create("Sync", recurrence="FREQ=WEEKLY;INTERVAL=2")
    assert t.repeat_anchor is None
    c.tasks.timebox(t.id, date(2026, 12, 8), "10:00")
    assert c.tasks.get(t.id).repeat_anchor == date(2026, 12, 8)


def test_any_first_plan_of_a_routine_sets_the_anchor(container: Container) -> None:
    c = container
    ids = []
    for _ in range(3):
        ids.append(c.tasks.create("R", recurrence="FREQ=WEEKLY;INTERVAL=2").id)
    c.tasks.move(ids[0], scheduled_date=date(2026, 12, 9))
    c.tasks.timebox_many(date(2026, 12, 10), [(ids[1], "11:00")])
    c.tasks.move(ids[2], status=TaskStatus.IN_PROGRESS)  # "planned without a day" lands today
    assert c.tasks.get(ids[0]).repeat_anchor == date(2026, 12, 9)
    assert c.tasks.get(ids[1]).repeat_anchor == date(2026, 12, 10)
    assert c.tasks.get(ids[2]).repeat_anchor == c.tasks.get(ids[2]).scheduled_date
    # an anchor that is already there is never replaced
    c.tasks.move(ids[0], unschedule=True)
    c.tasks.timebox(ids[0], date(2026, 12, 20), "10:00")
    assert c.tasks.get(ids[0]).repeat_anchor == date(2026, 12, 9)


# -- NEW8-4 / NEW8-5 -------------------------------------------------------------------------
def test_day_roll_over_does_not_pass_a_deadline(container: Container, clock: FixedClock) -> None:
    c = container
    due_today = c.tasks.create("Due today", scheduled_date=TODAY, due_date=TODAY)
    due_sat = c.tasks.create("Due Sat", scheduled_date=TODAY, due_date=date(2026, 11, 28))
    free = c.tasks.create("Free", scheduled_date=TODAY)
    clock.advance(minutes=1)
    out = c.days.roll_over_day(TODAY, date(2026, 11, 30))
    assert (out.moved, out.held, out.past_due) == (1, 1, 2)
    assert c.tasks.get(due_today.id).scheduled_date == TODAY
    assert c.tasks.get(due_sat.id).scheduled_date == date(2026, 11, 28)
    assert c.tasks.get(free.id).scheduled_date == date(2026, 11, 30)
    assert {u["id"] for u in out.undo} == {due_sat.id, free.id}


def test_day_roll_over_undo_is_the_server_one(client: TestClient, clock: FixedClock) -> None:
    a = client.post("/api/tasks", json={"title": "A", "scheduled_date": "2026-11-24"}).json()
    b = client.post("/api/tasks", json={"title": "B", "scheduled_date": "2026-11-24"}).json()
    clock.advance(minutes=1)
    r = client.post("/api/days/2026-11-24/roll-over", json={}).json()
    clock.advance(minutes=1)
    assert r["moved"] == 2 and len(r["undo"]) == 2 and len(r["tasks"]) == 2
    client.post(f"/api/tasks/{b['id']}/move", json={"status": "done"})  # done since
    u = client.post("/api/weeks/roll-over/undo", json={"items": r["undo"]}).json()
    assert u == {"restored": 1, "skipped": 1}
    assert client.get(f"/api/tasks/{a['id']}").json()["scheduled_date"] == "2026-11-24"
    assert client.get(f"/api/tasks/{b['id']}").json()["status"] == "done"


# -- NEW8-9 ----------------------------------------------------------------------------------
def _item(task_id: str, **over: object) -> dict[str, object]:
    base: dict[str, object] = {
        "id": task_id,
        "status": "planned",
        "scheduled_date": "2026-11-24",
        "timebox_start": None,
        "repeat_anchor": None,
        "position": 1.0,
        "stamp": "2026-11-24T10:00:00+00:00",
    }
    return base | over


@pytest.mark.parametrize(
    "bad",
    [
        {"status": "done"},
        {"status": "planned", "scheduled_date": None},
        {"status": "backlog", "scheduled_date": "2026-11-24"},
        {"timebox_start": "25:00"},
        {"stamp": "2026-11-24T10:00:00"},  # no zone
        {"position": float("inf")},
    ],
)
def test_undo_refuses_states_a_roll_over_never_produces(
    container: Container, bad: dict[str, object]
) -> None:
    t = container.tasks.create("T", scheduled_date=TODAY)
    with pytest.raises(ValidationError):
        container.weeks.undo_roll_over([_item(t.id, **bad)])
    assert container.tasks.get(t.id).status == TaskStatus.PLANNED


def test_roll_over_and_its_undo_leave_audit_records(
    container: Container, clock: FixedClock
) -> None:
    c = container
    c.tasks.create("A", scheduled_date=date(2026, 11, 25))
    clock.advance(minutes=1)
    out = c.weeks.roll_over_week(TODAY)
    c.weeks.undo_roll_over(out.undo)
    actions = _audit_actions(c)
    assert "roll_over" in actions and "roll_over_undo" in actions


def test_patch_edges_do_not_silently_drop_a_start_or_a_place(client: TestClient) -> None:
    t = client.post("/api/tasks", json={"title": "T", "scheduled_date": "2026-11-24"}).json()
    other = client.post("/api/tasks", json={"title": "O", "scheduled_date": "2026-11-24"}).json()
    r = client.patch(f"/api/tasks/{t['id']}", json={"timebox_start": "09:00", "unschedule": True})
    assert r.status_code == 422
    r = client.patch(f"/api/tasks/{t['id']}", json={"timebox_start": "09:00", "status": "backlog"})
    assert r.status_code == 422
    r = client.patch(
        f"/api/tasks/{t['id']}", json={"unschedule": True, "scheduled_date": "2026-11-25"}
    )
    assert r.status_code == 422
    # a no-op PATCH keeps the place in the day
    before = client.get(f"/api/tasks/{t['id']}").json()["position"]
    assert client.patch(f"/api/tasks/{t['id']}", json={"unschedule": False}).status_code == 200
    assert client.patch(f"/api/tasks/{t['id']}", json={"timebox_start": None}).status_code == 200
    assert client.get(f"/api/tasks/{t['id']}").json()["position"] == before
    assert client.get(f"/api/tasks/{other['id']}").json()["position"] > before


# -- NEW8-10 ---------------------------------------------------------------------------------
def test_capture_flags_a_bare_hour_mid_line_but_not_a_count() -> None:
    assert parse_capture("Lunch at 12 with Sam", TODAY).unparsed == ["at 12"]
    assert parse_capture("Gate change at 12 Terminal 2", TODAY).unparsed == ["at 12"]
    assert parse_capture("Look at 3 options", TODAY).unparsed == []
    assert parse_capture("Buy 12 eggs", TODAY).unparsed == []
