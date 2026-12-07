"""Planning round 6: routine anchor survives moves; one-request deadline and plan change."""

from datetime import date
from pathlib import Path

from fastapi.testclient import TestClient

from ppos.application.ports import TaskQuery
from ppos.bootstrap import Container
from ppos.domain.capture import parse_capture
from ppos.domain.tasks import TaskStatus
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR
from ppos.infrastructure.db import connect

TODAY = date(2026, 11, 24)  # the test clock's "today" (a Tuesday)


def _routine(c: Container, rule: str, own_day: date) -> str:
    t = c.tasks.create("Routine", scheduled_date=own_day)
    c.tasks.update(t.id, {"recurrence": rule})
    return t.id


def _complete_after_move(c: Container, rule: str, own_day: date) -> date:
    """A routine planned for its own day, moved to today (overdue), then completed."""
    tid = _routine(c, rule, own_day)
    c.tasks.move(tid, scheduled_date=TODAY)
    c.tasks.move(tid, status=TaskStatus.DONE)
    follow = c.tasks.find(TaskQuery(statuses=[TaskStatus.PLANNED]))[0]
    assert follow.scheduled_date is not None
    assert follow.repeat_anchor == follow.scheduled_date
    return follow.scheduled_date


def test_monthly_routine_moved_keeps_its_day_of_month(container: Container) -> None:
    assert _complete_after_move(container, "FREQ=MONTHLY", date(2026, 11, 10)) == date(2026, 12, 10)


def test_bymonthday_routine_moved_keeps_its_day(container: Container) -> None:
    got = _complete_after_move(container, "FREQ=MONTHLY;BYMONTHDAY=10", date(2026, 11, 10))
    assert got == date(2026, 12, 10)


def test_biweekly_routine_moved_keeps_its_phase(container: Container) -> None:
    # Thursday every 2 weeks, planned Thu 12 Nov, moved to Tue 24 Nov: next is Thu 26 Nov
    got = _complete_after_move(container, "FREQ=WEEKLY;INTERVAL=2;BYDAY=TH", date(2026, 11, 12))
    assert got == date(2026, 11, 26)


def test_every_two_weeks_keeps_its_weekday_and_phase(container: Container) -> None:
    # every 2 weeks from Tue 10 Nov, moved to today (Tue 24 Nov): next is Tue 8 Dec, never Mon
    got = _complete_after_move(container, "FREQ=WEEKLY;INTERVAL=2", date(2026, 11, 10))
    assert got == date(2026, 12, 8)


def test_the_anchor_follows_the_rule_not_the_plan(container: Container) -> None:
    c = container
    tid = _routine(c, "FREQ=MONTHLY", date(2026, 11, 10))
    assert c.tasks.get(tid).repeat_anchor == date(2026, 11, 10)
    c.tasks.move(tid, scheduled_date=date(2026, 11, 20))
    assert c.tasks.get(tid).repeat_anchor == date(2026, 11, 10)
    c.tasks.update(tid, {"recurrence": "FREQ=MONTHLY;BYMONTHDAY=20"})  # a new rule restarts it
    assert c.tasks.get(tid).repeat_anchor == date(2026, 11, 20)
    c.tasks.update(tid, {"recurrence": None})
    assert c.tasks.get(tid).repeat_anchor is None


def test_undoing_a_completion_keeps_the_anchor(container: Container) -> None:
    c = container
    tid = _routine(c, "FREQ=WEEKLY;INTERVAL=2", date(2026, 11, 10))
    c.tasks.move(tid, scheduled_date=TODAY)
    c.tasks.move(tid, status=TaskStatus.DONE)
    c.tasks.move(tid, status=TaskStatus.PLANNED)
    back = c.tasks.get(tid)
    assert back.recurrence and back.repeat_anchor == date(2026, 11, 10)


def test_roll_over_moves_a_short_routine_from_its_anchor(container: Container) -> None:
    c = container
    tid = _routine(c, "FREQ=WEEKLY", date(2026, 11, 25))  # Wednesday
    c.tasks.move(tid, scheduled_date=date(2026, 11, 27))  # dragged to Friday
    c.weeks.roll_over_week(TODAY)
    got = c.tasks.get(tid)
    assert got.scheduled_date == date(2026, 12, 2)  # back on its own Wednesday
    assert got.repeat_anchor == date(2026, 12, 2)


