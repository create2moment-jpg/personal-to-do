"""Roadmap review fixes: containers stay out of planning, the outline has its own order, and the
tree operations (restore, delete, repeat, rollups) hold up on deep and wide trees."""

from __future__ import annotations

from datetime import date
from pathlib import Path

from fastapi.testclient import TestClient

from ppos.application.ports import TaskQuery
from ppos.bootstrap import Container
from ppos.domain.rollup import MAX_DEPTH, compute_rollups
from ppos.domain.tasks import TaskKind, TaskStatus, TreeRow
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock

TODAY = date(2026, 11, 24)
THU = date(2026, 11, 26)


def _containers(c: Container, due: date) -> dict[str, str]:
    t = c.tasks
    ini = t.create("Big", kind=TaskKind.INITIATIVE, due_date=due).id
    epic = t.create("Epic", kind=TaskKind.EPIC, parent_id=ini, due_date=due).id
    story = t.create("Story", kind=TaskKind.STORY, parent_id=epic, due_date=due).id
    return {"ini": ini, "epic": epic, "story": story}


# 1: containers with a deadline are not plannable work -------------------------------------------
def test_containers_with_a_due_date_are_not_proposed_for_the_day_or_the_week(
    container: Container,
) -> None:
    c = container
    ids = _containers(c, TODAY)
    task = c.tasks.create("Real work", due_date=TODAY, parent_id=ids["story"])
    view = c.days.today_view(TODAY)
    assert [t.id for t in view.due_today_unscheduled] == [task.id]
    assert {t.id for t in view.due_elsewhere}.isdisjoint(ids.values())
    run = c.workflows.run("plan_week")
    proposed = {a.params.get("task_id") for a in run.actions if a.kind == "schedule_task"}
    assert proposed == {task.id}


def test_a_scheduled_container_is_still_plannable_where_it_was_put(container: Container) -> None:
    ids = _containers(container, THU)
    container.tasks.move(ids["epic"], scheduled_date=TODAY)
    assert [t.id for t in container.days.today_view(TODAY).tasks] == [ids["epic"]]


# 2: the outline has its own sibling order -------------------------------------------------------
def test_migration_0038_numbers_siblings_in_their_old_order_and_reverses(tmp_path: Path) -> None:
    conn = connect(tmp_path / "m.db")
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    mig.upgrade(conn, migrations, target=37)
    now = "2026-11-01T00:00:00+00:00"
    rows = [("a", None, 5.0), ("b", None, 2.0), ("c", "a", 9.0), ("d", "a", 1.0), ("e", None, 2.0)]
    for tid, parent, pos in rows:
        conn.execute(
            "INSERT INTO tasks (id, title, status, priority, tags, position, parent_id,"
            " created_at, updated_at) VALUES (?,?, 'backlog', 4, '[]', ?, ?, ?, ?)",
            (tid, tid, pos, parent, now, now),
        )
    conn.commit()
    mig.upgrade(conn, migrations, target=38)
    got = dict(conn.execute("SELECT id, outline_position FROM tasks").fetchall())
    # roots: b and e tie on position (then id), a is last; under a: d before c
    assert got == {"b": 1, "e": 2, "a": 3, "d": 1, "c": 2}
    mig.downgrade(conn, migrations, steps=mig.current_version(conn) - 37)
    assert "outline_position" not in [r[1] for r in conn.execute("PRAGMA table_info(tasks)")]
    assert conn.execute("SELECT count(*) FROM tasks").fetchone()[0] == 5
    mig.upgrade(conn, migrations)
    assert conn.execute("SELECT count(*) FROM tasks WHERE outline_position > 0").fetchone()[0] == 5


def test_outline_order_is_independent_of_the_column_order(container: Container) -> None:
    t = container.tasks
    ini = t.create("I", kind=TaskKind.INITIATIVE)
    a = t.create("A", parent_id=ini.id)
    b = t.create("B", parent_id=ini.id)
    c = t.create("C", parent_id=ini.id)
    assert a.outline_position < b.outline_position < c.outline_position  # appended in turn
    # dragging cards in a column (Today / Week / Backlog) changes `position`, never the outline
    t.move(c.id, position=-5.0)
    t.move(a.id, scheduled_date=TODAY)
    moved = {x.id: x for x in t.find(TaskQuery(parent_id=ini.id))}
    assert moved[c.id].position < moved[b.id].position
    assert [moved[i].outline_position for i in (a.id, b.id, c.id)] == [
        a.outline_position, b.outline_position, c.outline_position,
    ]  # fmt: skip
    # and reordering the outline leaves the columns alone
    pos_before = t.get(b.id).position
    t.update(b.id, {"outline_position": 0.5})
    after = t.get(b.id)
    assert after.outline_position == 0.5 and after.position == pos_before
    # filing under another parent without a place: last among the new siblings
    other = t.create("J", kind=TaskKind.INITIATIVE)
    t.create("Existing", parent_id=other.id)
    moved_in = t.update(a.id, {"parent_id": other.id})
    assert moved_in.outline_position == 2


