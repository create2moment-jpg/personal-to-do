from datetime import date

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import NoteQuery, TaskQuery
from ppos.bootstrap import Container
from ppos.domain.tasks import TaskStatus
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ValidationError

MON, TUE, THU = date(2026, 11, 23), date(2026, 11, 24), date(2026, 11, 26)


def test_plan_week_proposes_then_applies_only_what_you_keep(container: Container) -> None:
    c = container
    overdue = c.tasks.create("Finish ADR", scheduled_date=MON, estimate_minutes=60)
    due = c.tasks.create("Prepare demo", estimate_minutes=120, due_date=THU)
    c.tasks.create("Someday idea", due_date=date(2026, 12, 20))
    huge = c.tasks.create("Rewrite everything", estimate_minutes=3000, due_date=THU)
    c.goals.create("Ship hybrid retrieval", "month", "2026-11")

    run = c.workflows.run("plan_week")
    assert run.status == "proposed" and run.workflow == "plan_week"
    kinds = {a.params.get("task_id"): a for a in run.actions if a.kind == "schedule_task"}
    assert set(kinds) == {overdue.id, due.id}  # the far-off backlog item is left alone
    assert kinds[overdue.id].params["day"] == TUE.isoformat()
    assert date.fromisoformat(kinds[due.id].params["day"]) <= THU
    assert "overdue" in kinds[overdue.id].detail
    assert any("Rewrite everything" in n for n in run.notes)
    [obj] = [a for a in run.actions if a.kind == "set_objectives"]
    assert obj.params["objectives"] == ["Ship hybrid retrieval"]
    assert c.tasks.get(due.id).scheduled_date is None  # proposing changes nothing
    assert c.tasks.get(huge.id).scheduled_date is None

    applied = c.workflows.apply(run.id, [kinds[due.id].id, obj.id])
    assert c.tasks.get(due.id).scheduled_date is not None
    assert c.tasks.get(overdue.id).scheduled_date == MON  # not kept → untouched
    assert [o.text for o in c.weeks.view(TUE).plan.objectives] == ["Ship hybrid retrieval"]
    outcomes = {a.id: a.outcome for a in applied.actions}
    assert outcomes[obj.id] == "applied" and outcomes[kinds[overdue.id].id] == "skipped"
    assert c.workflows.get(run.id).status == "applied"
    with pytest.raises(ValidationError):
        c.workflows.apply(run.id, [])  # a run is applied once
    again = c.workflows.run("plan_week")
    with pytest.raises(ValidationError):
        c.workflows.apply(again.id, ["nope"])  # only actions of this run


def test_week_review_moves_unfinished_and_fills_wins_without_ai(
    container: Container, clock: FixedClock
) -> None:
    c = container
    done = c.tasks.create("Ship eval harness", scheduled_date=TUE)
    c.tasks.move(done.id, status=TaskStatus.DONE)
    left = c.tasks.create("Write docs", scheduled_date=THU)
    clock.advance(days=3)  # Friday 27 Nov: Thursday has passed
    run = c.workflows.run("week_review")
    [move] = [a for a in run.actions if a.kind == "schedule_task"]
    assert move.params == {"task_id": left.id, "day": "2026-11-30"}
    [fill] = [a for a in run.actions if a.kind == "set_week_review"]
    assert fill.params["fields"] == {"review_wins": "- Ship eval harness"}
    assert any("No AI draft" in n for n in run.notes)
    c.weeks.update_plan(MON, {"review_wins": "My own words"})
    c.workflows.apply(run.id, [move.id, fill.id])
    assert c.tasks.get(left.id).scheduled_date == date(2026, 11, 30)
    assert c.weeks.view(TUE).plan.review_wins == "My own words\n- Ship eval harness"


def test_evidence_pack_links_suggests_gaps_and_writes_a_grounded_note(
    container: Container,
) -> None:
    c = container
    mentor = c.career.add_expectation("L5", "Mentors engineers on code review")
    oncall = c.career.add_expectation("L5", "Owns incident response for the platform")
    fact = c.facts.add_own(
        c.documents, "achievement", "Mentored two engineers through code review", "Weekly."
    )
    run = c.workflows.run("evidence_pack")
    assert run.title.endswith("L5") and "0 of 2" in run.summary
    by_kind = {a.kind: a for a in run.actions}
    assert by_kind["link_evidence"].params == {"expectation_id": mentor.id, "fact_id": fact.id}
    assert by_kind["gap_task"].params == {"expectation_id": oncall.id}
    assert run.actions[-1].kind == "evidence_note"
    assert any("not an assessment" in n for n in run.notes)

    c.workflows.apply(run.id, [a.id for a in run.actions])
    assert c.career.matrix().levels[0].covered == 1
    assert any("Build evidence" in t.title for t in c.tasks.find(TaskQuery(limit=500)))
    [note] = [n for n in c.notes.find(NoteQuery()) if n.title.startswith("Evidence pack — L5")]
    body = c.notes.get(note.id).body
    assert "Mentored two engineers through code review" in body and "No evidence yet" in body


