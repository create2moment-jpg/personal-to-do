import sqlite3

import pytest

from ppos.bootstrap import Container
from ppos.infrastructure.config import Settings
from ppos.shared.errors import ValidationError

PW = "correct horse"
TABLE = {
    "id": "t1",
    "kind": "table",
    "x": 10,
    "y": 20,
    "w": 360,
    "h": 160,
    "text": "Name\tRole\nZoltan\tPlumber\nQuinn\tBaker",
    "style": {"header": True, "colWidths": [1, 2]},
}


def _raw(container: Container, sql: str, *args: object) -> list[tuple[object, ...]]:
    with container.uow() as uow:
        return [tuple(r) for r in uow.conn.execute(sql, args).fetchall()]


def test_table_is_stored_validated_and_searchable(container: Container) -> None:
    boards = container.boards
    b = boards.create()
    boards.apply_changes(b.id, [TABLE], [])
    t = next(i for i in boards.get(b.id).items if i.id == "t1")
    assert t.kind == "table" and t.text.startswith("Name\tRole") and t.style["header"] is True
    assert container.search("Plumber")

    ok_rows = "\n".join("a" for _ in range(50))
    boards.apply_changes(b.id, [TABLE | {"id": "t2", "text": ok_rows}], [])
    ok_cols = "\t".join("a" for _ in range(12))
    boards.apply_changes(b.id, [TABLE | {"id": "t3", "text": ok_cols}], [])
    with pytest.raises(ValidationError):
        boards.apply_changes(b.id, [TABLE | {"id": "t4", "text": ok_rows + "\nb"}], [])
    with pytest.raises(ValidationError):
        boards.apply_changes(b.id, [TABLE | {"id": "t5", "text": ok_cols + "\tb"}], [])
    with pytest.raises(ValidationError):
        boards.apply_changes(b.id, [TABLE | {"id": "t6", "text": "x" * 10_001}], [])


def test_table_text_is_encrypted_on_a_locked_board(container: Container) -> None:
    boards, locks = container.boards, container.locks
    b = boards.create()
    boards.apply_changes(b.id, [TABLE], [])
    locks.setup(PW)
    assert boards.lock(b.id).locked
    (text,) = _raw(container, "SELECT text FROM board_items WHERE id = 't1'")[0]
    assert str(text).startswith("enc1:") and "Plumber" not in str(text)
    assert not container.search("Plumber")
    boards.apply_changes(b.id, [{"id": "t1", "text": "A\tB\nSecretcell\tD"}], [])
    assert next(i for i in boards.get(b.id).items if i.id == "t1").text == "A\tB\nSecretcell\tD"
    boards.remove_lock(b.id)
    assert next(i for i in boards.get(b.id).items if i.id == "t1").text == "A\tB\nSecretcell\tD"
    assert container.search("Secretcell")


def test_downgrade_refused_while_tables_exist(container: Container, settings: Settings) -> None:
    from ppos.infrastructure.migrations import discover, downgrade

    b = container.boards.create()
    container.boards.apply_changes(b.id, [TABLE], [])
    conn = sqlite3.connect(settings.db_path)
    try:
        mig = discover(settings.migrations_dir)
        with pytest.raises(sqlite3.IntegrityError):
            downgrade(
                conn, mig, sum(m.version >= 27 for m in mig)
            )  # back through 0027, later ones first
    finally:
        conn.close()

    conn = sqlite3.connect(
        settings.db_path
    )  # newer migrations are reverted: no app code from here on
    try:
        conn.execute("DELETE FROM board_items WHERE board_id = ? AND id = 't1'", (b.id,))
        conn.commit()
        downgrade(conn, mig, 1)  # later ones already reverted; 0027 now reverts cleanly
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO board_items (id, board_id, kind, created_at, updated_at)"
                " VALUES ('x', ?, 'table', 'a', 'a')",
                (b.id,),
            )
    finally:
        conn.close()
