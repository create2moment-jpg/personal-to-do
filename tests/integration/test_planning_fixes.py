"""QA fixes for planning and tasks: paging and counts, roll-over, checklists, repeats, projects."""

from datetime import date

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import TaskQuery
from ppos.bootstrap import Container
from ppos.domain.tasks import TaskStatus
from ppos.shared.clock import FixedClock
from ppos.shared.errors import NotFoundError, ValidationError

TUE = date(2026, 11, 24)
FRI = date(2026, 11, 27)
MON = date(2026, 11, 30)


# -- lists and counts (#1, #14) -----------------------------------------------------------
def test_lists_page_past_200_and_count_matches(client: TestClient, container: Container) -> None:
    for i in range(230):
        container.tasks.create(f"Bulk task {i}", tags=["bulk"] if i % 2 else [])
    r = client.get("/api/tasks", params={"status": "backlog", "top_level": True, "limit": 5000})
    assert r.status_code == 200 and len(r.json()) == 230
    assert client.get("/api/tasks", params={"limit": 5001}).status_code == 422
    total = client.get("/api/tasks/count", params={"status": "backlog", "top_level": True})
    assert total.json() == {"total": 230}
    page = client.get("/api/tasks", params={"status": "backlog", "limit": 100, "offset": 200})
    assert len(page.json()) == 30


def test_text_search_matches_titles_and_tags(client: TestClient, container: Container) -> None:
    container.tasks.create("Tune the eval harness", tags=["evals"])
    container.tasks.create("Plan 100% offsite_trip")
    container.tasks.create("Unrelated")

    def titles(q: str) -> list[str]:
        return [t["title"] for t in client.get("/api/tasks", params={"q": q}).json()]

    assert titles("harness") == ["Tune the eval harness"]
    assert titles("#evals") == ["Tune the eval harness"]  # a leading # means tag
    assert titles("EVAL") == ["Tune the eval harness"]  # titles and tags, any case
    assert titles("100%") == ["Plan 100% offsite_trip"]  # wildcards are literal
    assert titles("100_") == []
    assert client.get("/api/tasks/count", params={"q": "#evals"}).json() == {"total": 1}


def test_completed_since_filters_the_done_list(client: TestClient, container: Container) -> None:
    t = container.tasks.create("Finished work")
    container.tasks.move(t.id, status=TaskStatus.DONE)
    params = {"status": "done", "completed_since": "2026-11-24T00:00:00Z"}
    assert [x["title"] for x in client.get("/api/tasks", params=params).json()] == ["Finished work"]
    later = {"status": "done", "completed_since": "2026-12-01T00:00:00Z"}
    assert client.get("/api/tasks", params=later).json() == []


# -- projects (#1, #11) -----------------------------------------------------------------
def test_project_stats_are_true_totals(client: TestClient, container: Container) -> None:
    p = container.projects.create("Alpha")
    for i in range(210):
        container.tasks.create(f"A{i}", project_id=p.id)
    done = container.tasks.create("A done", project_id=p.id)
    container.tasks.move(done.id, status=TaskStatus.DONE)
    sub = container.tasks.create("A sub", project_id=p.id, parent_id=done.id)
    container.tasks.delete(sub.id)
    assert client.get("/api/projects/stats").json()[p.id] == {"open": 210, "done": 1}