def test_workflows_api(client: TestClient) -> None:
    assert "plan_week" in client.get("/api/workflows").json()
    r = client.post("/api/workflows/plan_week/run", json={})
    assert r.status_code == 200
    run = r.json()
    assert client.post("/api/workflows/nope/run", json={}).status_code == 422
    d = client.post(f"/api/workflows/runs/{run['id']}/dismiss").json()
    assert d["status"] == "dismissed"
    assert (
        client.post(f"/api/workflows/runs/{run['id']}/apply", json={"action_ids": []}).status_code
        == 422
    )
    assert client.get("/api/workflows/runs").json()[0]["id"] == run["id"]
    assert (
        client.post("/api/workflows/evidence_pack/run", json={}).status_code == 422
    )  # no framework


def test_scheduled_proposals_run_once_when_due_and_apply_nothing(container: Container) -> None:
    from datetime import datetime as dt

    w = container.workflows
    t = container.tasks.create("Scheduled item", estimate_minutes=30, due_date=date(2026, 11, 27))
    assert w.schedules()["plan_week"]["enabled"] is False
    tue_9 = dt(2026, 11, 24, 9, 0)  # Tuesday 09:00 local
    assert w.run_due(tue_9) == []  # off by default
    w.set_schedule("plan_week", True, 1, "08:30")  # Tuesdays 08:30
    assert w.run_due(dt(2026, 11, 24, 8, 0)) == []  # not yet
    [run] = w.run_due(tue_9)
    assert run.status == "proposed" and run.notes[0].startswith("Prepared on schedule")
    assert container.tasks.get(t.id).scheduled_date is None  # proposing changes nothing
    assert w.run_due(dt(2026, 11, 24, 17, 0)) == []  # once a day
    assert w.schedules()["plan_week"]["last_run_on"] == "2026-11-24"
    with pytest.raises(ValidationError):
        w.set_schedule("evidence_pack", True, 0, "08:00")
    with pytest.raises(ValidationError):
        w.set_schedule("plan_week", True, 0, "8am")


def test_schedule_api(client: TestClient) -> None:
    assert client.get("/api/workflows/schedules").json()["week_review"]["weekday"] == 4
    r = client.put(
        "/api/workflows/schedules/week_review",
        json={"enabled": True, "weekday": 4, "at_time": "16:00"},
    )
    assert r.status_code == 204
    assert client.post("/api/workflows/schedules/run-due").status_code == 200


def test_plan_week_on_the_weekend_plans_next_week(container: Container, clock) -> None:  # type: ignore[no-untyped-def]
    from datetime import datetime as dt

    c = container
    clock.advance(days=4, hours=3)  # Sat 28 Nov 12:00
    assert clock.today() == date(2026, 11, 28)
    t = c.tasks.create("Weekend thought", estimate_minutes=30, due_date=date(2026, 12, 2))
    run = c.workflows.run("plan_week")
    assert run.title == "Plan for the week of Mon 30 Nov"
    assert any("plans next week" in n for n in run.notes)
    placed = [a for a in run.actions if a.kind == "schedule_task"]
    assert placed and placed[0].params["task_id"] == t.id
    assert date.fromisoformat(placed[0].params["day"]) >= date(2026, 11, 30)
    # an explicit day is respected
    assert c.workflows.run("plan_week", {"day": "2026-11-24"}).title.endswith("Mon 23 Nov")
    _ = dt


def test_schedule_catches_up_and_stays_quiet_when_nothing_to_propose(container: Container) -> None:
    from datetime import datetime as dt

    w = container.workflows
    w.set_schedule("plan_week", True, 0, "08:30")  # Mondays; today is Tue → not run retroactively
    assert w.run_due(dt(2026, 11, 24, 9, 0)) == []
    container.tasks.create("Unfinished", estimate_minutes=30, scheduled_date=THU)
    w.set_schedule("week_review", True, 4, "16:00")  # Fridays 16:00
    assert w.run_due(dt(2026, 11, 27, 15, 0)) == []
    [late] = w.run_due(dt(2026, 11, 28, 10, 0))  # app opened on Saturday: caught up
    assert "late" in late.notes[0]
    assert w.run_due(dt(2026, 11, 28, 11, 0)) == []


