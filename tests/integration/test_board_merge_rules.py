"""Board merge rules from the third QA round: tables merge cell by cell, a save without a base
never overwrites, a save response says which version it came from, style and votes are validated."""

import pytest

from ppos.application.boards import BoardConflictError, merge_table_text
from ppos.bootstrap import Container
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ValidationError


def _sticky(item_id: str, text: str = "One", **kw: object) -> dict[str, object]:
    return {"id": item_id, "kind": "sticky", "x": 0, "y": 0, "w": 160, "h": 100, "text": text} | kw


def _table(item_id: str, text: str) -> dict[str, object]:
    return {"id": item_id, "kind": "table", "x": 0, "y": 0, "w": 360, "h": 160, "text": text}


def _rev(container: Container, board_id: str, item_id: str) -> str:
    return next(
        i for i in container.boards.get(board_id).items if i.id == item_id
    ).updated_at.isoformat()


def test_merge_table_text_cell_by_cell() -> None:
    base = "a\tb\nc\td"
    assert merge_table_text(base, "A\tb\nc\td", "a\tb\nc\tD") == "A\tb\nc\tD"
    assert merge_table_text(base, "A\tb\nc\td", "A\tb\nc\td") == "A\tb\nc\td"  # same edit twice
    assert merge_table_text(base, "A\tb\nc\td", "X\tb\nc\td") is None  # the same cell, two answers
    assert merge_table_text(base, "a\tb\nc\td\ne\tf", "a\tb\nc\tD") is None  # a row appeared


def test_two_tabs_editing_different_cells_of_one_table_both_stay(
    container: Container, clock: FixedClock
) -> None:
    b = container.boards
    board = b.create("Tables")
    b.apply_changes(board.id, [_table("t1", "a\tb\nc\td")], [])
    rev = _rev(container, board.id, "t1")
    clock.advance(seconds=2)
    b.save_changes(
        board.id,
        [{"id": "t1", "text": "A\tb\nc\td", "base": rev, "base_values": {"text": "a\tb\nc\td"}}],
        [],
    )
    clock.advance(seconds=2)
    r = b.save_changes(
        board.id,
        [{"id": "t1", "text": "a\tb\nc\tD", "base": rev, "base_values": {"text": "a\tb\nc\td"}}],
        [],
    )
    assert "t1" in r.revisions
    assert next(i for i in b.get(board.id).items if i.id == "t1").text == "A\tb\nc\tD"
    assert r.merged and r.merged[0]["text"] == "A\tb\nc\tD"
    # the same cell on both sides is still a conflict
    with pytest.raises(BoardConflictError):
        b.save_changes(
            board.id,
            [
                {
                    "id": "t1",
                    "text": "Z\tb\nc\td",
                    "base": rev,
                    "base_values": {"text": "a\tb\nc\td"},
                }
            ],
            [],
        )


def test_save_without_a_base_never_overwrites_newer_text(
    container: Container, clock: FixedClock
) -> None:
    b = container.boards
    board = b.create("No base")
    b.apply_changes(board.id, [_sticky("s1", "first")], [])
    rev = _rev(container, board.id, "s1")
    clock.advance(seconds=2)
    b.save_changes(board.id, [{"id": "s1", "text": "newer, from another tab", "base": rev}], [])
    # a retry of the item as the editor first created it: the text differs from what is stored now
    with pytest.raises(BoardConflictError) as exc:
        b.save_changes(board.id, [_sticky("s1", "first")], [])
    assert exc.value.conflicts[0]["fields"] == ["text"]
    assert next(i for i in b.get(board.id).items if i.id == "s1").text == "newer, from another tab"
    # a retry that is identical to what is stored is simply acknowledged
    clock.advance(seconds=2)
    r = b.save_changes(board.id, [_sticky("s1", "newer, from another tab")], [])
    assert "s1" in r.revisions


def test_save_result_reports_the_version_it_started_from(container: Container) -> None:
    b = container.boards
    board = b.create("Versions")
    v0 = b.revision(board.id)[0]
    r = b.save_changes(board.id, [_sticky("s1")], [])
    assert (r.base_version, r.version) == (v0, v0 + 1)
    r2 = b.save_changes(board.id, [_sticky("s2")], [])
    assert r2.base_version == r.version  # nobody saved in between


def test_style_and_votes_must_have_the_right_type(container: Container) -> None:
    b = container.boards
    board = b.create("Types")
    for bad in (
        {"style": "notadict"},
        {"style": {"votes": "lots"}},
        {"style": {"votes": -1}},
        {"style": {"votes": True}},
    ):
        r = b.save_changes(board.id, [_sticky("s1", **bad)], [])
        assert [x["id"] for x in r.rejected] == ["s1"], bad
    with pytest.raises(ValidationError):
        b.apply_changes(board.id, [_sticky("s1", style={"votes": 1.5})], [])
    r = b.save_changes(board.id, [_sticky("s1", style={"votes": 3})], [])
    assert not r.rejected
