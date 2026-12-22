import sqlite3

import pytest

from ppos.bootstrap import Container
from ppos.infrastructure.config import Settings
from ppos.shared.errors import ValidationError

PW = "correct horse"
STICKY = {"id": "s1", "kind": "sticky", "x": 10, "y": 20, "w": 160, "h": 120, "text": "Idea"}
COMMENT = {"id": "c1", "kind": "comment", "x": 158, "y": 8, "w": 24, "h": 24, "to_id": "s1"}


def _raw(container: Container, sql: str, *args: object) -> list[tuple[object, ...]]:
    with container.uow() as uow:
        return [tuple(r) for r in uow.conn.execute(sql, args).fetchall()]


def test_comment_is_stored_attached_and_validated(container: Container) -> None:
    boards = container.boards
    b = boards.create()
    boards.apply_changes(
        b.id, [STICKY, COMMENT | {"text": "tighten this", "style": {"resolved": False}}], []
    )
    c = next(i for i in boards.get(b.id).items if i.id == "c1")
    assert c.kind == "comment" and c.to_id == "s1" and c.text == "tighten this"
    assert c.style == {"resolved": False}
    assert container.search("tighten")

    boards.apply_changes(b.id, [{"id": "c1", "style": {"resolved": True}}], [])  # partial update
    assert next(i for i in boards.get(b.id).items if i.id == "c1").style == {"resolved": True}
    # dropped on empty canvas: no target
    boards.apply_changes(b.id, [{"id": "c2", "kind": "comment", "x": 5, "y": 5, "text": "?"}], [])

    with pytest.raises(ValidationError):
        boards.apply_changes(b.id, [COMMENT | {"id": "c3", "to_id": "nope"}], [])
    with pytest.raises(ValidationError):
        boards.apply_changes(b.id, [{"id": "c4", "kind": "comment", "to_id": "c4"}], [])
    with pytest.raises(ValidationError):
        boards.apply_changes(b.id, [{"id": "c5", "kind": "comment", "from_id": "s1"}], [])
    with pytest.raises(ValidationError):  # still only arrows join items
        boards.apply_changes(b.id, [{"id": "s2", "kind": "sticky", "to_id": "s1"}], [])

    boards.apply_changes(b.id, [], ["s1"])  # its comment goes with it, a free one stays
    assert {i.id for i in boards.get(b.id).items} == {"c2"}


def test_comment_text_is_encrypted_on_a_locked_board(container: Container) -> None:
    boards, locks = container.boards, container.locks
    b = boards.create()
    boards.apply_changes(b.id, [STICKY, COMMENT | {"text": "Fire Bob?"}], [])
    locks.setup(PW)
    assert boards.lock(b.id).locked
    (text,) = _raw(container, "SELECT text FROM board_items WHERE id = 'c1'")[0]
    assert str(text).startswith("enc1:") and "Bob" not in str(text)
    assert not container.search("Bob")
    boards.apply_changes(b.id, [{"id": "c1", "text": "Fire Bob? No."}], [])
    assert next(i for i in boards.get(b.id).items if i.id == "c1").text == "Fire Bob? No."
    (text,) = _raw(container, "SELECT text FROM board_items WHERE id = 'c1'")[0]
    assert str(text).startswith("enc1:")
    boards.remove_lock(b.id)
    assert next(i for i in boards.get(b.id).items if i.id == "c1").text == "Fire Bob? No."


def test_downgrade_refused_while_comments_exist(container: Container, settings: Settings) -> None:
    from ppos.infrastructure.migrations import discover, downgrade

    b = container.boards.create()
    container.boards.apply_changes(b.id, [STICKY, COMMENT], [])
    conn = sqlite3.connect(settings.db_path)
    try:
        mig = discover(settings.migrations_dir)
        with pytest.raises(sqlite3.IntegrityError):
            downgrade(
                conn, mig, sum(m.version >= 26 for m in mig)
            )  # back through 0026, later ones first
    finally:
        conn.close()

    conn = sqlite3.connect(
        settings.db_path
    )  # newer migrations are reverted: no app code from here on
    try:
        conn.execute("DELETE FROM board_items WHERE board_id = ? AND id = 'c1'", (b.id,))
        conn.commit()
        downgrade(
            conn, mig, 1
        )  # the later ones are already reverted; with no comments left, 0026 reverts cleanly
        kinds = conn.execute("SELECT kind FROM board_items WHERE board_id = ?", (b.id,)).fetchall()
        assert kinds == [("sticky",)]
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO board_items (id, board_id, kind, created_at, updated_at)"
                " VALUES ('x', ?, 'comment', 'a', 'a')",
                (b.id,),
            )
    finally:
        conn.close()
