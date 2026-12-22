"""The layouts document is kept with the workspace settings (so it is in backups and exports)."""

from fastapi.testclient import TestClient


def test_layouts_round_trip_and_survive_other_changes(client: TestClient) -> None:
    assert client.get("/api/settings").json()["layouts"] == {}
    doc = {"schema": 1, "own": [{"id": "mine", "name": "Mine", "schema": 1}], "defaultId": "mine"}
    assert client.patch("/api/settings", json={"layouts": doc}).json()["layouts"] == doc
    client.patch("/api/settings", json={"buffer_percent": 20})
    assert client.get("/api/settings").json()["layouts"] == doc


def test_layouts_can_be_cleared(client: TestClient) -> None:
    client.patch("/api/settings", json={"layouts": {"own": []}})
    assert client.patch("/api/settings", json={"layouts": {}}).json()["layouts"] == {}


def test_too_many_or_too_large_layouts_are_refused(client: TestClient) -> None:
    many = {"own": [{"id": str(i)} for i in range(61)]}
    assert client.patch("/api/settings", json={"layouts": many}).status_code == 422
    big = {"own": [{"id": "x", "blob": "y" * 700_000}]}
    assert client.patch("/api/settings", json={"layouts": big}).status_code == 422
