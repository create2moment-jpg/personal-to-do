"""The layouts document is kept with the workspace settings (so it is in backups and exports)."""

import json
import threading
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.application.settings import SettingsService
from ppos.bootstrap import Container, build_container
from ppos.domain.settings import WorkspaceSettings
from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError

JSON = {"Content-Type": "application/json"}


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
    r = client.patch("/api/settings", json={"layouts": many})
    assert r.status_code == 422
    assert "60" in r.json()["detail"]
    big = {"own": [{"id": "x", "blob": "y" * 700_000}]}
    assert client.patch("/api/settings", json={"layouts": big}).status_code == 422


def test_size_is_counted_in_utf8_bytes(client: TestClient) -> None:
    # 100,000 emoji are 400 kB of text, although JSON with \\u escapes would be 1.2 MB
    doc = {"own": [{"id": "x", "blob": "\U0001f600" * 100_000}]}
    assert client.patch("/api/settings", json={"layouts": doc}).status_code == 200


def test_a_save_based_on_an_older_document_is_refused(client: TestClient) -> None:
    rev = client.get("/api/settings").json()["layouts_rev"]
    a = {"own": [{"id": "a"}]}
    b = {"own": [{"id": "b"}]}
    first = client.patch("/api/settings", json={"layouts": a, "expected_layouts_rev": rev})
    assert first.status_code == 200
    assert first.json()["layouts_rev"] != rev
    late = client.patch("/api/settings", json={"layouts": b, "expected_layouts_rev": rev})
    assert late.status_code == 409
    assert client.get("/api/settings").json()["layouts"] == a
    again = {"layouts": b, "expected_layouts_rev": first.json()["layouts_rev"]}
    assert client.patch("/api/settings", json=again).status_code == 200


def test_the_revision_follows_the_layouts_only(client: TestClient) -> None:
    rev = client.get("/api/settings").json()["layouts_rev"]
    assert client.patch("/api/settings", json={"buffer_percent": 25}).json()["layouts_rev"] == rev


def test_a_refused_save_changes_nothing_else(client: TestClient) -> None:
    body = {"layouts": {"own": []}, "expected_layouts_rev": "old", "buffer_percent": 33}
    assert client.patch("/api/settings", json=body).status_code == 409
    assert client.get("/api/settings").json()["buffer_percent"] == 10


def test_saves_at_the_same_moment_keep_every_layout(container: Container) -> None:
    """Many windows: read, add one layout, save with the revision, retry on a conflict."""
    svc = container.settings_service

    def add(name: str) -> None:
        for _ in range(200):
            s = svc.get()
            rev = s.layouts_rev
            doc = {"own": [*s.layouts.get("own", []), {"id": name}]}
            try:
                svc.update({"layouts": doc}, expected_layouts_rev=rev)
                return
            except ConflictError:
                continue
        raise AssertionError("never saved")

    threads = [threading.Thread(target=add, args=(f"l{i}",)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert {x["id"] for x in svc.get().layouts["own"]} == {f"l{i}" for i in range(8)}


def test_two_changes_at_the_same_moment_do_not_undo_each_other(container: Container) -> None:
    svc = container.settings_service
    for i in range(1, 15):
        jobs: list[dict[str, Any]] = [
            {"buffer_percent": i},
            {"layouts": {"own": [{"id": f"n{i}"}]}},
        ]
        threads = [threading.Thread(target=svc.update, args=(j,)) for j in jobs]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        svc.reload()
        assert svc.get().buffer_percent == i
        assert svc.get().layouts == {"own": [{"id": f"n{i}"}]}


def test_after_a_conflict_the_real_revision_is_read(settings: Settings, clock: FixedClock) -> None:
    """Two servers on one data folder: the one with the old copy must not refuse for ever."""
    one = build_container(settings, clock).settings_service
    two = build_container(settings, clock).settings_service
    old = two.get().layouts_rev
    one.update({"layouts": {"own": [{"id": "a"}]}})
    with pytest.raises(ConflictError):
        two.update({"layouts": {"own": [{"id": "b"}]}}, expected_layouts_rev=old)
    assert two.get().layouts == {"own": [{"id": "a"}]}
    two.update({"layouts": {"own": []}}, expected_layouts_rev=two.get().layouts_rev)


def test_a_chosen_time_zone_stays_chosen_when_another_setting_is_saved_first(
    settings: Settings, clock: FixedClock
) -> None:
    zone = WorkspaceSettings().timezone  # the default one, chosen on purpose
    build_container(settings, clock).settings_service.update({"timezone": zone})
    # a fresh service that has read nothing yet
    after_restart = SettingsService(build_container(settings, clock).settings_service._uow)
    after_restart.update({"buffer_percent": 20})
    assert after_restart.timezone_confirmed()
    assert after_restart.detect_timezone("Asia/Tokyo").timezone == zone


def _nested(levels: int) -> str:
    return '{"layouts":{"own":[{"id":"a","x":' + "[" * levels + "]" * levels + "}]}}"


@pytest.mark.parametrize(
    "body",
    [
        '{"layouts":{"own":[{"id":"a","name":"abc\\ud83d"}]}}',
        '{"layouts":{"own":[{"id":"a","\\ud83d":1}]}}',
        '{"layouts":{"own":[{"id":"a","x":NaN}]}}',
        '{"layouts":{"own":[{"id":"a","x":1e999}]}}',
        '{"layouts":["\\ud83d"]}',
        _nested(100),
        _nested(3000),
        '{"timezone":"Europe/\\ud83d"}',
        '{"timezone":5,"work_start":"\\ud83d"}',
        '{"work_start":"\\ud83d"}',
        '{"work_end":"99:99"}',
        '{"workdays":["\\ud83d"]}',
        '{"buffer_percent":NaN}',
        '{"buffer_percent":"\\ud83d"}',
        '{"layouts":{},"expected_layouts_rev":["\\ud83d"]}',
    ],
)
def test_what_cannot_be_stored_is_refused_and_leaves_settings_readable(
    client: TestClient, body: str
) -> None:
    r = client.patch("/api/settings", content=body, headers=JSON)
    assert r.status_code == 422, r.text
    after = client.get("/api/settings")
    assert after.status_code == 200
    assert after.json()["layouts"] == {}


def test_detecting_a_broken_time_zone_is_refused(client: TestClient) -> None:
    r = client.post("/api/settings/detect-timezone", content='{"timezone":"\\ud83d"}', headers=JSON)
    assert r.status_code == 422
    assert client.get("/api/settings").status_code == 200


def test_text_in_every_script_is_kept_exactly(client: TestClient) -> None:
    doc = {"own": [{"id": "a", "name": "\U0001f600 Übersicht 予定"}]}
    client.patch("/api/settings", content=json.dumps({"layouts": doc}), headers=JSON)
    assert client.get("/api/settings").json()["layouts"] == doc
