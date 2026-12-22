"""Arrows on boards: how they look, and ends that are on no item."""

from typing import Any

import pytest

from ppos.bootstrap import Container
from ppos.shared.errors import ValidationError


def _sticky(iid: str, x: float) -> dict[str, Any]:
    return {"id": iid, "kind": "sticky", "x": x, "y": 0, "w": 160, "h": 120, "text": iid}


def _arrow(iid: str = "a", **values: Any) -> dict[str, Any]:
    return {"id": iid, "kind": "connector", "from_id": "s1", "to_id": "s2"} | values


def _get(c: Container, board_id: str, iid: str) -> Any:
    return next((i for i in c.boards.get(board_id).items if i.id == iid), None)


@pytest.fixture
def board_id(container: Container) -> str:
    bid = container.boards.create("Arrows").id
    container.boards.apply_changes(bid, [_sticky("s1", 0), _sticky("s2", 400)], [])
    return bid


LOOK = {"route": "elbow", "start": "arrow", "end": "none", "line": "dashed", "stroke": 4}


def test_look_and_words_of_a_newer_version_are_kept(container: Container, board_id: str) -> None:
    look = LOOK | {"lineColor": "red", "sparkle": {"from": "a newer version"}}
    container.boards.save_changes(board_id, [_arrow(style=look)], [])
    assert _get(container, board_id, "a").style == look


@pytest.mark.parametrize(
    "style",
    [
        {"route": "zigzag"},
        {"start": 1},
        {"line": "dotty"},
        {"stroke": 0},
        {"stroke": True},
        {"stroke": "4"},
        {"lineColor": "url(#x)"},
        {"lineColor": 5},
        {"toAt": [1]},
        {"toAt": ["1", 2]},
        {"toAt": [float("nan"), 2]},
    ],
)
def test_wrong_look_is_refused(container: Container, board_id: str, style: dict[str, Any]) -> None:
    result = container.boards.save_changes(board_id, [_arrow(style=style)], [])
    assert [r["id"] for r in result.rejected] == ["a"]
    assert _get(container, board_id, "a") is None


def test_a_group_is_a_name(container: Container, board_id: str) -> None:
    save = container.boards.save_changes
    assert not save(board_id, [_sticky("s3", 0) | {"style": {"group": "g-1"}}], []).rejected
    assert _get(container, board_id, "s3").style == {"group": "g-1"}
    for bad in (5, "", "a b", ["x"]):
        assert save(board_id, [_sticky("s4", 0) | {"style": {"group": bad}}], []).rejected


def test_an_unknown_look_that_is_stored_never_blocks_the_board(
    container: Container, board_id: str
) -> None:
    container.boards.save_changes(board_id, [_arrow(style={"end": "arrow"})], [])
    with container.uow() as uow:  # as a newer version would have written it
        item = next(i for i in uow.boards.items(board_id) if i.id == "a")
        item.style = {"end": "circle", "route": "loop"}
        uow.boards.upsert_item(item)
        uow.commit()
    cur = _get(container, board_id, "a")
    assert cur.style == {"end": "circle", "route": "loop"}
    result = container.boards.save_changes(
        board_id,
        [
            {
                "id": "a",
                "base": cur.updated_at.isoformat(),
                "style": cur.style | {"stroke": 4},
                "base_values": {"style": cur.style},
            }
        ],
        [],
    )
    assert not result.rejected
    assert _get(container, board_id, "a").style == {"end": "circle", "route": "loop", "stroke": 4}


@pytest.mark.parametrize("at", [None, "new", {"x": 1, "y": 2}, [1, 2, 3], [9e9, 1]])
def test_a_stored_end_without_a_readable_place_never_blocks_the_board(
    container: Container, board_id: str, at: Any
) -> None:
    container.boards.save_changes(board_id, [_arrow()], [])
    style = {} if at is None else {"toAt": at}
    with container.uow() as uow:
        item = next(i for i in uow.boards.items(board_id) if i.id == "a")
        item.to_id, item.style = None, style
        uow.boards.upsert_item(item)
        uow.commit()
    cur = _get(container, board_id, "a")
    assert (cur.to_id, cur.style) == (None, style)
    # other changes are saved and leave it as it is; saving the arrow itself like this is refused
    assert not container.boards.save_changes(board_id, [_sticky("s3", 900)], []).rejected
    assert (_get(container, board_id, "a").to_id, _get(container, board_id, "a").style) == (
        None,
        style,
    )
    again = _arrow(to_id=None, style=style | {"stroke": 4}, base=cur.updated_at.isoformat())
    assert container.boards.save_changes(board_id, [again], []).rejected


def test_loose_ends(container: Container, board_id: str) -> None:
    b = container.boards
    both = {"fromAt": [0, 0], "toAt": [120.5, -40]}
    b.save_changes(
        board_id,
        [
            _arrow("one", to_id=None, style={"toAt": [300, 200]}),
            _arrow("two", from_id=None, to_id=None, x=50, y=60, style=both),
        ],
        [],
    )
    assert _get(container, board_id, "one").to_id is None
    assert _get(container, board_id, "two").style == both
    # an end is on an item that exists, or has a place
    refused = b.save_changes(board_id, [_arrow("none", to_id=None)], []).rejected
    assert [r["id"] for r in refused] == ["none"]
    with pytest.raises(ValidationError):
        b.apply_changes(board_id, [_arrow("x", to_id="nope")], [])
    # deleting an item takes the arrows on it along, and only those
    b.apply_changes(board_id, [], ["s1"])
    assert {i.id for i in b.get(board_id).items} == {"s2", "two"}
