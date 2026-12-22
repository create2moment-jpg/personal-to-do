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


def _archive(client: TestClient, q: str = "", **kw: object) -> dict:
    r = client.post("/api/scratch/archive/query", json={"q": q, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def _trash(client: TestClient, **params: object) -> dict:
    return client.get("/api/scratch/trash", params=params).json()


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
    arch = _archive(client)["items"]
    assert [p["id"] for p in arch] == [a["id"]] and "body" not in arch[0]
    assert arch[0]["preview"].startswith("kubectl")
    assert _archive(client, "ROLLOUT")["items"]
    assert _archive(client, "nope")["items"] == []
    assert _archive(client, "100%")["items"] == []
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
    assert [t["id"] for t in _trash(client)["items"]] == [pad["id"]]
    back = client.post(f"/api/scratch/{pad['id']}/restore")
    assert back.status_code == 200 and back.json()["body"] == "precious"
    assert client.post(f"/api/scratch/{pad['id']}/restore").status_code == 404
    client.delete(f"/api/scratch/{pad['id']}")
    # a retry of the create of a deleted pad does not quietly make it live again
    assert client.post("/api/scratch", json={"id": pad["id"], "body": "x"}).status_code == 409
    clock.advance(days=400)  # no age ever removes anything
    container.scratch.archive_stale()
    assert [t["id"] for t in _trash(client)["items"]] == [pad["id"]]
    assert client.get(f"/api/scratch/{pad['id']}").status_code == 404
    assert client.post(f"/api/scratch/{pad['id']}/restore").json()["body"] == "precious"


def test_delete_forever_and_empty_only_when_asked(client: TestClient) -> None:
    a = _make(client, body="a")
    b = _make(client, body="b")
    for p in (a, b):
        client.delete(f"/api/scratch/{p['id']}")
    assert client.delete(f"/api/scratch/trash/{a['id']}").status_code == 204
    assert client.delete(f"/api/scratch/trash/{a['id']}").status_code == 404
    assert [t["id"] for t in _trash(client)["items"]] == [b["id"]]
    shown = _trash(client)
    assert shown["total"] == 1
    got = client.delete(
        "/api/scratch/trash", params={"until": shown["snapshot"], "expect": shown["total"]}
    )
    assert got.json() == {"removed": 1, "skipped": 0}
    assert _trash(client)["items"] == []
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
    arch = _archive(client)["items"]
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


def test_archive_pages_beyond_200_and_counts(client: TestClient) -> None:
    for i in range(230):
        pad = _make(client, body=f"n{i}")
        client.post(f"/api/scratch/{pad['id']}/archive")
    first = _archive(client, limit=200)
    assert len(first["items"]) == 200 and first["total"] == 230
    last = first["items"][-1]
    cursor = {"after_at": last["archived_at"], "after_id": last["id"]}
    # a row already shown goes away meanwhile: the next page still starts where this one ended
    gone = first["items"][0]  # any of them: all have the same time, so their random ids decide
    client.post(f"/api/scratch/{gone['id']}/unarchive")
    rest = _archive(client, limit=200, **cursor)
    assert len(rest["items"]) == 30 and rest["total"] == 229
    ids = {p["id"] for p in first["items"]} | {p["id"] for p in rest["items"]}
    assert len(ids) == 230
    back = client.get(f"/api/scratch/{gone['id']}").json()["body"]
    found = {"n22", *(f"n{i}" for i in range(220, 230))} - {back}
    assert _archive(client, "n22", limit=5)["total"] == len(found)


def test_search_ignores_case_in_every_script_and_stays_out_of_the_url(client: TestClient) -> None:
    pad = _make(client, title="Straße", body="Über den Wolken ÅNGSTRÖM")
    client.post(f"/api/scratch/{pad['id']}/archive")
    for q in ("über", "ÜBER", "ångström", "straße"):
        assert [p["id"] for p in _archive(client, q)["items"]] == [pad["id"]], q
    # the words are sent in the body of a POST, so an access log never sees them
    assert client.get("/api/scratch/archive/query", params={"q": "über"}).status_code == 405


def test_empty_trash_names_what_was_shown(client: TestClient, clock: FixedClock) -> None:
    a = _make(client, body="a")
    client.delete(f"/api/scratch/{a['id']}")
    shown = _trash(client)
    clock.advance(seconds=5)
    b = _make(client, body="b")
    client.delete(f"/api/scratch/{b['id']}")  # deleted after the list was made
    wrong = client.delete("/api/scratch/trash", params={"until": shown["snapshot"], "expect": 3})
    assert wrong.status_code == 409
    assert _trash(client)["total"] == 2  # nothing was touched
    ok = client.delete(
        "/api/scratch/trash", params={"until": shown["snapshot"], "expect": shown["total"]}
    )
    assert ok.json() == {"removed": 1, "skipped": 1}
    assert [t["id"] for t in _trash(client)["items"]] == [b["id"]]


def test_delete_forever_refuses_a_pad_deleted_again_since(
    client: TestClient, clock: FixedClock
) -> None:
    a = _make(client, body="a")
    client.delete(f"/api/scratch/{a['id']}")
    seen = _trash(client)["items"][0]["deleted_at"]
    clock.advance(seconds=5)
    client.post(f"/api/scratch/{a['id']}/restore")
    client.delete(f"/api/scratch/{a['id']}")
    refused = client.delete(f"/api/scratch/trash/{a['id']}", params={"deleted_at": seen})
    assert refused.status_code == 409 and _trash(client)["total"] == 1


def test_trash_pages(client: TestClient) -> None:
    for i in range(7):
        client.delete(f"/api/scratch/{_make(client, body=str(i))['id']}")
    first = _trash(client, limit=3)
    last = first["items"][-1]
    client.post(f"/api/scratch/{first['items'][0]['id']}/restore")
    page = _trash(client, limit=3, after_at=last["deleted_at"], after_id=last["id"])
    seen = {p["id"] for p in first["items"]}
    assert len(page["items"]) == 3 and page["total"] == 6
    assert not seen & {p["id"] for p in page["items"]}
    rest = _trash(
        client,
        limit=3,
        after_at=page["items"][-1]["deleted_at"],
        after_id=page["items"][-1]["id"],
    )
    assert len(rest["items"]) == 1


def test_ids_are_plain_and_positions_finite(client: TestClient) -> None:
    for bad in ("a/b", "a b", "a.b", "trash", "Archive", "state", "é", "x" * 81):
        assert client.post("/api/scratch", json={"id": bad, "body": "x"}).status_code == 422, bad
    assert client.post("/api/scratch", json={"id": "ok_id-1", "body": "x"}).status_code == 201
    raw = '{"id":"nan1","body":"x","position":NaN}'
    r = client.post("/api/scratch", content=raw, headers={"Content-Type": "application/json"})
    assert r.status_code == 422
    huge = '{"id":"big1","body":"x","position":1e999}'
    big = client.post("/api/scratch", content=huge, headers={"Content-Type": "application/json"})
    assert big.status_code == 422
