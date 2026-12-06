"""Boards edited in two tabs: stale content edits are refused, the rest merges, nothing poisons."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.application.boards import BoardConflictError
from ppos.bootstrap import Container
from ppos.shared.clock import FixedClock


def _sticky(item_id: str, text: str = "One", **kw: object) -> dict[str, object]:
    return {"id": item_id, "kind": "sticky", "x": 0, "y": 0, "w": 160, "h": 100, "text": text} | kw


def test_stale_text_edit_conflicts_but_moves_merge(container: Container, clock: FixedClock) -> None:
    b = container.boards
    board = b.create("Two tabs")
    b.apply_changes(board.id, [_sticky("s1"), _sticky("s2", "Two")], [])
    base = b.save_changes(board.id, [], []).revisions  # no-op
    assert base == {}
    base_rev = next(i for i in b.get(board.id).items if i.id == "s1").updated_at.isoformat()

    clock.advance(seconds=5)
    # tab B edits the text
    r = b.save_changes(board.id, [{"id": "s1", "text": "typed in tab B", "base": base_rev}], [])
    assert "s1" in r.revisions

    clock.advance(seconds=5)
    # tab A (still on the old revision) only drags the sticky: merges, B's text survives
    r = b.save_changes(board.id, [{"id": "s1", "x": 50, "base": base_rev}], [])
    s1 = next(i for i in b.get(board.id).items if i.id == "s1")
    assert (s1.x, s1.text) == (50, "typed in tab B")

    # tab A edits the text of the same item on a stale copy: refused, nothing saved
    with pytest.raises(BoardConflictError) as exc:
        b.save_changes(
            board.id, [{"id": "s1", "text": "A's text", "base": base_rev}, _sticky("s3")], []
        )
    assert exc.value.conflicts[0]["id"] == "s1"
    assert exc.value.conflicts[0]["current"]["text"] == "typed in tab B"
    assert "s3" not in {i.id for i in b.get(board.id).items}  # the whole batch is atomic


def test_orphans_and_bad_items_never_block_the_rest(container: Container) -> None:
    b = container.boards
    board = b.create("Orphans")
    b.apply_changes(board.id, [_sticky("s1"), _sticky("s2", "Two")], [])
    rev = {i.id: i.updated_at.isoformat() for i in b.get(board.id).items}
    b.save_changes(board.id, [], ["s2"])  # tab B deletes "Two"

    r = b.save_changes(
        board.id,
        [
            {"id": "a1", "kind": "connector", "from_id": "s1", "to_id": "s2"},  # dangling arrow
            {"id": "s2", "x": 5, "base": rev["s2"]},  # edit of an item deleted elsewhere
            {"id": "c1", "kind": "card", "ref_type": "task", "ref_id": "gone"},
            _sticky("huge", "x" * 10_001),
            _sticky("good", "kept"),
        ],
        [],
    )
    assert set(r.dropped) == {"a1", "s2", "c1"}
    assert [x["id"] for x in r.rejected] == ["huge"]
    assert "good" in r.revisions
    assert {i.id for i in b.get(board.id).items} == {"s1", "good"}


def test_api_conflict_revision_and_image_cleanup(
    client: TestClient, clock: FixedClock, tmp_path: Path
) -> None:
    bid = client.post("/api/boards", json={"title": "API", "template": "blank"}).json()["id"]
    first = client.post(f"/api/boards/{bid}/changes", json={"upserts": [_sticky("s1")]}).json()
    rev = client.get(f"/api/boards/{bid}/revision").json()
    assert rev["version"] == first["version"]
    base = first["revisions"]["s1"]
    clock.advance(seconds=3)
    assert (
        client.post(
            f"/api/boards/{bid}/changes",
            json={"upserts": [{"id": "s1", "text": "B", "base": base}]},
        ).status_code
        == 200
    )
    # the same revision is now stale for a content edit -> 409 with the current item
    r = client.post(
        f"/api/boards/{bid}/changes", json={"upserts": [{"id": "s1", "text": "A", "base": base}]}
    )
    assert r.status_code == 409 and r.json()["conflicts"][0]["current"]["text"] == "B"
    assert client.get(f"/api/boards/{bid}/revision").json()["version"] > rev["version"]

    png = b"\x89PNG\r\n\x1a\n" + b"0" * 64
    name = client.post(f"/api/boards/{bid}/images", content=png).json()["name"]
    client.post(
        f"/api/boards/{bid}/changes",
        json={"upserts": [{"id": "im", "kind": "image", "text": name, "w": 10, "h": 10}]},
    )
    files = list(tmp_path.rglob(name))
    assert files and client.get(f"/api/boards/files/{name}").status_code == 200
    assert client.delete(f"/api/boards/{bid}").status_code == 204
    assert not list(tmp_path.rglob(name))  # the picture goes with its board
    assert client.get(f"/api/boards/files/{name}").status_code == 404


def test_image_shared_with_another_board_is_kept(client: TestClient) -> None:
    png = b"\x89PNG\r\n\x1a\n" + b"1" * 64
    ids = [client.post("/api/boards", json={"title": t}).json()["id"] for t in ("A", "B")]
    name = client.post(f"/api/boards/{ids[0]}/images", content=png).json()["name"]
    for i, bid in enumerate(ids):
        client.post(
            f"/api/boards/{bid}/changes",
            json={"upserts": [{"id": f"im{i}", "kind": "image", "text": name, "w": 9, "h": 9}]},
        )
    client.delete(f"/api/boards/{ids[0]}")
    assert client.get(f"/api/boards/files/{name}").status_code == 200
