"""Roadmap levels: the kind column, nesting rules, rollups, trails, the API and the import."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import TaskQuery
from ppos.bootstrap import Container, build_container
from ppos.cli import main
from ppos.domain.rollup import compute_rollups
from ppos.domain.tasks import TaskKind, TaskStatus, TreeRow
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from ppos.shared.errors import ValidationError

TODAY = date(2026, 11, 24)  # the fixed clock's day


def tree(c: Container) -> dict[str, str]:
    """initiative > epic > story > two tasks; returns the ids by name."""
    t = c.tasks
    ini = t.create("Ship it", kind=TaskKind.INITIATIVE).id
    epic = t.create("Quality", kind=TaskKind.EPIC, parent_id=ini).id
    story = t.create("Benchmarks", kind=TaskKind.STORY, parent_id=epic).id
    a = t.create("Run evals", parent_id=story, estimate_minutes=60).id
    b = t.create("Write up", parent_id=story, estimate_minutes=30).id
    return {"ini": ini, "epic": epic, "story": story, "a": a, "b": b}


# -- migration -----------------------------------------------------------------------------------
def test_migration_0037_adds_the_kind_and_reverses(tmp_path: Path) -> None:
    conn = connect(tmp_path / "m.db")
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    mig.upgrade(conn, migrations, target=36)
    now = "2026-11-01T00:00:00+00:00"
    conn.execute(
        "INSERT INTO tasks (id, title, status, priority, tags, position, created_at, updated_at)"
        " VALUES ('t1','x','backlog',4,'[]',1.0,?,?)",
        (now, now),
    )
    conn.commit()
    mig.upgrade(conn, migrations, target=37)
    assert conn.execute("SELECT kind FROM tasks").fetchall()[0][0] == "task"  # existing = task
    with pytest.raises(Exception, match="CHECK"):
        conn.execute("UPDATE tasks SET kind = 'saga'")
    conn.execute("UPDATE tasks SET kind = 'epic'")
    mig.downgrade(conn, migrations, steps=mig.current_version(conn) - 36)
    assert "kind" not in [r[1] for r in conn.execute("PRAGMA table_info(tasks)")]
    assert conn.execute("SELECT title FROM tasks").fetchall()[0][0] == "x"  # the row survives
    mig.upgrade(conn, migrations)  # and it comes back
    assert conn.execute("SELECT kind FROM tasks").fetchall()[0][0] == "task"


# -- domain rules --------------------------------------------------------------------------------
def test_default_kind_is_task_and_children_are_validated(container: Container) -> None:
    plain = container.tasks.create("Plain")
    assert plain.kind == TaskKind.TASK and plain.parent_kind is None
    ids = tree(container)
    got = container.tasks.get(ids["a"])
    assert got.parent_kind == TaskKind.STORY and not got.is_subtask
    sub = container.tasks.create("Step", parent_id=ids["a"])
    assert container.tasks.get(sub.id).is_subtask  # a task under a task is a step


@pytest.mark.parametrize(
    ("kind", "parent", "message"),
    [
        (TaskKind.INITIATIVE, TaskKind.TASK, "top-level item"),
        (TaskKind.INITIATIVE, TaskKind.EPIC, "top-level item"),
        (TaskKind.EPIC, TaskKind.STORY, "an epic can only sit under an initiative"),
        (TaskKind.EPIC, TaskKind.TASK, "an epic can only sit under an initiative"),
        (TaskKind.STORY, TaskKind.TASK, "a story can only sit under an epic or an initiative"),
        (TaskKind.STORY, TaskKind.STORY, "a story can only sit under"),
    ],
)
def test_invalid_nesting_is_rejected_with_a_helpful_message(
    container: Container, kind: TaskKind, parent: TaskKind, message: str
) -> None:
    holder = container.tasks.create("Holder", kind=parent)
    with pytest.raises(ValidationError, match="(?i)" + message):
        container.tasks.create("Child", kind=kind, parent_id=holder.id)


def test_loose_items_and_every_allowed_nesting(container: Container) -> None:
    t = container.tasks
    assert t.create("Loose epic", kind=TaskKind.EPIC).kind == TaskKind.EPIC  # advisory
    ini = t.create("I", kind=TaskKind.INITIATIVE)
    story = t.create("S", kind=TaskKind.STORY, parent_id=ini.id)  # story straight under initiative
    assert t.create("T", parent_id=story.id).parent_id == story.id
    assert t.create("T2", parent_id=ini.id).parent_id == ini.id


def test_update_checks_kind_and_parent_together(container: Container) -> None:
    ids = tree(container)
    t = container.tasks
    with pytest.raises(ValidationError, match="top-level item"):
        t.update(ids["ini"], {"parent_id": ids["a"]})
    with pytest.raises(ValidationError, match="holds a story"):
        t.update(ids["epic"], {"kind": "task"})  # its story would sit under a task
    with pytest.raises(ValidationError, match="not a kind"):
        t.update(ids["a"], {"kind": "saga"})
    # promote a task to a story and file it under the epic in one step (the roadmap's Tab/indent)
    moved = t.update(ids["a"], {"kind": "story", "parent_id": ids["epic"]})
    assert moved.kind == TaskKind.STORY and moved.parent_kind == TaskKind.EPIC
    # moving to the top level is always allowed
    assert t.update(ids["a"], {"parent_id": None}).parent_kind is None
    with pytest.raises(ValidationError):
        t.update(ids["b"], {"parent_id": ids["b"]})


def test_repeating_item_keeps_its_kind(container: Container) -> None:
    t = container.tasks.create(
        "Review", kind=TaskKind.EPIC, scheduled_date=TODAY, recurrence="FREQ=WEEKLY"
    )
    container.tasks.move(t.id, status=TaskStatus.DONE)
    kinds = {x.kind for x in container.tasks.find(TaskQuery(limit=10))}
    assert kinds == {TaskKind.EPIC}


def test_find_by_kind_and_planning_lists_skip_containers(container: Container) -> None:
    ids = tree(container)
    t = container.tasks
    assert [x.id for x in t.find(TaskQuery(kinds=(TaskKind.EPIC,)))] == [ids["epic"]]
    assert {x.id for x in t.find(TaskQuery(kinds=(TaskKind.EPIC, TaskKind.STORY)))} == {
        ids["epic"], ids["story"],
    }  # fmt: skip
    plannable = TaskQuery(plannable_only=True)
    top = {x.id for x in t.find(plannable)}
    assert top == {ids["a"], ids["b"]}  # tasks filed under a story are planned in their own right
    # "not a step of another task" keeps the containers: search and pickers must find them
    assert {x.id for x in t.find(TaskQuery(top_level_only=True))} == set(ids.values())
    t.update(ids["epic"], {})  # unchanged
    container.tasks.move(ids["epic"], scheduled_date=TODAY)
    assert ids["epic"] in {x.id for x in t.find(plannable)}  # scheduled directly
    step = t.create("Step", parent_id=ids["a"])
    assert step.id not in {x.id for x in t.find(plannable)}
    assert step.id not in {x.id for x in t.find(TaskQuery(top_level_only=True))}


def test_trash_and_restore_walk_the_whole_tree(container: Container) -> None:
    ids = tree(container)
    container.tasks.delete(ids["epic"])
    assert container.tasks.rollups().get(ids["ini"]) is None  # nothing live below it
    container.tasks.restore(ids["epic"])
    assert container.tasks.rollups()[ids["ini"]].total == 2


# -- rollups -------------------------------------------------------------------------------------
def row(i: str, parent: str | None, kind: TaskKind, status: TaskStatus = TaskStatus.BACKLOG, **kw):  # type: ignore[no-untyped-def]
    return TreeRow(i, parent, kind, i, status, kw.get("est"), kw.get("day"), kw.get("due"))


def test_rollup_counts_leaves_once_with_minutes_dates_and_overdue() -> None:
    rows = [
        row("i", None, TaskKind.INITIATIVE),
        row("e", "i", TaskKind.EPIC),
        row("s", "e", TaskKind.STORY, day=date(2026, 12, 1)),
        row("a", "s", TaskKind.TASK, TaskStatus.DONE, est=60, day=date(2026, 11, 20)),
        row(
            "b",
            "s",
            TaskStatus.TASK if False else TaskKind.TASK,
            TaskStatus.IN_PROGRESS,
            est=30,
            day=date(2026, 11, 25),
        ),
        row("c", "s", TaskKind.TASK, TaskStatus.BLOCKED, due=date(2026, 11, 1)),
        row("d", "e", TaskKind.TASK, TaskStatus.PLANNED, est=15, day=date(2026, 12, 9)),
        row("lonely", "i", TaskKind.STORY),  # an empty story is a leaf: it is the work
    ]
    got = compute_rollups(rows, TODAY)
    assert set(got) == {"i", "e", "s"}  # leaves have none
    s, e, i = got["s"], got["e"], got["i"]
    assert (s.total, s.done, s.in_progress, s.blocked, s.open) == (3, 1, 1, 1, 0)
    assert (s.estimate_minutes, s.done_minutes, s.percent) == (90, 60, 33)
    assert s.overdue == 1 and s.children == 3  # only c (past its deadline) is open and late
    assert (s.earliest, s.latest) == (date(2026, 11, 20), date(2026, 11, 25))
    assert (e.total, e.done, e.open, e.estimate_minutes) == (4, 1, 1, 105)
    assert e.latest == date(2026, 12, 9) and e.descendants == 5 and e.children == 2
    assert (i.total, i.open) == (5, 2) and i.percent == 20 and i.descendants == 7
    assert got["e"].earliest == date(2026, 11, 20)  # the story's own day is counted too


def test_a_parent_estimate_stands_for_its_children() -> None:
    rows = [
        row("s", None, TaskKind.STORY, est=100),
        row("a", "s", TaskKind.TASK, TaskStatus.DONE, est=60),
        row("b", "s", TaskKind.TASK, est=60),
    ]
    s = compute_rollups(rows, TODAY)["s"]
    assert s.estimate_minutes == 100 and s.done_minutes == 50 and s.percent == 50  # not 120


def test_rollup_survives_orphans_and_loops() -> None:
    rows = [
        row("x", "gone", TaskKind.TASK),  # parent not live: a root
        row("c1", "c2", TaskKind.TASK),
        row("c2", "c1", TaskKind.TASK),  # a corrupt loop: ignored, not an endless walk
    ]
    assert compute_rollups(rows, TODAY) == {}


def test_service_rollups_and_trails(container: Container) -> None:
    ids = tree(container)
    container.tasks.move(ids["a"], status=TaskStatus.DONE)
    r = container.tasks.rollups()
    assert r[ids["ini"]].percent == 50 and r[ids["story"]].done_minutes == 60
    assert ids["a"] not in r
    trails = container.tasks.trails()
    assert [c.kind.value for c in trails[ids["a"]]] == ["initiative", "epic", "story"]
    assert [c.title for c in trails[ids["story"]]] == ["Ship it", "Quality"]
    assert ids["ini"] not in trails
    step = container.tasks.create("Step", parent_id=ids["a"])
    assert [c.title for c in container.tasks.trails()[step.id]][-1] == "Benchmarks"


def test_rollups_are_one_query_for_the_whole_tree(container: Container) -> None:
    for n in range(30):
        ini = container.tasks.create(f"I{n}", kind=TaskKind.INITIATIVE).id
        epic = container.tasks.create(f"E{n}", kind=TaskKind.EPIC, parent_id=ini).id
        for m in range(5):
            container.tasks.create(f"T{n}-{m}", parent_id=epic)
    seen: list[str] = []
    from ppos.infrastructure import sqlite_repos

    original = sqlite_repos.SqliteTaskRepository.nested_rows

    def counting(self):  # type: ignore[no-untyped-def]
        seen.append("q")
        return original(self)

    sqlite_repos.SqliteTaskRepository.nested_rows = counting  # type: ignore[method-assign]
    try:
        assert len(container.tasks.rollups()) == 60
    finally:
        sqlite_repos.SqliteTaskRepository.nested_rows = original  # type: ignore[method-assign]
    assert seen == ["q"]


# -- API -----------------------------------------------------------------------------------------
def test_api_create_update_list_and_filter(client: TestClient) -> None:
    ini = client.post("/api/tasks", json={"title": "Big", "kind": "initiative"}).json()
    assert ini["kind"] == "initiative" and ini["estimate_minutes"] is None  # no default estimate
    epic = client.post(
        "/api/tasks", json={"title": "E", "kind": "epic", "parent_id": ini["id"]}
    ).json()
    story = client.post(
        "/api/tasks", json={"title": "S", "kind": "story", "parent_id": epic["id"]}
    ).json()
    task = client.post("/api/tasks", json={"title": "T", "parent_id": story["id"]}).json()
    assert task["kind"] == "task" and task["parent_kind"] == "story"
    assert task["estimate_minutes"] == 30  # filed under a story it is still a task to plan
    step = client.post("/api/tasks", json={"title": "Step", "parent_id": task["id"]}).json()
    assert step["estimate_minutes"] is None  # a step of a task never gets the default
    loose = client.post("/api/tasks", json={"title": "Loose"}).json()
    assert loose["estimate_minutes"] == 30 and loose["parent_kind"] is None  # the default stays

    only = client.get("/api/tasks", params=[("kind", "epic"), ("kind", "story")]).json()
    assert {t["id"] for t in only} == {epic["id"], story["id"]}
    assert client.get("/api/tasks/count", params={"kind": "initiative"}).json() == {"total": 1}

    r = client.patch(f"/api/tasks/{task['id']}", json={"kind": "story", "parent_id": epic["id"]})
    assert r.status_code == 200 and r.json()["kind"] == "story"
    held = client.patch(f"/api/tasks/{epic['id']}", json={"kind": "story"})
    assert held.status_code == 422 and "holds a story" in held.json()["detail"]
    assert client.get(f"/api/tasks/{task['id']}").json()["parent_kind"] == "epic"


def test_api_rejects_invalid_nesting_with_a_message(client: TestClient) -> None:
    task = client.post("/api/tasks", json={"title": "T"}).json()
    r = client.post(
        "/api/tasks", json={"title": "I", "kind": "initiative", "parent_id": task["id"]}
    )
    assert r.status_code == 422 and "top-level item" in json.dumps(r.json())
    r = client.post("/api/tasks", json={"title": "x", "kind": "saga"})
    assert r.status_code == 422
    ini = client.post("/api/tasks", json={"title": "I", "kind": "initiative"}).json()
    r = client.patch(f"/api/tasks/{ini['id']}", json={"parent_id": task["id"]})
    assert r.status_code == 422 and "top-level item" in json.dumps(r.json())


def test_api_rollups_and_trails(client: TestClient) -> None:
    ini = client.post("/api/tasks", json={"title": "I", "kind": "initiative"}).json()
    kid = client.post("/api/tasks", json={"title": "K", "parent_id": ini["id"]}).json()
    client.post(f"/api/tasks/{kid['id']}/move", json={"status": "done"})
    r = client.get("/api/tasks/rollups").json()
    assert r[ini["id"]]["percent"] == 100 and r[ini["id"]]["done"] == 1
    assert kid["id"] not in r
    tr = client.get("/api/tasks/trails").json()
    assert tr[kid["id"]] == [{"id": ini["id"], "title": "I", "kind": "initiative"}]


def test_default_estimate_one_off_skips_containers(client: TestClient) -> None:
    client.put("/api/settings", json={"default_estimate_minutes": 30}) if False else None
    ini = client.post("/api/tasks", json={"title": "I", "kind": "initiative"}).json()
    assert ini["estimate_minutes"] is None
    assert client.get("/api/tasks/without-estimate").json() == {"count": 0}


# -- import --------------------------------------------------------------------------------------
def test_import_with_and_without_kind(tmp_path: Path) -> None:
    data = tmp_path / "data"
    assert main(["--data-dir", str(data), "migrate", "up", "--no-backup"]) == 0
    doc = {
        "format": "ppos-import",
        "version": 1,
        "source": "Jira",
        "tasks": [
            {"ref": "e1", "title": "Checkout redesign", "kind": "epic"},
            {"ref": "t1", "title": "Old file task"},
        ],
    }
    path = tmp_path / "a.json"
    path.write_text(json.dumps(doc), encoding="utf-8")
    assert main(["--data-dir", str(data), "import", str(path), "--apply"]) == 0
    c = build_container(Settings(local_data_dir=data))
    kinds = {t.title: t.kind for t in c.tasks.find(TaskQuery(limit=10))}
    assert kinds == {"Checkout redesign": TaskKind.EPIC, "Old file task": TaskKind.TASK}
    doc["tasks"][0]["kind"] = "saga"  # type: ignore[index]
    path.write_text(json.dumps(doc), encoding="utf-8")
    assert main(["--data-dir", str(data), "import", str(path)]) != 0  # a clear problem, not a crash


def test_demo_has_a_populated_roadmap(container: Container) -> None:
    from ppos.demo import seed_demo

    seed_demo(container)
    inits = container.tasks.find(TaskQuery(kinds=(TaskKind.INITIATIVE,)))
    assert len(inits) == 1
    r = container.tasks.rollups()
    assert r[inits[0].id].children == 2 and r[inits[0].id].total >= 8
    assert len(container.tasks.find(TaskQuery(kinds=(TaskKind.EPIC,)))) == 2
    assert len(container.tasks.find(TaskQuery(kinds=(TaskKind.STORY,)))) == 4


def test_api_roadmap_lists_the_forest_and_optionally_loose_tasks(client: TestClient) -> None:
    ini = client.post("/api/tasks", json={"title": "I", "kind": "initiative"}).json()
    kid = client.post(
        "/api/tasks", json={"title": "K", "parent_id": ini["id"], "position": 5}
    ).json()
    assert kid["position"] == 5
    loose = client.post("/api/tasks", json={"title": "Loose"}).json()
    done = client.post("/api/tasks", json={"title": "Old", "status": "done"}).json()
    ids = {t["id"] for t in client.get("/api/tasks/roadmap").json()}
    assert ids == {ini["id"], kid["id"]}
    ids = {t["id"] for t in client.get("/api/tasks/roadmap", params={"loose": True}).json()}
    assert ids == {ini["id"], kid["id"], loose["id"]} and done["id"] not in ids