def test_api_outline_position_on_create_and_update(client: TestClient) -> None:
    ini = client.post("/api/tasks", json={"title": "I", "kind": "initiative"}).json()
    one = client.post("/api/tasks", json={"title": "1", "parent_id": ini["id"]}).json()
    two = client.post(
        "/api/tasks", json={"title": "2", "parent_id": ini["id"], "outline_position": 0.25}
    ).json()
    assert two["outline_position"] == 0.25 and one["outline_position"] == 1
    assert one["position"] != two["outline_position"]
    r = client.patch(f"/api/tasks/{one['id']}", json={"outline_position": 7})
    assert r.json()["outline_position"] == 7 and r.json()["position"] == one["position"]
    assert (
        client.patch(f"/api/tasks/{one['id']}", json={"outline_position": None}).status_code == 422
    )
    # a drag in the columns (the move endpoint) does not touch the outline
    moved = client.post(f"/api/tasks/{one['id']}/move", json={"position": 99}).json()
    assert moved["position"] == 99 and moved["outline_position"] == 7


# 3: a sprint holds tasks ------------------------------------------------------------------------
def test_sprint_rejects_containers_with_a_clear_error(client: TestClient) -> None:
    sprint = client.post("/api/sprints", json={"name": "S1"}).json()
    ini = client.post("/api/tasks", json={"title": "Big", "kind": "initiative"}).json()
    task = client.post("/api/tasks", json={"title": "T", "parent_id": ini["id"]}).json()
    r = client.post(f"/api/sprints/{sprint['id']}/tasks", json={"task_ids": [ini["id"]]})
    assert r.status_code == 422
    assert "initiative" in r.json()["detail"] and "tasks" in r.json()["detail"]
    ok = client.post(f"/api/sprints/{sprint['id']}/tasks", json={"task_ids": [task["id"]]})
    assert ok.status_code in (200, 201)


# 4: the default estimate follows is_subtask -----------------------------------------------------
def test_default_estimate_counts_tasks_under_a_story_but_not_steps(client: TestClient) -> None:
    client.patch("/api/settings", json={"default_estimate_minutes": 0})
    ini = client.post("/api/tasks", json={"title": "I", "kind": "initiative"}).json()
    under = client.post(
        "/api/tasks", json={"title": "Under", "parent_id": ini["id"], "estimate_minutes": None}
    ).json()
    step = client.post("/api/tasks", json={"title": "Step", "parent_id": under["id"]}).json()
    client.post("/api/tasks", json={"title": "Loose", "estimate_minutes": None})
    # `under` has a step, so it stands for it; `Loose` has no estimate: 1 counted. The step is not.
    assert client.get("/api/tasks/without-estimate").json() == {"count": 1}
    solo = client.post(
        "/api/tasks", json={"title": "Solo", "parent_id": ini["id"], "estimate_minutes": None}
    ).json()
    assert client.get("/api/tasks/without-estimate").json() == {"count": 2}
    assert step["estimate_minutes"] is None and solo["estimate_minutes"] is None


# 5: the next occurrence stays filed under its container -----------------------------------------
def test_repeating_task_under_a_story_keeps_its_parent(container: Container) -> None:
    t = container.tasks
    ids = _containers(container, THU)
    routine = t.create(
        "Weekly review", parent_id=ids["story"], scheduled_date=TODAY, recurrence="FREQ=WEEKLY"
    )
    t.move(routine.id, status=TaskStatus.DONE)
    [nxt] = [x for x in t.find(TaskQuery(parent_id=ids["story"], limit=50)) if x.id != routine.id]
    assert nxt.parent_id == ids["story"] and nxt.parent_kind == TaskKind.STORY
    assert not nxt.is_subtask
    # a step of a task is a different matter: the copy is a plain task
    host = t.create("Host", scheduled_date=TODAY, recurrence="FREQ=WEEKLY")
    step = t.create("Step", parent_id=host.id, scheduled_date=TODAY, recurrence="FREQ=DAILY")
    t.move(step.id, status=TaskStatus.DONE)
    copies = [x for x in t.find(TaskQuery(text="Step", limit=10)) if x.id != step.id]
    assert [x.parent_id for x in copies] == [None]


# 7: a very deep tree does not crash the rollups -------------------------------------------------
def test_rollups_tolerate_a_tree_deeper_than_the_walk_limit() -> None:
    depth = MAX_DEPTH + 5
    rows = [
        TreeRow(f"n{i}", f"n{i - 1}" if i else None, TaskKind.TASK, "x", TaskStatus.BACKLOG,
                None, None, None)
        for i in range(depth)
    ]  # fmt: skip
    got = compute_rollups(rows, TODAY)  # used to raise KeyError at the cut-off
    assert "n0" in got and got["n0"].total == 1  # the capped node counts as the leaf


