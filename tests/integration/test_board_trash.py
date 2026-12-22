"""Deleted boards wait 30 days in the trash: restore, purge, pictures, locks, backups, migration."""

import json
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
    assert client.post(f"/api/boards/trash/{bid}/restore").status_code == 404  # not in the trash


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
    container: Container, clock: FixedClock, client: TestClient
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
    assert len(c.boards.trashed()) == 3
    c.boards.purge_deleted(b1)
    c.boards.purge_deleted(solo.id)
    assert [b.title for b, _ in c.boards.trashed()] == ["Later"]
    with pytest.raises(NotFoundError):
        c.boards.restore_deleted(b1)
    assert c.boards.get(b2.id).items[0].text == name  # the shared picture is still there
    assert _read_image(c, name) == PNG
    with pytest.raises(NotFoundError):
        c.boards.image(solo_name)  # only the purged board used it: gone


def _read_image(c: Container, name: str) -> bytes:
    return c.boards.image(name)[0]


def test_a_trashed_board_keeps_its_picture_while_another_board_is_purged(
    container: Container, clock: FixedClock
) -> None:
    c = container
    a, name = _board_with_image(c, "A")
    b = c.boards.create("B")
    c.boards.apply_changes(b.id, [{"id": "i", "kind": "image", "text": name, "w": 9, "h": 9}], [])
    c.boards.delete(a)
    c.boards.purge_deleted(a)  # delete for good: B still shows the picture
    assert _read_image(c, name) == PNG
    c.boards.delete(b.id)
    c.boards.purge_deleted(b.id)
    with pytest.raises(NotFoundError):
        c.boards.image(name)


def test_empty_trash_removes_all_trashed_boards_but_no_live_ones(
    container: Container,
) -> None:
    c = container
    live = c.boards.create("Live")
    a, name = _board_with_image(c, "A")
    c.boards.delete(a)
    c.boards.delete(c.boards.create("B").id)
    assert c.boards.empty_trash() == 2
    assert c.boards.trashed() == [] and [b.id for b, _ in c.boards.all()] == [live.id]
    with pytest.raises(NotFoundError):
        c.boards.image(name)
    with pytest.raises(NotFoundError):
        c.boards.purge_deleted(a)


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


def test_migration_down_drops_trash_and_keeps_live_boards(tmp_path: Path) -> None:
    ms = mig.discover(DEFAULT_MIGRATIONS_DIR)
    this = next(m for m in ms if m.name.endswith("board_trash"))
    conn = connect(tmp_path / "x.db")
    mig.upgrade(conn, ms)
    now = "2026-11-24T09:00:00+00:00"
    for bid, deleted in (("live", None), ("dead", now)):
        conn.execute(
            "INSERT INTO boards (id, title, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?)",
            (bid, bid, now, now, deleted),
        )
        conn.execute(
            "INSERT INTO board_items (id, board_id, kind, created_at, updated_at)"
            " VALUES ('i', ?, 'sticky', ?, ?)",
            (bid, now, now),
        )
    conn.commit()
    steps = len([m for m in ms if m.version >= this.version])
    mig.downgrade(conn, ms, steps=steps)
    assert [r[0] for r in conn.execute("SELECT id FROM boards")] == ["live"]
    assert [r[0] for r in conn.execute("SELECT board_id FROM board_items")] == ["live"]
    assert "deleted_at" not in [r[1] for r in conn.execute("PRAGMA table_info(boards)")]
    mig.upgrade(conn, ms)
    assert "deleted_at" in [r[1] for r in conn.execute("PRAGMA table_info(boards)")]
