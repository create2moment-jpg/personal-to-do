"""Scratchpad: exact text, revisions, archive / delete with undo, 30-day rules, export."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.backup import export_json
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock

NASTY = (
    "cd /srv/app \\\n\t&& docker compose up -d   \n\n\n"
    "  indented\ttab\t\ttabs  \r\nwindows line\r\nlast line without newline  "
    "\nÄöü ✓ 日本語 😀 “quotes” – dash\u00a0nbsp\n"
)


def _make(client: TestClient, **kw: object) -> dict:
    r = client.post("/api/scratch", json=kw)
    assert r.status_code in (200, 201), r.text
    return r.json()


def test_text_round_trips_byte_for_byte(client: TestClient) -> None:
    pad = _make(client, body=NASTY)
    assert pad["body"] == NASTY
    assert client.get(f"/api/scratch/{pad['id']}").json()["body"] == NASTY
    r = client.patch(
        f"/api/scratch/{pad['id']}", json={"body": NASTY + NASTY, "expected_rev": pad["rev"]}
    )
    assert r.json()["body"] == NASTY + NASTY
    listed = client.get("/api/scratch").json()
    assert listed[0]["body"] == NASTY + NASTY


def test_create_with_client_id_is_idempotent(client: TestClient) -> None:
    a = client.post("/api/scratch", json={"id": "pad-offline-1", "body": "one"})
    b = client.post("/api/scratch", json={"id": "pad-offline-1", "body": "one"})
    assert (a.status_code, b.status_code) == (201, 200)
    assert a.json() == b.json()
    assert len(client.get("/api/scratch").json()) == 1


def test_a_stale_save_gets_409_with_the_current_pad(client: TestClient) -> None:
    pad = _make(client, body="a")
    ok = client.patch(f"/api/scratch/{pad['id']}", json={"body": "b", "expected_rev": 1})
    assert ok.status_code == 200 and ok.json()["rev"] == 2
    stale = client.patch(f"/api/scratch/{pad['id']}", json={"body": "c", "expected_rev": 1})
    assert stale.status_code == 409
    assert stale.json()["current"]["body"] == "b" and stale.json()["current"]["rev"] == 2
    assert client.get(f"/api/scratch/{pad['id']}").json()["body"] == "b"  # nothing overwritten
    no_rev = client.patch(f"/api/scratch/{pad['id']}", json={"body": "c"})
    assert no_rev.status_code == 422


def test_saving_the_same_text_keeps_the_revision(client: TestClient) -> None:
    pad = _make(client, body="same")
    r = client.patch(f"/api/scratch/{pad['id']}", json={"body": "same", "expected_rev": 1})
    assert r.json()["rev"] == 1


def test_body_limit_is_1_mb_with_a_clear_message(client: TestClient) -> None:
    pad = _make(client, body="x")
    edge = "é" * 524_288  # exactly 1 MB in UTF-8
    assert (
        client.patch(
            f"/api/scratch/{pad['id']}", json={"body": edge, "expected_rev": 1}
        ).status_code
        == 200
    )
    r = client.patch(f"/api/scratch/{pad['id']}", json={"body": edge + "é", "expected_rev": 2})
    assert r.status_code == 422 and "1 MB" in r.json()["detail"]
    assert client.post("/api/scratch", json={"body": "y" * 1_048_577}).status_code == 422


def test_position_title_and_order(client: TestClient) -> None:
    a = _make(client, body="a")
    b = _make(client, body="b")
    assert [p["id"] for p in client.get("/api/scratch").json()] == [a["id"], b["id"]]
    r = client.patch(f"/api/scratch/{b['id']}", json={"position": a["position"] - 1})
    assert r.status_code == 200 and r.json()["rev"] == b["rev"]  # moving does not need a revision
    assert [p["id"] for p in client.get("/api/scratch").json()] == [b["id"], a["id"]]
    t = client.patch(f"/api/scratch/{a['id']}", json={"title": "  My   name ", "expected_rev": 1})
    assert t.json()["title"] == "My name"


def test_archive_restore_and_search(client: TestClient) -> None:
    a = _make(client, title="deploy", body="kubectl rollout status")
    _make(client, body="other")
    r = client.post(f"/api/scratch/{a['id']}/archive")
    assert r.json()["archived_at"] and r.json()["rev"] == 2
    assert [p["id"] for p in client.get("/api/scratch").json()] != [a["id"]]
    arch = client.get("/api/scratch", params={"state": "archived"}).json()
    assert [p["id"] for p in arch] == [a["id"]] and "body" not in arch[0]
    assert arch[0]["preview"].startswith("kubectl")
    assert client.get("/api/scratch", params={"state": "archived", "q": "ROLLOUT"}).json()
    assert client.get("/api/scratch", params={"state": "archived", "q": "nope"}).json() == []
    assert client.get("/api/scratch", params={"state": "archived", "q": "100%"}).json() == []
    back = client.post(f"/api/scratch/{a['id']}/unarchive").json()
    assert back["archived_at"] is None and back["body"] == "kubectl rollout status"
    assert a["id"] in [p["id"] for p in client.get("/api/scratch").json()]


def test_delete_with_undo_and_nothing_removed_automatically(
    client: TestClient, container: Container, clock: FixedClock
) -> None:
    pad = _make(client, body="precious")
    assert client.delete(f"/api/scratch/{pad['id']}").status_code == 204
    assert client.get(f"/api/scratch/{pad['id']}").status_code == 404
    assert client.get("/api/scratch").json() == []
    assert [t["id"] for t in client.get("/api/scratch/trash").json()] == [pad["id"]]
    back = client.post(f"/api/scratch/{pad['id']}/restore")
    assert back.status_code == 200 and back.json()["body"] == "precious"
    assert client.post(f"/api/scratch/{pad['id']}/restore").status_code == 404
    client.delete(f"/api/scratch/{pad['id']}")
    # a retry of the create of a deleted pad does not quietly make it live again
    assert client.post("/api/scratch", json={"id": pad["id"], "body": "x"}).status_code == 409
    clock.advance(days=400)  # no age ever removes anything
    container.scratch.archive_stale()
    assert [t["id"] for t in client.get("/api/scratch/trash").json()] == [pad["id"]]
    assert client.get(f"/api/scratch/{pad['id']}").status_code == 404
    assert client.post(f"/api/scratch/{pad['id']}/restore").json()["body"] == "precious"


def test_delete_forever_and_empty_only_when_asked(client: TestClient) -> None:
    a = _make(client, body="a")
    b = _make(client, body="b")
    for p in (a, b):
        client.delete(f"/api/scratch/{p['id']}")
    assert client.delete(f"/api/scratch/trash/{a['id']}").status_code == 204
    assert client.delete(f"/api/scratch/trash/{a['id']}").status_code == 404
    assert [t["id"] for t in client.get("/api/scratch/trash").json()] == [b["id"]]
    assert client.delete("/api/scratch/trash").json() == {"removed": 1}
    assert client.get("/api/scratch/trash").json() == []
    live = _make(client, body="live")
    assert client.delete(f"/api/scratch/trash/{live['id']}").status_code == 404  # only deleted pads


def test_untouched_pads_are_archived_after_30_days_never_deleted(
    client: TestClient, container: Container, clock: FixedClock
) -> None:
    keep = _make(client, body="kept text")
    empty = _make(client, body="")
    spaces = _make(client, body=" \n\t")
    clock.advance(days=29)
    fresh = _make(client, body="fresh")
    client.patch(
        f"/api/scratch/{keep['id']}", json={"body": "kept text!", "expected_rev": 1}
    )  # touched
    clock.advance(days=2)  # keep: 2 days, empty: 31 days, fresh: 2 days
    assert [p["id"] for p in client.get("/api/scratch").json()] == [keep["id"], fresh["id"]]
    clock.advance(days=30)
    open_now = client.get("/api/scratch").json()
    assert open_now == []
    arch = client.get("/api/scratch", params={"state": "archived"}).json()
    assert {p["id"] for p in arch} == {
        keep["id"],
        fresh["id"],
        spaces["id"],
    }  # archived, text intact
    assert (
        client.get(f"/api/scratch/{empty['id']}").status_code == 404
    )  # a pad that never held text just goes
    assert client.get(f"/api/scratch/{keep['id']}").json()["body"] == "kept text!"
    # opening one again counts as touching it
    client.post(f"/api/scratch/{keep['id']}/unarchive")
    assert [p["id"] for p in client.get("/api/scratch").json()] == [keep["id"]]


def test_editing_an_archived_pad_brings_it_back(client: TestClient) -> None:
    pad = _make(client, body="a")
    client.post(f"/api/scratch/{pad['id']}/archive")
    r = client.patch(f"/api/scratch/{pad['id']}", json={"body": "ab", "expected_rev": 2})
    assert r.json()["archived_at"] is None


def test_pads_are_in_the_export_and_not_in_search(settings: Settings, container: Container) -> None:
    pad, _ = container.scratch.create(None, "t", "zebra-secret-word")
    path = export_json(settings, settings.local_data_dir / "exports" / "e.json")
    data = json.loads(path.read_text(encoding="utf-8"))
    rows = data["tables"]["scratch_pads"]
    assert [r["body"] for r in rows] == ["zebra-secret-word"] and rows[0]["id"] == pad.id
    assert container.search("zebra-secret-word") == []


def test_migration_reverses(tmp_path: Path) -> None:
    conn = connect(tmp_path / "m.db")
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    mine = next(m for m in migrations if m.name.endswith("scratch_pads"))
    mig.upgrade(conn, migrations)
    assert conn.execute("SELECT count(*) FROM scratch_pads").fetchone()[0] == 0
    newer = len([m for m in migrations if m.version >= mine.version])
    mig.downgrade(conn, migrations, steps=newer)
    assert not conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'scratch_pads'").fetchone()
    mig.upgrade(conn, migrations)
    assert conn.execute("SELECT count(*) FROM scratch_pads").fetchone()[0] == 0


def test_a_save_can_name_the_exact_version_it_is_based_on(
    client: TestClient, clock: FixedClock
) -> None:
    """After a restore a revision number can repeat for other text: the stamp tells."""
    pad = _make(client, body="one")
    clock.advance(seconds=5)
    ok = client.patch(
        f"/api/scratch/{pad['id']}",
        json={"body": "two", "expected_rev": 1, "expected_stamp": pad["updated_at"]},
    )
    assert ok.status_code == 200
    clock.advance(seconds=5)  # (the test clock stands still unless moved)
    wrong = client.patch(
        f"/api/scratch/{pad['id']}",
        json={"body": "three", "expected_rev": 2, "expected_stamp": pad["updated_at"]},
    )
    assert wrong.status_code == 409 and wrong.json()["current"]["body"] == "two"


def test_archive_and_unarchive_refuse_a_stale_revision(client: TestClient) -> None:
    pad = _make(client, body="one")
    client.patch(f"/api/scratch/{pad['id']}", json={"body": "two", "expected_rev": 1})
    stale = client.post(f"/api/scratch/{pad['id']}/archive", json={"expected_rev": 1})
    assert stale.status_code == 409 and stale.json()["current"]["body"] == "two"
    assert client.get(f"/api/scratch/{pad['id']}").json()["archived_at"] is None
    fine = client.post(f"/api/scratch/{pad['id']}/archive", json={"expected_rev": 2})
    assert fine.status_code == 200
    stale_open = client.post(f"/api/scratch/{pad['id']}/unarchive", json={"expected_rev": 1})
    assert stale_open.status_code == 409
    assert (
        client.post(f"/api/scratch/{pad['id']}/unarchive").status_code == 200
    )  # no revision: still fine


def test_state_tells_open_archived_deleted_or_missing(client: TestClient) -> None:
    pad = _make(client, body="x")
    assert client.get(f"/api/scratch/{pad['id']}/state").json()["state"] == "open"
    client.post(f"/api/scratch/{pad['id']}/archive")
    assert client.get(f"/api/scratch/{pad['id']}/state").json()["state"] == "archived"
    client.delete(f"/api/scratch/{pad['id']}")
    assert client.get(f"/api/scratch/{pad['id']}/state").json()["state"] == "deleted"
    assert client.get("/api/scratch/nope/state").json()["state"] == "missing"
    again = client.get(f"/api/scratch/{pad['id']}/state").json()
    assert again["rev"] >= 1 and again["updated_at"]


def test_state_stamp_names_the_same_moment_as_the_list(client: TestClient) -> None:
    """The list and /state may spell a stamp differently (Z or +00:00): clients compare instants."""
    from datetime import datetime

    pad = _make(client, title="t", body="b")
    listed = next(p for p in client.get("/api/scratch").json() if p["id"] == pad["id"])
    where = client.get(f"/api/scratch/{pad['id']}/state").json()
    assert where["rev"] == listed["rev"]
    assert datetime.fromisoformat(where["updated_at"]) == datetime.fromisoformat(
        listed["updated_at"].replace("Z", "+00:00")
    )
    assert client.get("/api/scratch/nothing-here/state").json() == {
        "state": "missing",
        "rev": 0,
        "updated_at": None,
    }