def test_project_edit_archive_and_delete(client: TestClient, container: Container) -> None:
    p = client.post("/api/projects", json={"name": "Old name", "color": "#6366f1"}).json()
    other = client.post("/api/projects", json={"name": "Taken"}).json()
    task = client.post("/api/tasks", json={"title": "In project", "project_id": p["id"]}).json()
    r = client.patch(
        f"/api/projects/{p['id']}", json={"name": "New name", "color": "#10b981", "area": "Work"}
    )
    assert r.json()["name"] == "New name" and r.json()["area"] == "Work"
    assert client.patch(f"/api/projects/{p['id']}", json={"name": "taken"}).status_code == 422
    assert client.patch(f"/api/projects/{p['id']}", json={"name": "New name"}).status_code == 200
    assert client.patch(f"/api/projects/{p['id']}", json={"area": None}).json()["area"] is None
    client.patch(f"/api/projects/{p['id']}", json={"status": "archived"})
    assert p["id"] not in [x["id"] for x in client.get("/api/projects").json()]
    archived = client.get("/api/projects", params={"include_archived": True}).json()
    assert p["id"] in [x["id"] for x in archived]
    client.patch(f"/api/projects/{p['id']}", json={"status": "active"})
    assert client.delete(f"/api/projects/{p['id']}").status_code == 204
    assert client.get("/api/tasks/" + task["id"]).json()["project_id"] is None  # task stays
    assert client.delete(f"/api/projects/{p['id']}").status_code == 404
    assert other["id"] in [x["id"] for x in client.get("/api/projects").json()]


# -- trash (#31) --------------------------------------------------------------------------
def test_purge_and_empty_trash(client: TestClient, container: Container) -> None:
    parent = container.tasks.create("Parent")
    container.tasks.create("Child", parent_id=parent.id)
    keep = container.tasks.create("Gone too")
    container.tasks.delete(parent.id)
    container.tasks.delete(keep.id)
    page = client.get("/api/tasks/trash").json()
    assert (page["roots"], page["total"]) == (2, 3)  # the subtask is not listed apart
    assert client.delete(f"/api/tasks/trash/{parent.id}").status_code == 204
    assert [t["title"] for t in client.get("/api/tasks/trash").json()["items"]] == ["Gone too"]
    assert client.delete(f"/api/tasks/trash/{parent.id}").status_code == 404
    live = container.tasks.create("Live task")
    assert client.delete(f"/api/tasks/trash/{live.id}").status_code == 404  # not in the trash
    shown = client.get("/api/tasks/trash").json()
    until = shown["snapshot"]
    assert (
        client.delete("/api/tasks/trash", params={"until": until, "expect": 5}).status_code == 409
    )
    assert client.get("/api/tasks/trash").json()["total"] == 1  # and nothing was removed
    assert client.delete("/api/tasks/trash", params={"until": until, "expect": 1}).json() == {
        "removed": 1,
        "skipped": 0,
    }
    assert client.get("/api/tasks/trash").json()["items"] == []
    assert client.get(f"/api/tasks/{live.id}").status_code == 200


# -- roll-over (#6) -------------------------------------------------------------------------
def test_roll_over_goes_to_the_next_workday_and_drops_the_time(container: Container) -> None:
    c = container
    t = c.tasks.create("Friday work", scheduled_date=FRI)
    c.tasks.timebox(t.id, FRI, "14:00")
    moved = c.days.roll_over(FRI)
    assert [m.scheduled_date for m in moved] == [MON] and moved[0].timebox_start is None
    assert c.tasks.get(t.id).timebox_start is None
    # an explicit target is honoured, and still drops the time
    c.tasks.timebox(t.id, MON, "09:00")
    assert c.days.roll_over(MON, date(2026, 12, 3))[0].timebox_start is None


def test_roll_over_follows_the_workspace_workdays(container: Container) -> None:
    container.settings_service.update({"workdays": [0, 2, 4]})  # Mon, Wed, Fri
    t = container.tasks.create("Mon work", scheduled_date=MON)
    assert container.days.roll_over(MON)[0].scheduled_date == date(2026, 12, 2)  # Wednesday
    assert container.tasks.get(t.id).scheduled_date == date(2026, 12, 2)