# 8: containers are found where they should be ---------------------------------------------------
def test_unscheduled_containers_are_found_by_search_pickers_and_the_index(
    client: TestClient,
) -> None:
    ini = client.post(
        "/api/tasks", json={"title": "Findable initiative", "kind": "initiative"}
    ).json()
    kid = client.post("/api/tasks", json={"title": "Kid", "parent_id": ini["id"]}).json()
    step = client.post("/api/tasks", json={"title": "Step", "parent_id": kid["id"]}).json()
    everything = {t["id"] for t in client.get("/api/tasks", params={"top_level": True}).json()}
    assert everything == {ini["id"], kid["id"]}  # not the step
    found = client.get("/api/tasks", params={"top_level": True, "q": "findable"}).json()
    assert [t["id"] for t in found] == [ini["id"]]
    plannable = {t["id"] for t in client.get("/api/tasks", params={"plannable": True}).json()}
    assert plannable == {kid["id"]}  # the planning lists keep to tasks
    assert step["id"] not in everything
    assert client.get("/api/tasks/count", params={"top_level": True}).json() == {"total": 2}
    assert client.get("/api/tasks/count", params={"plannable": True}).json() == {"total": 1}
    # the project's list shows the container too
    proj = client.post("/api/projects", json={"name": "P"}).json()
    client.patch(f"/api/tasks/{ini['id']}", json={"project_id": proj["id"]})
    listed = client.get("/api/tasks", params={"project_id": proj["id"], "top_level": True}).json()
    assert [t["id"] for t in listed] == [ini["id"]]
    # the meaning-search index covers them (the initiative and its task; not the step)
    assert client.get("/api/assistant/status").json()["total"] == 2


def test_goal_task_list_matches_the_progress_counts(container: Container) -> None:
    c = container
    goal = c.goals.create("Ship", "month", "2026-11")
    ini = c.tasks.create(
        "Initiative", kind=TaskKind.INITIATIVE, goal_id=goal.id, scheduled_date=TODAY
    )
    task = c.tasks.create("Work", goal_id=goal.id, parent_id=ini.id)
    listed = [t.id for t in c.goals.tasks_of(goal.id)]
    assert listed == [task.id]  # progress counts tasks only; the list agrees


# 9: delete and purge cover every descendant -----------------------------------------------------
def test_delete_restore_and_purge_cover_more_than_five_hundred_children(
    container: Container,
) -> None:
    c = container
    epic = c.tasks.create("Wide", kind=TaskKind.EPIC)
    n = 620
    with c.uow() as uow:
        for i in range(n):
            from ppos.domain.tasks import Task

            uow.tasks.add(
                Task(
                    id=f"kid{i:04d}",
                    title=f"k{i}",
                    parent_id=epic.id,
                    created_at=c.clock.now(),
                    updated_at=c.clock.now(),
                )
            )
        uow.commit()
    ids = c.tasks.delete(epic.id)
    assert len(ids) == n + 1
    assert c.tasks.find(TaskQuery(parent_id=epic.id, limit=5000)) == []
    assert [t.id for t in c.tasks.trash()] == [epic.id]  # what you deleted, not each subtask
    assert c.tasks.trash_counts() == (1, n + 1)
    c.tasks.restore(epic.id)
    assert len(c.tasks.find(TaskQuery(parent_id=epic.id, limit=5000))) == n
    c.tasks.delete(epic.id)
    assert c.tasks.purge(epic.id) == n + 1
    assert c.tasks.trash() == []


# 10: restoring from inside a deleted container --------------------------------------------------
def test_restoring_an_item_inside_a_deleted_container_brings_back_its_siblings(
    container: Container, clock: FixedClock
) -> None:
    c = container
    ids = _containers(c, THU)
    t = c.tasks
    mine = t.create("Mine", parent_id=ids["story"])
    sibling = t.create("Sibling", parent_id=ids["story"])
    aunt = t.create("Aunt", parent_id=ids["epic"])
    earlier = t.create("Gone before", parent_id=ids["story"])
    t.delete(earlier.id)  # trashed on its own, earlier
    clock.advance(minutes=5)
    t.delete(ids["ini"])  # the whole tree goes together
    t.restore(mine.id)
    live = {x.id for x in t.find(TaskQuery(limit=50))}
    # the chain comes back, and so does everything that was deleted in the same step
    assert live == {*ids.values(), mine.id, sibling.id, aunt.id}
    assert earlier.id not in live  # deleted earlier: stays in the trash
    assert [x.id for x in t.trash()] == [earlier.id]
