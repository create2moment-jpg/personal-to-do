"""Deleted boards wait in the trash until deleted for good (restore, purge, pictures, locks)."""

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.backup import export_json
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock
from ppos.shared.errors import LockedError, NotFoundError
from tests.integration.test_boards import PNG

PW = "correct horse"


def _board_with_image(c: Container, title: str = "Plan") -> tuple[str, str]:
    b = c.boards.create(title)
    name = c.boards.save_image(b.id, PNG)
    c.boards.apply_changes(
        b.id,
        [
            {"id": "s1", "kind": "sticky", "text": "Zebra migration", "x": 1, "y": 2},
            {"id": "s2", "kind": "sticky", "text": "Second", "x": 3, "y": 4},
            {"id": "a1", "kind": "connector", "from_id": "s1", "to_id": "s2"},
            {"id": "img", "kind": "image", "text": name, "w": 100, "h": 80},
        ],
        [],
    )
    return b.id, name


def _purge(c: Container, *ids: str) -> tuple[list[str], list[str]]:
    """Delete for good exactly what the trash list shows now."""
    shown = {b.id: b.deleted_at for b, _ in c.boards.trashed()}
    return c.boards.purge_deleted([(i, shown[i]) for i in ids])


def _file_ok(client: TestClient, name: str) -> bool:
    return client.get(f"/api/boards/files/{name}").status_code == 200


def test_delete_hides_everywhere_and_restore_brings_everything_back(
    client: TestClient,
) -> None:
    bid = client.post("/api/boards", json={"title": "Roadmap"}).json()["id"]
    name = client.post(f"/api/boards/{bid}/images", content=PNG).json()["name"]
    client.post(
        f"/api/boards/{bid}/changes",
        json={
            "upserts": [
                {"id": "s1", "kind": "sticky", "text": "Zebra migration"},
                {"id": "s2", "kind": "sticky", "text": "Other"},
                {"id": "a1", "kind": "connector", "from_id": "s1", "to_id": "s2"},
                {"id": "c1", "kind": "comment", "to_id": "s1", "text": "why?", "w": 24, "h": 24},
                {"id": "img", "kind": "image", "text": name, "w": 50, "h": 50},
            ]
        },
    )
    assert client.get("/api/search", params={"q": "zebra"}).json()
    assert client.delete(f"/api/boards/{bid}").status_code == 204

    assert client.get("/api/boards").json() == []
    assert client.get(f"/api/boards/{bid}").status_code == 404
    assert client.get(f"/api/boards/{bid}/revision").status_code == 404
    assert client.patch(f"/api/boards/{bid}", json={"title": "x"}).status_code == 404
    assert client.post(f"/api/boards/{bid}/images", content=PNG).status_code == 404
    assert client.delete(f"/api/boards/{bid}").status_code == 404
    assert client.get("/api/search", params={"q": "zebra"}).json() == []
    assert client.get("/api/search", params={"q": "roadmap"}).json() == []
    assert _file_ok(client, name)  # pictures stay on disk
    listed = client.get("/api/boards/trash").json()
    assert [(t["id"], t["title"], t["item_count"]) for t in listed] == [(bid, "Roadmap", 5)]
    assert listed[0]["deleted_at"]

    back = client.post(f"/api/boards/trash/{bid}/restore")
    assert back.status_code == 200 and back.json()["title"] == "Roadmap"
    assert client.get("/api/boards/trash").json() == []
    got = client.get(f"/api/boards/{bid}").json()
    assert {i["id"] for i in got["items"]} == {"s1", "s2", "a1", "c1", "img"}
    assert client.get("/api/search", params={"q": "zebra"}).json()
    assert (
        client.post(f"/api/boards/trash/{bid}/restore").status_code == 200
    )  # already back: same board


def test_trashed_board_cannot_be_saved_to_and_stays_trashed(client: TestClient) -> None:
    bid = client.post("/api/boards", json={"title": "Gone"}).json()["id"]
    client.post(f"/api/boards/{bid}/changes", json={"upserts": [{"id": "s", "kind": "sticky"}]})
    client.delete(f"/api/boards/{bid}")
    r = client.post(
        f"/api/boards/{bid}/changes",
        json={"upserts": [{"id": "s", "kind": "sticky", "text": "late edit"}], "deletes": []},
    )
    assert r.status_code == 404  # the browser keeps the edit and offers to bring the board back
    assert client.get("/api/boards").json() == []  # nothing resurrected it
    client.post(f"/api/boards/trash/{bid}/restore")
    items = client.get(f"/api/boards/{bid}").json()["items"]
    assert [i["text"] for i in items] == [""]  # the refused save changed nothing


