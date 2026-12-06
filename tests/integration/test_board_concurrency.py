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


# ---- field-level three-way merge (see the comment block in ppos.application.boards)


def _rev(container: Container, board_id: str, item_id: str) -> str:
    return next(
        i for i in container.boards.get(board_id).items if i.id == item_id
    ).updated_at.isoformat()


def _item(container: Container, board_id: str, item_id: str):  # type: ignore[no-untyped-def]
    return next(i for i in container.boards.get(board_id).items if i.id == item_id)


def test_move_in_one_tab_then_typing_in_the_other_merges(
    container: Container, clock: FixedClock
) -> None:
    """N1: tab B moves, tab A (stale) types: different fields, no conflict, nothing lost."""
    b = container.boards
    board = b.create("N1")
    b.apply_changes(board.id, [_sticky("s1")], [])
    base = _rev(container, board.id, "s1")
    clock.advance(seconds=5)
    b.save_changes(board.id, [{"id": "s1", "x": 300, "base": base, "base_values": {"x": 0}}], [])
    clock.advance(seconds=5)
    r = b.save_changes(
        board.id,
        [{"id": "s1", "text": "typed in A", "base": base, "base_values": {"text": "One"}}],
        [],
    )
    s1 = _item(container, board.id, "s1")
    assert (s1.x, s1.text) == (300, "typed in A")
    assert r.merged and r.merged[0]["x"] == 300  # the client learns about the move


def test_text_conflict_is_per_item_and_names_the_field(
    container: Container, clock: FixedClock
) -> None:
    b = container.boards
    board = b.create("conflict")
    b.apply_changes(board.id, [_sticky("s1"), _sticky("s2", "Two")], [])
    base = _rev(container, board.id, "s1")
    clock.advance(seconds=5)
    b.save_changes(
        board.id, [{"id": "s1", "text": "B", "base": base, "base_values": {"text": "One"}}], []
    )
    clock.advance(seconds=5)
    with pytest.raises(BoardConflictError) as exc:
        b.save_changes(
            board.id,
            [
                {
                    "id": "s1",
                    "text": "A",
                    "x": 9,
                    "base": base,
                    "base_values": {"text": "One", "x": 0},
                },
                {"id": "s2", "x": 5},
            ],
            [],
        )
    assert [c["id"] for c in exc.value.conflicts] == ["s1"]
    assert exc.value.conflicts[0]["fields"] == ["text"]
    assert exc.value.conflicts[0]["current"]["text"] == "B"
    # the client keeps A's text (a copy) and re-sends the rest: s2 saves, s1 is untouched
    b.save_changes(board.id, [{"id": "s2", "x": 5}], [])
    assert _item(container, board.id, "s1").text == "B"


def test_same_edit_twice_is_a_noop_and_position_is_last_writer_wins(
    container: Container, clock: FixedClock
) -> None:
    b = container.boards
    board = b.create("lww")
    b.apply_changes(board.id, [_sticky("s1")], [])
    base = _rev(container, board.id, "s1")
    clock.advance(seconds=5)
    b.save_changes(
        board.id,
        [
            {
                "id": "s1",
                "text": "same",
                "x": 100,
                "base": base,
                "base_values": {"text": "One", "x": 0},
            }
        ],
        [],
    )
    mid = _rev(container, board.id, "s1")
    clock.advance(seconds=5)
    # the other tab typed the very same text and moved elsewhere: no conflict, its move wins
    r = b.save_changes(
        board.id,
        [
            {
                "id": "s1",
                "text": "same",
                "x": 7,
                "base": base,
                "base_values": {"text": "One", "x": 0},
            }
        ],
        [],
    )
    s1 = _item(container, board.id, "s1")
    assert (s1.text, s1.x) == ("same", 7) and not r.rejected
    # a stale save that changes nothing new leaves the revision alone
    r = b.save_changes(
        board.id,
        [{"id": "s1", "text": "same", "base": mid, "base_values": {"text": "One"}}],
        [],
    )
    assert r.revisions["s1"] == _rev(container, board.id, "s1")