def test_moving_a_schedule_to_a_slot_still_ahead_runs_it(container: Container) -> None:
    from datetime import datetime as dt

    w = container.workflows
    container.tasks.create("Due soon", estimate_minutes=30, due_date=date(2026, 11, 27))
    w.set_schedule(
        "plan_week", True, 0, "08:30"
    )  # Mondays: this week's slot has passed (today is Tue)
    assert w.run_due(dt(2026, 11, 24, 9, 0)) == []
    w.set_schedule("plan_week", True, 1, "10:00")  # moved to today, later: it is still due
    assert w.run_due(dt(2026, 11, 24, 9, 0)) == []
    [run] = w.run_due(dt(2026, 11, 24, 10, 30))
    assert run.status == "proposed"


def test_empty_scheduled_plan_is_not_announced(container: Container) -> None:
    from datetime import datetime as dt

    w = container.workflows
    w.set_schedule("plan_week", True, 1, "08:30")
    assert w.run_due(dt(2026, 11, 24, 9, 0)) == []  # nothing to plan
    [run] = w.recent(1)
    assert run.status == "dismissed" and w.schedules()["plan_week"]["last_run_on"] == "2026-11-24"


def test_gap_task_and_evidence_note_are_not_duplicated(container: Container) -> None:
    c = container
    e = c.career.add_expectation("L5", "Owns incident response for the platform")
    a, b = c.career.gap_task(e.id), c.career.gap_task(e.id)
    assert a.id == b.id
    for _ in range(2):
        run = c.workflows.run("evidence_pack")
        c.workflows.apply(run.id, [x.id for x in run.actions])
    titles = [n.title for n in c.notes.find(NoteQuery()) if n.title.startswith("Evidence pack")]
    assert len(titles) == 1
    built = [t for t in c.tasks.find(TaskQuery(limit=500)) if t.title.startswith("Build evidence")]
    assert len(built) == 1


def test_a_missed_sunday_slot_is_caught_up_the_next_week(container: Container) -> None:
    from datetime import datetime as dt

    w = container.workflows
    container.tasks.create("Plan me", estimate_minutes=30, due_date=date(2026, 11, 27))
    w.set_schedule("plan_week", True, 6, "18:00")  # Sundays 18:00; today is Tue 24 Nov
    assert w.schedules()["plan_week"]["last_run_on"] == "2026-11-22"  # last Sunday: not owed
    assert w.run_due(dt(2026, 11, 29, 17, 0)) == []  # Sunday before 18:00
    # the app was closed on Sunday evening; Monday 30 Nov it is opened
    [late] = w.run_due(dt(2026, 11, 30, 9, 0))
    assert "late" in late.notes[0] and "Sun 29 Nov" in late.notes[0]
    assert w.run_due(dt(2026, 11, 30, 10, 0)) == []  # once per missed slot
    # two weeks closed: still only one catch-up, then back to normal
    assert w.run_due(dt(2026, 12, 14, 9, 0))[0].notes[0].count("late") >= 1
    assert w.run_due(dt(2026, 12, 14, 9, 30)) == []


def test_enabling_a_schedule_does_not_run_a_slot_from_before(container: Container) -> None:
    from datetime import datetime as dt

    w = container.workflows
    container.tasks.create("Plan me", estimate_minutes=30, due_date=date(2026, 11, 27))
    w.set_schedule("plan_week", True, 6, "18:00")
    assert w.run_due(dt(2026, 11, 25, 9, 0)) == []  # Wed after enabling: last Sunday was before


def test_a_missed_weekly_review_covers_the_week_it_was_due(container: Container) -> None:
    from datetime import datetime as dt

    w = container.workflows
    left = container.tasks.create("Unfinished", scheduled_date=date(2026, 11, 25))
    w.set_schedule("week_review", True, 4, "16:00")  # Fridays 16:00; today is Tue 24 Nov
    assert w.run_due(dt(2026, 11, 27, 15, 0)) == []  # not yet
    # the app stayed closed on Friday 27 Nov and opens Monday 30 Nov
    [late] = w.run_due(dt(2026, 11, 30, 9, 0))
    assert "Mon 23 Nov" in late.title and "late" in late.notes[0]
    [move] = [a for a in late.actions if a.kind == "schedule_task"]
    assert move.params == {"task_id": left.id, "day": "2026-11-30"}  # last week's open task
    assert late.status == "proposed"
    assert w.run_due(dt(2026, 11, 30, 10, 0)) == []