def test_restore_gives_a_new_title_when_taken(client: TestClient) -> None:
    a = client.post("/api/boards", json={"title": "Ideas"}).json()["id"]
    client.delete(f"/api/boards/{a}")
    client.post("/api/boards", json={"title": "ideas"})
    back = client.post(f"/api/boards/trash/{a}/restore").json()
    assert back["title"] == "Ideas (restored)"
    assert len(client.get("/api/boards").json()) == 2


def test_nothing_is_purged_by_age_and_delete_for_good_keeps_shared_pictures(
    container: Container, clock: FixedClock
) -> None:
    c = container
    b1, name = _board_with_image(c, "One")
    b2 = c.boards.create("Two")
    c.boards.apply_changes(b2.id, [{"id": "i", "kind": "image", "text": name, "w": 9, "h": 9}], [])
    solo = c.boards.create("Solo")
    solo_name = c.boards.save_image(solo.id, PNG + b"\x00")  # other bytes, other file
    c.boards.apply_changes(
        solo.id, [{"id": "i", "kind": "image", "text": solo_name, "w": 9, "h": 9}], []
    )
    c.boards.delete(b1)
    c.boards.delete(solo.id)
    clock.advance(days=400)
    c.boards.delete(c.boards.create("Later").id)  # a delete a year later purges nothing
    c.boards.sweep_images()
    assert len(c.boards.trashed()) == 3
    assert _purge(c, b1, solo.id) == ([b1, solo.id], [])
    assert [b.title for b, _ in c.boards.trashed()] == ["Later"]
    with pytest.raises(NotFoundError):
        c.boards.restore_deleted(b1)
    clock.advance(days=8)
    c.boards.sweep_images()
    assert _read_image(c, name) == PNG  # still used by Two
    with pytest.raises(NotFoundError):
        c.boards.image(solo_name)  # only the purged board used it: removed after the grace period


def _read_image(c: Container, name: str) -> bytes:
    return c.boards.image(name)[0]


def test_pictures_of_a_purged_board_wait_and_survive_when_a_live_board_needs_them(
    container: Container, clock: FixedClock
) -> None:
    c = container
    a, name = _board_with_image(c, "A")
    c.boards.delete(a)
    b = c.boards.create("B")
    c.boards.save_image(b.id, PNG)  # the upload was answered, the item is not saved yet
    _purge(c, a)
    assert _read_image(c, name) == PNG  # not removed on purge
    c.boards.apply_changes(b.id, [{"id": "j", "kind": "image", "text": name, "w": 9, "h": 9}], [])
    clock.advance(days=8)
    assert c.boards.sweep_images() == 0
    assert _read_image(c, name) == PNG

    # unused after the grace period it is removed; an upload in between restarts the clock
    c.boards.delete(b.id)
    _purge(c, b.id)
    clock.advance(days=6)
    c.boards.save_image(c.boards.create("C").id, PNG)  # the same picture uploaded again
    clock.advance(days=3)
    assert c.boards.sweep_images() == 0  # 3 days since the upload, not 9 since the purge
    clock.advance(days=5)
    assert c.boards.sweep_images() == 1
    with pytest.raises(NotFoundError):
        c.boards.image(name)


def test_delete_for_good_only_takes_the_boards_as_shown(
    container: Container, clock: FixedClock
) -> None:
    c = container
    shown_a = c.boards.create("A")
    c.boards.delete(shown_a.id)
    stamp = c.boards.trashed()[0][0].deleted_at
    assert stamp is not None
    c.boards.restore_deleted(shown_a.id)  # restored elsewhere, edited, deleted again
    clock.advance(minutes=5)
    c.boards.apply_changes(shown_a.id, [{"id": "n", "kind": "sticky", "text": "written after"}], [])
    c.boards.delete(shown_a.id)
    never = c.boards.create("Never shown")
    c.boards.delete(never.id)
    purged, skipped = c.boards.purge_deleted([(shown_a.id, stamp)])
    assert (purged, skipped) == ([], [shown_a.id])  # a newer deletion of the same board
    assert {b.title for b, _ in c.boards.trashed()} == {"A", "Never shown"}
    live = c.boards.create("Live")
    assert c.boards.purge_deleted([(live.id, stamp)]) == ([], [live.id])  # never a live board
    assert c.boards.get(live.id).board.title == "Live"