def test_style_merges_per_key_and_votes_add_up(container: Container, clock: FixedClock) -> None:
    """N11: B votes, A (stale) votes and changes the size: both survive."""
    b = container.boards
    board = b.create("votes")
    b.apply_changes(board.id, [_sticky("s1", style={"pinned": True})], [])
    base = _rev(container, board.id, "s1")
    clock.advance(seconds=5)
    b.save_changes(
        board.id,
        [
            {
                "id": "s1",
                "style": {"pinned": True, "votes": 1},
                "base": base,
                "base_values": {"style": {"pinned": True}},
            }
        ],
        [],
    )
    clock.advance(seconds=5)
    b.save_changes(
        board.id,
        [
            {
                "id": "s1",
                "style": {"pinned": True, "votes": 1, "size": "l"},
                "base": base,
                "base_values": {"style": {"pinned": True}},
            }
        ],
        [],
    )
    assert _item(container, board.id, "s1").style == {"pinned": True, "votes": 2, "size": "l"}
    # unpinning in a stale tab removes only that key
    clock.advance(seconds=5)
    b.save_changes(
        board.id,
        [{"id": "s1", "style": {}, "base": base, "base_values": {"style": {"pinned": True}}}],
        [],
    )
    assert _item(container, board.id, "s1").style == {"votes": 2, "size": "l"}


def test_edit_of_an_item_deleted_elsewhere_is_reported_not_recreated(
    container: Container,
) -> None:
    """N4 / N2: an item with a base that no longer exists is `gone`, never re-inserted."""
    b = container.boards
    board = b.create("gone")
    b.apply_changes(board.id, [_sticky("s1"), _sticky("s2", "Two")], [])
    base = _rev(container, board.id, "s1")
    b.save_changes(board.id, [], ["s1"])
    r = b.save_changes(
        board.id,
        [{"id": "s1", "text": "typed", "base": base, "base_values": {"text": "One"}}],
        [],
    )
    assert r.gone == ["s1"]
    assert {i.id for i in b.get(board.id).items} == {"s2"}
    # restoring means sending it whole, without a base
    b.save_changes(board.id, [_sticky("s1", "typed")], [])
    assert _item(container, board.id, "s1").text == "typed"


def test_api_returns_gone_merged_and_fields(client: TestClient, clock: FixedClock) -> None:
    bid = client.post("/api/boards", json={"title": "API merge"}).json()["id"]
    first = client.post(f"/api/boards/{bid}/changes", json={"upserts": [_sticky("s1")]}).json()
    base = first["revisions"]["s1"]
    clock.advance(seconds=3)
    client.post(
        f"/api/boards/{bid}/changes",
        json={"upserts": [{"id": "s1", "text": "B", "base": base, "base_values": {"text": "One"}}]},
    )
    clock.advance(seconds=3)
    r = client.post(
        f"/api/boards/{bid}/changes",
        json={"upserts": [{"id": "s1", "text": "A", "base": base, "base_values": {"text": "One"}}]},
    )
    assert r.status_code == 409
    assert r.json()["conflicts"][0]["fields"] == ["text"]
    client.post(f"/api/boards/{bid}/changes", json={"deletes": ["s1"]})
    r = client.post(
        f"/api/boards/{bid}/changes",
        json={"upserts": [{"id": "s1", "text": "A", "base": base, "base_values": {"text": "One"}}]},
    )
    assert r.status_code == 200 and r.json()["gone"] == ["s1"]


def test_three_thousand_items_save_in_chunks_quickly(container: Container) -> None:
    """N5: the client sends 500 per request; moving 3,000 items takes a few seconds at most."""
    import time

    b = container.boards
    board = b.create("big")
    items = [_sticky(f"s{n}", "t", x=n) for n in range(3000)]
    for n in range(0, 3000, 500):
        b.save_changes(board.id, items[n : n + 500], [])
    revs = {i.id: i.updated_at.isoformat() for i in b.get(board.id).items}
    start = time.perf_counter()
    for n in range(0, 3000, 500):
        patch = [
            {"id": f"s{k}", "x": k + 10, "base": revs[f"s{k}"], "base_values": {"x": k}}
            for k in range(n, n + 500)
        ]
        b.save_changes(board.id, patch, [])
    assert time.perf_counter() - start < 10
    assert _item(container, board.id, "s2999").x == 3009