def test_week_roll_over_keeps_each_weekday_and_times_of_repeating_tasks(
    container: Container,
) -> None:
    c = container
    wed = c.tasks.create("Wednesday work", scheduled_date=date(2026, 11, 25))
    thu = c.tasks.create("Thursday routine", scheduled_date=date(2026, 11, 26))
    c.tasks.update(thu.id, {"recurrence": "FREQ=WEEKLY;BYDAY=TH"})
    c.tasks.timebox(wed.id, date(2026, 11, 25), "10:00")
    c.tasks.timebox(thu.id, date(2026, 11, 26), "09:30")
    r = c.weeks.roll_over_week(TUE)
    assert (r.moved, r.kept_times, r.cleared_times) == (2, 1, 1)
    a, b = c.tasks.get(wed.id), c.tasks.get(thu.id)
    assert a.scheduled_date == date(2026, 12, 2) and a.timebox_start is None  # Wednesday stays
    assert b.scheduled_date == date(2026, 12, 3) and b.timebox_start == "09:30"  # Thursday stays


# -- sprint numbering (#21) ---------------------------------------------------------------
def test_sprint_numbers_continue_after_the_highest(container: Container) -> None:
    c = container
    c.sprints.create(name="Sprint 12", start_date=date(2026, 11, 2), end_date=date(2026, 11, 15))
    assert c.sprints.create(start_date=date(2026, 11, 16), end_date=date(2026, 11, 29)).name == (
        "Sprint 13"
    )
    assert c.sprints.create(start_date=date(2026, 12, 1)).name == "Sprint 14"


# -- checklists count once (#13) --------------------------------------------------------------
def test_checklist_parent_counts_as_its_subtasks(container: Container) -> None:
    c = container
    parent = c.tasks.create("Release checklist", scheduled_date=TUE)
    for i, minutes in enumerate((30, 45, 15)):
        c.tasks.create(
            f"Step {i}", scheduled_date=TUE, parent_id=parent.id, estimate_minutes=minutes
        )
    alone = c.tasks.create("Standalone", scheduled_date=TUE, estimate_minutes=20)
    assert c.days.today_view(TUE).capacity.planned_minutes == 30 + 45 + 15 + 20
    unboxed = {t.title for t in c.timeline.timeline(TUE).unboxed}
    assert "Release checklist" not in unboxed and {"Step 0", "Step 1", "Step 2"} <= unboxed
    placed = {t.title for t, _ in c.timeline.propose(TUE).placements}
    assert "Release checklist" not in placed and alone.title in placed
    # a parent with its own estimate stands for its subtasks
    c.tasks.update(parent.id, {"estimate_minutes": 60})
    assert c.days.today_view(TUE).capacity.planned_minutes == 60 + 20
    unboxed = {t.title for t in c.timeline.timeline(TUE).unboxed}
    assert "Release checklist" in unboxed and "Step 0" not in unboxed
    c.tasks.update(parent.id, {"estimate_minutes": None})
    # a parent whose subtasks are all done is itself again
    for child in c.tasks.find(TaskQuery(parent_id=parent.id)):
        c.tasks.move(child.id, status=TaskStatus.DONE)
    assert c.days.today_view(TUE).capacity.planned_minutes == 30 + 20


# -- undoing a repeating task (#22) -------------------------------------------------------------
def test_undoing_a_repeating_task_is_a_true_undo(container: Container) -> None:
    c = container
    t = c.tasks.create("Water plants", scheduled_date=TUE, recurrence="FREQ=DAILY")
    c.tasks.move(t.id, status=TaskStatus.DONE)
    assert len(c.tasks.find(TaskQuery(limit=50))) == 2
    c.tasks.move(t.id, status=TaskStatus.PLANNED)
    [only] = c.tasks.find(TaskQuery(limit=50))
    assert only.id == t.id and only.recurrence == "FREQ=DAILY" and only.status == TaskStatus.PLANNED
    c.tasks.move(t.id, status=TaskStatus.DONE)  # completing again spawns exactly one follow-up
    assert len(c.tasks.find(TaskQuery(limit=50))) == 2