def test_delete_for_good_api_answers_purged_and_skipped(
    client: TestClient, clock: FixedClock
) -> None:
    a = client.post("/api/boards", json={"title": "A"}).json()["id"]
    client.delete(f"/api/boards/{a}")
    shown = client.get("/api/boards/trash").json()
    client.post(f"/api/boards/trash/{a}/restore")
    clock.advance(minutes=5)
    client.delete(f"/api/boards/{a}")  # deleted again after the list was shown
    r = client.post(
        "/api/boards/trash/purge",
        json={"boards": [{"id": a, "deleted_at": shown[0]["deleted_at"]}]},
    )
    assert r.json() == {"purged": [], "skipped": [a]}
    now = client.get("/api/boards/trash").json()
    r = client.post(
        "/api/boards/trash/purge", json={"boards": [{"id": a, "deleted_at": now[0]["deleted_at"]}]}
    )
    assert r.json() == {"purged": [a], "skipped": []}
    assert client.get("/api/boards/trash").json() == []


def test_restore_is_idempotent_and_unknown_boards_are_404(client: TestClient) -> None:
    a = client.post("/api/boards", json={"title": "A"}).json()["id"]
    client.delete(f"/api/boards/{a}")
    assert client.post(f"/api/boards/trash/{a}/restore").status_code == 200
    again = client.post(f"/api/boards/trash/{a}/restore")  # a late Undo
    assert again.status_code == 200 and again.json()["id"] == a
    assert client.post("/api/boards/trash/nope/restore").status_code == 404


def test_restored_titles_get_a_number_when_the_name_is_taken_again(container: Container) -> None:
    c = container
    ids = []
    for _ in range(2):
        x = c.boards.create("T")
        c.boards.delete(x.id)
        ids.append(x.id)
    c.boards.create("T")
    for i in ids:
        c.boards.restore_deleted(i)
    assert sorted(b.title for b, _ in c.boards.all()) == ["T", "T (restored 2)", "T (restored)"]


def test_locked_board_stays_encrypted_in_trash_and_restores_without_unlock(
    container: Container,
) -> None:
    c = container
    b = c.boards.create("Private")
    c.boards.apply_changes(b.id, [{"id": "s", "kind": "sticky", "text": "Layoffs in Q3"}], [])
    c.locks.setup(PW)
    c.boards.lock(b.id)
    c.locks.lock()
    with pytest.raises(LockedError):
        c.boards.delete(b.id)  # as before: deleting locked content needs the password
    c.locks.unlock(PW)
    c.boards.delete(b.id)
    c.locks.lock()
    raw = c.uow()  # the text is still sealed on disk
    with raw as uow:
        texts = [i.text for i in uow.boards.items(b.id)]
    assert texts and all(t.startswith("enc1:") for t in texts if t)
    assert [t.id for t, _ in c.boards.trashed()] == [b.id]
    back = c.boards.restore_deleted(b.id)  # no unlock needed
    assert back.locked
    with pytest.raises(LockedError):
        c.boards.get(b.id)
    c.locks.unlock(PW)
    assert c.boards.get(b.id).items[0].text == "Layoffs in Q3"


def test_export_and_backup_include_the_trash(
    container: Container, settings: Settings, tmp_path: Path
) -> None:
    c = container
    bid, _ = _board_with_image(c, "Kept in trash")
    c.boards.delete(bid)
    data = json.loads(export_json(settings).read_text(encoding="utf-8"))
    rows = data["tables"]["boards"]
    assert [r["title"] for r in rows] == ["Kept in trash"] and rows[0]["deleted_at"]
    assert len(data["tables"]["board_items"]) == 4


def test_migration_down_is_refused_while_the_trash_is_not_empty(tmp_path: Path) -> None:
    ms = mig.discover(DEFAULT_MIGRATIONS_DIR)
    this = next(m for m in ms if m.name.endswith("board_trash"))
    steps = len([m for m in ms if m.version >= this.version])
    conn = connect(tmp_path / "x.db")
    mig.upgrade(conn, ms)
    now = "2026-11-24T09:00:00+00:00"
    for bid, deleted in (("live", None), ("dead", now)):
        conn.execute(
            "INSERT INTO boards (id, title, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?)",
            (bid, bid, now, now, deleted),
        )
    conn.commit()
    with pytest.raises(sqlite3.IntegrityError):
        mig.downgrade(conn, ms, steps=steps)
    assert [r[0] for r in conn.execute("SELECT id FROM boards ORDER BY id")] == ["dead", "live"]
    conn.execute("DELETE FROM boards WHERE id = 'dead'")  # deleted for good in the app
    conn.commit()
    mig.downgrade(conn, ms, steps=steps)
    assert [r[0] for r in conn.execute("SELECT id FROM boards")] == ["live"]
    assert "deleted_at" not in [r[1] for r in conn.execute("PRAGMA table_info(boards)")]
    mig.upgrade(conn, ms)
    assert "deleted_at" in [r[1] for r in conn.execute("PRAGMA table_info(boards)")]