def test_a_review_run_at_the_start_of_the_week_covers_the_week_that_just_ended(
    container: Container, clock: FixedClock
) -> None:
    """B4-7: the start of a week reviews the last one; later days are never "unfinished"."""
    c = container
    c.tasks.create("Last week, not finished", scheduled_date=date(2026, 11, 20))
    later = c.tasks.create("Planned for Wednesday", scheduled_date=date(2026, 11, 25))
    # today is Tuesday 24 Nov and the review day is Friday: the week of 16 Nov is reviewed
    run = c.workflows.run("week_review")
    assert "16 Nov" in run.title and any("reviews last week" in n for n in run.notes)
    moved = [a.params["task_id"] for a in run.actions if a.kind == "schedule_task"]
    assert later.id not in moved and len(moved) == 1
    # on Friday the current week is reviewed, but still only days that have passed
    clock.advance(days=3)
    run = c.workflows.run("week_review")
    assert "23 Nov" in run.title and not any("reviews last week" in n for n in run.notes)
    clock.advance(days=-2)  # Wednesday morning: Tuesday's leftovers yes, Wednesday's own task no
    c.tasks.create("Tuesday leftover", scheduled_date=date(2026, 11, 24))
    run = c.workflows.run("week_review", {"day": "2026-11-25"})
    ids = {a.params["task_id"] for a in run.actions if a.kind == "schedule_task"}
    assert later.id not in ids and len(ids) == 1


def test_plan_week_on_friday_evening_plans_next_week(
    container: Container, clock: FixedClock
) -> None:
    c = container
    clock.advance(days=3, hours=9)  # Fri 27 Nov 18:00 UTC = 19:00 Berlin: the last workday is over
    assert clock.today() == date(2026, 11, 27)
    t = c.tasks.create("Friday evening thought", estimate_minutes=30, due_date=date(2026, 12, 2))
    run = c.workflows.run("plan_week")
    assert run.title == "Plan for the week of Mon 30 Nov"
    assert any("plans next week" in n for n in run.notes)
    placed = [a for a in run.actions if a.kind == "schedule_task"]
    assert placed and placed[0].params["task_id"] == t.id
    assert date.fromisoformat(placed[0].params["day"]) >= date(2026, 11, 30)


def test_plan_week_on_friday_afternoon_still_plans_this_week(
    container: Container, clock: FixedClock
) -> None:
    c = container
    clock.advance(days=3)  # Fri 27 Nov 09:00 UTC = 10:00 Berlin: Friday still has working hours
    c.tasks.create("Friday job", estimate_minutes=30, due_date=date(2026, 11, 27))
    run = c.workflows.run("plan_week")
    assert run.title == "Plan for the week of Mon 23 Nov"
    assert not any("plans next week" in n for n in run.notes)


def test_plan_week_does_not_fill_the_hours_that_are_already_gone_today(
    container: Container, clock: FixedClock
) -> None:
    c = container
    clock.advance(hours=6, minutes=10)  # Tue 24 Nov 15:10 UTC = 16:10 Berlin, the day ends at 17:00
    for i in range(4):
        c.tasks.create(f"Afternoon job {i}", estimate_minutes=60, due_date=date(2026, 11, 27))
    run = c.workflows.run("plan_week")
    today = [
        a
        for a in run.actions
        if a.kind == "schedule_task" and a.params["day"] == clock.today().isoformat()
    ]
    assert sum(60 for _ in today) <= 50  # at most the 50 minutes that are left (less the buffer)
    assert len(today) == 0
    assert any(
        a.params["day"] > clock.today().isoformat()
        for a in run.actions
        if a.kind == "schedule_task"
    )


def test_plan_week_in_the_morning_still_uses_the_whole_day(
    container: Container, clock: FixedClock
) -> None:
    c = container
    clock.advance(minutes=-60)  # Tue 24 Nov 08:00 UTC = 09:00 Berlin
    c.tasks.create("Morning job", estimate_minutes=120, due_date=date(2026, 11, 24))
    run = c.workflows.run("plan_week")
    [a] = [x for x in run.actions if x.kind == "schedule_task"]
    assert a.params["day"] == clock.today().isoformat()