def test_an_edited_followup_survives_the_undo(container: Container, clock: FixedClock) -> None:
    c = container
    t = c.tasks.create("Weekly report", scheduled_date=TUE, recurrence="FREQ=WEEKLY")
    c.tasks.move(t.id, status=TaskStatus.DONE)
    follow = next(x for x in c.tasks.find(TaskQuery(limit=50)) if x.id != t.id)
    clock.advance(minutes=5)
    c.tasks.update(follow.id, {"description": "I already worked on this"})
    c.tasks.move(t.id, status=TaskStatus.PLANNED)
    assert len(c.tasks.find(TaskQuery(limit=50))) == 2


# -- time zone detection (#3) ---------------------------------------------------------------------
def test_first_run_adopts_the_browser_time_zone_once(client: TestClient) -> None:
    s = client.get("/api/settings").json()
    assert s["timezone"] == "Europe/Berlin" and s["timezone_confirmed"] is False
    r = client.post("/api/settings/detect-timezone", json={"timezone": "Asia/Tokyo"}).json()
    assert r["timezone"] == "Asia/Tokyo" and r["timezone_confirmed"] is True
    # detection never overrides a zone that is set
    again = client.post("/api/settings/detect-timezone", json={"timezone": "America/New_York"})
    assert again.json()["timezone"] == "Asia/Tokyo"
    # even a deliberate choice of the default counts as a choice
    other = client
    other.patch("/api/settings", json={"timezone": "Europe/Berlin"})
    kept = other.post("/api/settings/detect-timezone", json={"timezone": "Asia/Tokyo"}).json()
    assert kept["timezone"] == "Europe/Berlin"


def test_detection_rejects_unknown_zones(client: TestClient) -> None:
    r = client.post("/api/settings/detect-timezone", json={"timezone": "Mars/Olympus"})
    assert r.status_code == 422
    assert client.get("/api/settings").json()["timezone_confirmed"] is False


def test_service_level_errors(container: Container) -> None:
    with pytest.raises(NotFoundError):
        container.projects.delete("missing")
    with pytest.raises(ValidationError):
        container.settings_service.detect_timezone("Nope/Nope")


# -- ordering and blocked tasks (#1, #10) ----------------------------------------------------------
def test_backlog_can_be_ordered_and_paged_server_side(
    client: TestClient, container: Container
) -> None:
    for i, prio in enumerate((4, 1, 3, 2)):
        container.tasks.create(f"Task {i}", priority=prio, due_date=date(2026, 12, 1 + i))
    first = client.get("/api/tasks", params={"order": "priority", "limit": 2}).json()
    assert [t["priority"] for t in first] == [1, 2]
    rest = client.get("/api/tasks", params={"order": "priority", "limit": 2, "offset": 2}).json()
    assert [t["priority"] for t in rest] == [3, 4]
    by_due = client.get("/api/tasks", params={"order": "due"}).json()
    assert [t["title"] for t in by_due] == ["Task 0", "Task 1", "Task 2", "Task 3"]
    assert client.get("/api/tasks", params={"order": "bogus"}).status_code == 422


def test_blocked_ids_lists_tasks_with_unfinished_dependencies(
    client: TestClient, container: Container
) -> None:
    a = container.tasks.create("Design")
    b = container.tasks.create("Build")
    container.tasks.add_dependency(b.id, a.id)
    assert client.get("/api/tasks/blocked-ids").json() == [b.id]
    container.tasks.move(a.id, status=TaskStatus.DONE)
    assert client.get("/api/tasks/blocked-ids").json() == []


def test_capture_timeboxes_a_task_with_a_time_and_warns_about_unknown_tokens(
    client: TestClient,
) -> None:
    r = client.post("/api/capture", json={"text": "Lunch with Sam @fri 12:30 @soonish"}).json()
    assert r["task"]["scheduled_date"] == "2026-11-27" and r["task"]["timebox_start"] == "12:30"
    assert any("@soonish" in w for w in r["warnings"])
    preview = client.post("/api/capture/preview", json={"text": "x @nope"}).json()
    assert preview["unparsed"] == ["@nope"]


