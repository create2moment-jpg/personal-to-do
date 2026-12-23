"""The search index knows where the row of each thing is (B-094): one row each, no stale one."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from ppos.infrastructure.db import connect
from ppos.infrastructure.migrations import discover, downgrade, upgrade

MIGRATIONS = Path(__file__).parents[2] / "migrations"
AT = "2026-01-01T00:00:00+00:00"
VERSION = 49


@pytest.fixture
def conn(tmp_path: Path) -> sqlite3.Connection:
    c = connect(tmp_path / "db.sqlite3")
    upgrade(c, discover(MIGRATIONS))
    return c


def _task(c: sqlite3.Connection, task_id: str, title: str) -> None:
    c.execute(
        "INSERT INTO tasks (id, title, status, created_at, updated_at)"
        " VALUES (?, ?, 'planned', ?, ?)",
        (task_id, title, AT, AT),
    )


def _found(c: sqlite3.Connection, word: str) -> list[str]:
    rows = c.execute("SELECT entity_id FROM search_index WHERE search_index MATCH ?", (word,))
    return [r[0] for r in rows]


def _index(c: sqlite3.Connection) -> list[tuple[str, str, int]]:
    rows = c.execute("SELECT entity_type, entity_id, rowid FROM search_index ORDER BY rowid")
    return [tuple(r) for r in rows]


def _known(c: sqlite3.Connection) -> list[tuple[str, str, int]]:
    rows = c.execute("SELECT entity_type, entity_id, entry FROM search_index_rows ORDER BY entry")
    return [tuple(r) for r in rows]


def test_one_row_each_through_changes_the_trash_and_deleting(conn: sqlite3.Connection) -> None:
    _task(conn, "a", "apples")
    _task(conn, "b", "bananas")
    conn.execute("UPDATE tasks SET title = 'cherries' WHERE id = 'a'")
    assert (_found(conn, "apples"), _found(conn, "cherries")) == ([], ["a"])
    assert [r[1] for r in _index(conn)] == ["b", "a"]  # changed last, listed last, as before
    conn.execute("UPDATE tasks SET deleted_at = ? WHERE id = 'a'", (AT,))
    assert _found(conn, "cherries") == []
    # taken out of the trash and renamed at once: two triggers, still one row
    conn.execute("UPDATE tasks SET deleted_at = NULL, title = 'dates' WHERE id = 'a'")
    assert _found(conn, "dates") == ["a"]
    assert _index(conn) == _known(conn)
    conn.execute("DELETE FROM tasks")
    assert _index(conn) == _known(conn) == []


def test_a_rolled_back_save_leaves_both_as_they_were(conn: sqlite3.Connection) -> None:
    _task(conn, "a", "apples")
    before = _index(conn)
    conn.execute("BEGIN")
    conn.execute("UPDATE tasks SET title = 'cherries' WHERE id = 'a'")
    conn.execute("ROLLBACK")
    assert _index(conn) == _known(conn) == before


def test_old_databases_are_taken_over_and_back(conn: sqlite3.Connection) -> None:
    steps = len(discover(MIGRATIONS)) - VERSION + 1
    downgrade(conn, discover(MIGRATIONS), steps=steps)
    _task(conn, "a", "apples")
    _task(conn, "b", "bananas")
    # a second row for the same task, as an old version could leave one
    conn.execute(
        "INSERT INTO search_index (entity_type, entity_id, title, body)"
        " VALUES ('task', 'a', 'apples', '')"
    )
    upgrade(conn, discover(MIGRATIONS))
    assert _found(conn, "apples") == ["a"]
    assert sorted(_index(conn)) == sorted(_known(conn))
    conn.execute("UPDATE tasks SET title = 'cherries' WHERE id = 'a'")
    assert (_found(conn, "apples"), _found(conn, "cherries")) == ([], ["a"])
    downgrade(conn, discover(MIGRATIONS), steps=steps)
    conn.execute("UPDATE tasks SET title = 'dates' WHERE id = 'a'")
    assert (_found(conn, "cherries"), _found(conn, "dates")) == ([], ["a"])
