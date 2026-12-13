"""A task made in the app gets the default estimate; imports, demos and explicit values do not."""

from fastapi.testclient import TestClient

from ppos.bootstrap import Container


def test_new_task_from_the_api_gets_the_default(client: TestClient) -> None:
    made = client.post("/api/tasks", json={"title": "Plain"}).json()
    assert made["estimate_minutes"] == 30


def test_explicit_estimate_and_explicit_none_win(client: TestClient) -> None:
    assert (
        client.post("/api/tasks", json={"title": "A", "estimate_minutes": 45}).json()[
            "estimate_minutes"
        ]
        == 45
    )
    assert (
        client.post("/api/tasks", json={"title": "B", "estimate_minutes": None}).json()[
            "estimate_minutes"
        ]
        is None
    )


def test_default_can_be_changed_or_switched_off(client: TestClient) -> None:
    client.patch("/api/settings", json={"default_estimate_minutes": 60})
    assert client.post("/api/tasks", json={"title": "C"}).json()["estimate_minutes"] == 60
    client.patch("/api/settings", json={"default_estimate_minutes": 0})
    assert client.post("/api/tasks", json={"title": "D"}).json()["estimate_minutes"] is None


def test_capture_uses_the_default_unless_typed(client: TestClient) -> None:
    plain = client.post("/api/capture", json={"text": "Write the note"}).json()
    typed = client.post("/api/capture", json={"text": "Write the doc ~45m"}).json()
    assert plain["task"]["estimate_minutes"] == 30
    assert typed["task"]["estimate_minutes"] == 45


def test_the_service_layer_is_untouched_so_imports_stay_as_the_source_said(
    container: Container,
) -> None:
    assert container.tasks.create("Imported").estimate_minutes is None


def test_one_off_gives_the_default_to_open_tasks_and_can_be_undone(client: TestClient) -> None:
    client.patch("/api/settings", json={"default_estimate_minutes": 0})
    a = client.post("/api/tasks", json={"title": "No estimate"}).json()["id"]
    b = client.post("/api/tasks", json={"title": "Has one", "estimate_minutes": 20}).json()["id"]
    client.patch("/api/settings", json={"default_estimate_minutes": 30})
    assert client.get("/api/tasks/without-estimate").json() == {"count": 1}
    done = client.post("/api/tasks/default-estimate").json()
    assert done["ids"] == [a] and done["minutes"] == 30
    assert client.get(f"/api/tasks/{a}").json()["estimate_minutes"] == 30
    assert client.get(f"/api/tasks/{b}").json()["estimate_minutes"] == 20
    undo = {"minutes": done["minutes"], "items": done["items"] + [{"id": b, "stamp": "x"}]}
    assert client.post("/api/tasks/default-estimate/undo", json=undo).json() == {"restored": 1}
    assert client.get(f"/api/tasks/{a}").json()["estimate_minutes"] is None
    assert client.get(f"/api/tasks/{b}").json()["estimate_minutes"] == 20


def test_undo_ignores_a_task_changed_since_and_a_changed_setting(client: TestClient) -> None:
    client.patch("/api/settings", json={"default_estimate_minutes": 0})
    a = client.post("/api/tasks", json={"title": "A"}).json()["id"]
    b = client.post("/api/tasks", json={"title": "B"}).json()["id"]
    client.patch("/api/settings", json={"default_estimate_minutes": 30})
    done = client.post("/api/tasks/default-estimate").json()
    client.patch(f"/api/tasks/{a}", json={"estimate_minutes": 45})  # changed since
    client.patch("/api/settings", json={"default_estimate_minutes": 60})  # the setting moved on
    undo = client.post(
        "/api/tasks/default-estimate/undo", json={"minutes": 30, "items": done["items"]}
    )
    assert undo.json() == {"restored": 1}
    assert client.get(f"/api/tasks/{b}").json()["estimate_minutes"] is None
    assert client.get(f"/api/tasks/{a}").json()["estimate_minutes"] == 45


def test_subtasks_and_parents_keep_the_capacity_rule(client: TestClient) -> None:
    parent = client.post("/api/tasks", json={"title": "Parent", "estimate_minutes": None}).json()
    sub = client.post("/api/tasks", json={"title": "Sub", "parent_id": parent["id"]}).json()
    assert sub["estimate_minutes"] is None  # a subtask made by the user is not given the default
    client.patch("/api/settings", json={"default_estimate_minutes": 0})
    p2 = client.post("/api/tasks", json={"title": "P2"}).json()["id"]
    client.post("/api/tasks", json={"title": "S2", "parent_id": p2})
    client.post("/api/tasks", json={"title": "Plain"})
    client.patch("/api/settings", json={"default_estimate_minutes": 30})
    ids = client.post("/api/tasks/default-estimate").json()["ids"]
    assert p2 not in ids and parent["id"] not in ids and len(ids) == 1  # only "Plain"


def test_step_setting_is_validated(client: TestClient) -> None:
    assert client.patch("/api/settings", json={"estimate_step_minutes": 10}).status_code == 200
    assert client.patch("/api/settings", json={"estimate_step_minutes": 7}).status_code == 422


def test_goal_tasks_get_the_default(client: TestClient) -> None:
    goal = client.post("/api/goals", json={"title": "G", "horizon": "quarter"}).json()
    t = client.post(f"/api/goals/{goal['id']}/tasks", json={"title": "Step"}).json()
    assert t["estimate_minutes"] == 30