# -- dates, deadlines and capture (QA cycle 3) --------------------------------------------
@pytest.mark.parametrize("bad", ["0002-12-20", "1999-12-31", "2101-01-01"])
def test_task_dates_outside_2000_2100_are_refused(client: TestClient, bad: str) -> None:
    t = client.post("/api/tasks", json={"title": "x"}).json()
    for r in (
        client.patch(f"/api/tasks/{t['id']}", json={"due_date": bad}),
        client.post(f"/api/tasks/{t['id']}/move", json={"scheduled_date": bad}),
        client.put(f"/api/tasks/{t['id']}/timebox", json={"day": bad, "start": "09:00"}),
        client.post("/api/tasks", json={"title": "y", "due_date": bad}),
    ):
        assert r.status_code == 422, r.text
        assert "between the years 2000 and 2100" in str(r.json()["detail"])
    assert client.get(f"/api/tasks/{t['id']}").json()["due_date"] is None
    ok = client.patch(f"/api/tasks/{t['id']}", json={"due_date": "2026-12-20"})
    assert ok.status_code == 200 and ok.json()["due_date"] == "2026-12-20"


def test_deadlines_show_on_their_day_in_today_and_week(
    client: TestClient, container: Container
) -> None:
    due = date(2026, 11, 27)  # Friday of the clock's week
    later = container.tasks.create("Budget draft", scheduled_date=date(2026, 11, 30), due_date=due)
    backlog = container.tasks.create("Unplanned deadline", due_date=due)
    own = container.tasks.create("Planned on its due day", scheduled_date=due, due_date=due)
    today_fri = client.get("/api/today", params={"day": due.isoformat()}).json()
    assert [t["id"] for t in today_fri["due_elsewhere"]] == [later.id]  # planned for Monday
    assert [t["id"] for t in today_fri["due_today_unscheduled"]] == [backlog.id]
    assert own.id in [t["id"] for t in today_fri["tasks"]]
    week = client.get("/api/weeks/2026-11-24").json()
    friday = next(d for d in week["days"] if d["day"] == due.isoformat())
    assert {t["id"] for t in friday["due"]} == {later.id, backlog.id}  # not the one planned there
    thursday = next(d for d in week["days"] if d["day"] == "2026-11-26")
    assert thursday["due"] == []


def test_week_review_lists_missed_deadlines(client: TestClient, container: Container) -> None:
    missed = container.tasks.create("Missed", scheduled_date=TUE, due_date=date(2026, 11, 23))
    done = container.tasks.create("Done in time", scheduled_date=TUE, due_date=date(2026, 11, 23))
    container.tasks.move(done.id, status=TaskStatus.DONE)
    container.tasks.create("Due later this week", due_date=date(2026, 11, 27))  # today is Tuesday
    r = client.get("/api/weeks/2026-11-24/review").json()
    assert [t["id"] for t in r["missed_deadlines"]] == [missed.id]


def test_capture_from_completion_and_a_repeat_without_a_day_starts_today(
    client: TestClient,
) -> None:
    r = client.post("/api/capture", json={"text": "Water plants every 2 weeks from completion"})
    task = r.json()["task"]
    assert task["title"] == "Water plants" and task["scheduled_date"] == "2026-11-24"
    assert task["recurrence"] == "FREQ=WEEKLY;INTERVAL=2;FROM=COMPLETION"
    p = client.post("/api/capture/preview", json={"text": "x every day from completion"}).json()
    assert p["repeat"] == "Daily, counted from completion"


def test_dates_parse_endpoint_uses_the_capture_grammar(client: TestClient) -> None:
    r = client.post("/api/dates/parse", json={"texts": ["next mon", "2pm fri", "nonsense"]})
    assert r.json()["results"] == [
        {"day": "2026-11-30", "start_time": None, "deadline": False},
        {"day": "2026-11-27", "start_time": "14:00", "deadline": False},
        None,
    ]