def test_migration_0035_backfills_and_reverses(tmp_path: Path) -> None:
    conn = connect(tmp_path / "m.db")
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    mig.upgrade(conn, migrations, target=34)
    now = "2026-11-01T00:00:00+00:00"
    for i, (rule, day, status) in enumerate(
        [("FREQ=MONTHLY", "2026-11-10", "planned"), (None, "2026-11-10", "planned"),
         ("FREQ=DAILY", None, "backlog"), ("FREQ=DAILY", "2026-11-03", "done")]
    ):  # fmt: skip
        conn.execute(
            "INSERT INTO tasks (id, title, status, priority, recurrence, scheduled_date, tags,"
            " position, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (f"t{i}", "x", status, 4, rule, day, "[]", 1.0, now, now),
        )
    conn.commit()
    mig.upgrade(conn, migrations)
    got = dict(conn.execute("SELECT id, repeat_anchor FROM tasks").fetchall())
    assert got == {"t0": "2026-11-10", "t1": None, "t2": None, "t3": None}
    mig.downgrade(conn, migrations, steps=mig.current_version(conn) - 34)  # later migrations too
    cols = [r[1] for r in conn.execute("PRAGMA table_info(tasks)")]
    assert "repeat_anchor" not in cols


def test_patch_changes_the_deadline_and_the_plan_in_one_request(client: TestClient) -> None:
    t = client.post(
        "/api/tasks",
        json={"title": "Eod", "scheduled_date": "2026-11-26", "due_date": "2026-11-30"},
    ).json()
    client.put(f"/api/tasks/{t['id']}/timebox", json={"day": "2026-11-26", "start": "10:00"})
    r = client.patch(
        f"/api/tasks/{t['id']}", json={"due_date": "2026-11-24", "scheduled_date": "2026-11-24"}
    )
    assert r.status_code == 200
    assert (r.json()["due_date"], r.json()["scheduled_date"]) == ("2026-11-24", "2026-11-24")
    assert r.json()["timebox_start"] is None  # the day changed, so the start time went
    # the Undo is one request too: deadline, state, day and start time together
    r = client.patch(
        f"/api/tasks/{t['id']}",
        json={
            "due_date": "2026-11-30",
            "status": "planned",
            "scheduled_date": "2026-11-26",
            "timebox_start": "10:00",
        },
    )
    got = r.json()
    assert (got["due_date"], got["scheduled_date"], got["timebox_start"]) == (
        "2026-11-30",
        "2026-11-26",
        "10:00",
    )
    # clearing the deadline while un-planning
    r = client.patch(
        f"/api/tasks/{t['id']}", json={"due_date": None, "status": "backlog", "unschedule": True}
    )
    assert (r.json()["due_date"], r.json()["scheduled_date"]) == (None, None)
    # plan fields do not mix with other edits
    assert (
        client.patch(f"/api/tasks/{t['id']}", json={"title": "x", "unschedule": True}).status_code
        == 422
    )


def test_rolling_an_old_week_lands_in_the_current_week_not_another_past_one(
    container: Container,
) -> None:
    c = container
    old = c.tasks.create("Left over", scheduled_date=date(2026, 11, 3))  # a Tuesday, 3 weeks ago
    out = c.weeks.roll_over_week(date(2026, 11, 3))
    got = c.tasks.get(old.id).scheduled_date
    assert got is not None and got >= TODAY
    assert out.moved == 1
    # the week just before this one still goes to "next week" (this one)
    last = c.tasks.create("Last week", scheduled_date=date(2026, 11, 17))
    c.weeks.roll_over_week(date(2026, 11, 17))
    assert c.tasks.get(last.id).scheduled_date == date(2026, 11, 24)


def test_capture_eod_is_a_deadline_like_the_command_menu() -> None:
    p = parse_capture("Ship it @eod", TODAY)
    assert (p.due_date, p.scheduled_date, p.start_time) == (TODAY, TODAY, None)
    w = parse_capture("Ship it @eow", TODAY)  # a deadline on Friday, not planned for Friday
    assert (w.due_date, w.scheduled_date) == (date(2026, 11, 27), None)
    t = parse_capture("Ship @eod 5pm", TODAY)  # a deadline, never a time block
    assert t.start_time is None and t.due_date == TODAY and "5pm" in t.unparsed
    assert t.title == "Ship 5pm"


def test_capture_flags_leftover_by_eod_and_at_time() -> None:
    assert "by eod" in parse_capture("Send the report by eod", TODAY).unparsed
    f = parse_capture("Feed cat every day at 8am", TODAY)
    assert "at 8am" in f.unparsed and f.start_time is None
    assert parse_capture("Meet at the office", TODAY).unparsed == []
    assert parse_capture("Call @fri at 3pm", TODAY).unparsed == []
