"""The owner's own keyboard shortcuts are kept with the workspace settings (B-159)."""

from __future__ import annotations

from fastapi.testclient import TestClient


def keys(client: TestClient) -> dict[str, str]:
    return client.get("/api/settings").json()["shortcuts"]


def test_only_what_changed_is_sent_and_two_windows_keep_each_others_keys(
    client: TestClient,
) -> None:
    assert keys(client) == {}
    client.patch("/api/settings", json={"shortcut_changes": {"app.capture": "q"}})
    # a second window that never saw the first change
    answer = client.patch("/api/settings", json={"shortcut_changes": {"app.help": ""}})
    assert answer.json()["shortcuts"] == {"app.capture": "q", "app.help": ""}
    client.patch("/api/settings", json={"shortcut_changes": {"app.capture": None}})
    assert keys(client) == {"app.help": ""}
    # another setting leaves them alone, and an empty map puts every key back
    client.patch("/api/settings", json={"buffer_percent": 20})
    assert keys(client) == {"app.help": ""}
    client.patch("/api/settings", json={"shortcuts": {}})
    assert keys(client) == {}


def test_an_unknown_id_is_kept_and_too_long_an_entry_is_dropped(client: TestClient) -> None:
    changes = {"later.action": "g 1", "app.capture": "x" * 61}
    client.patch("/api/settings", json={"shortcut_changes": changes})
    assert keys(client) == {"later.action": "g 1"}
    assert client.patch("/api/settings", json={"shortcuts": {"a": 1}}).status_code == 422
