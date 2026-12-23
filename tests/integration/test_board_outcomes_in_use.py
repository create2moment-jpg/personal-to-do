"""Undo never takes away what something else uses. The tables come from the schema, so a table or
link added later is covered, or makes one of these tests fail."""

import sqlite3
from collections.abc import Callable
from typing import Any

import pytest

from ppos.application.board_outcomes import ItemChoice, NewParent, Outcome
from ppos.bootstrap import Container
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR
from ppos.infrastructure.db import connect
from ppos.infrastructure.migrations import discover, upgrade
from ppos.infrastructure.sqlite_references import (
    NOT_A_USE,
    OWN_COLUMNS,
    SqliteReferences,
    scanned_tables,
)

KEY = "key-0001"
MADE = ("projects", "tasks", "notes")


def _links_to(con: sqlite3.Connection) -> list[tuple[str, str, str]]:
    """(made kind, table, column) for every foreign key to a project, task or note."""
    names = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
    return sorted(
        (fk["table"], t, fk["from"])
        for t in names
        for fk in con.execute(f'PRAGMA foreign_key_list("{t}")').fetchall()
        if fk["table"] in MADE
    )


def _schema() -> sqlite3.Connection:
    con = connect(":memory:")
    upgrade(con, discover(DEFAULT_MIGRATIONS_DIR))
    return con


LINKS = _links_to(_schema())
PART_OF_A_NOTE = {
    ("notes", "note_versions", "note_id"),
    ("notes", "note_links", "source_id"),
    ("notes", "note_points", "note_id"),
}


def _insert(con: sqlite3.Connection, table: str, column: str, value: str) -> None:
    """A row with ``value`` in one column and anything in the others it needs."""
    row: dict[str, Any] = {}
    for c in con.execute(f'PRAGMA table_info("{table}")').fetchall():
        name, kind = c["name"], c["type"].upper()
        if name == column:
            row[name] = value
        elif (c["notnull"] or c["pk"]) and c["dflt_value"] is None:
            if name.endswith("_at"):
                row[name] = "2026-11-24T09:00:00+00:00"
            else:
                row[name] = {"TEXT": f"other {name}", "BLOB": b"x"}.get(kind, 7)
    con.execute("PRAGMA foreign_keys = OFF")
    con.execute("PRAGMA ignore_check_constraints = ON")
    cols = ", ".join(f'"{k}"' for k in row)
    marks = ",".join("?" * len(row))
    con.execute(f'INSERT INTO "{table}" ({cols}) VALUES ({marks})', [*row.values()])


@pytest.fixture
def bid(container: Container) -> str:
    b = container.boards.create("Offsite")
    sticky = {"kind": "sticky", "w": 180, "h": 80}
    items = [
        sticky | {"id": "a", "text": "Book a room"},
        sticky | {"id": "b", "text": "Invite", "x": 300},
    ]
    container.boards.apply_changes(b.id, items, [])
    return b.id


def _make(c: Container, bid: str) -> Outcome:
    return c.board_outcomes.to_tasks(
        bid, KEY, [ItemChoice("a")], new_project="New", new_parent=NewParent("epic", "Epic")
    )


def _db(c: Container) -> sqlite3.Connection:
    return connect(c.settings.db_path)


# ---------------------------------------------------------------------- driven by the schema
def test_every_link_column_is_looked_at() -> None:
    con = _schema()
    seen = {
        (made, t, col)
        for made, t, col in LINKS
        if t in scanned_tables(con) and (t, col) not in OWN_COLUMNS
    }
    assert set(LINKS) - seen == PART_OF_A_NOTE
    assert {t for _, t, _ in LINKS} >= {"goal_projects", "tasks", "notes", "task_dependencies"}
    tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert set(NOT_A_USE) <= tables


def test_an_id_is_found_in_any_text_column() -> None:
    con = _schema()
    con.execute("CREATE TABLE added_later (what TEXT, pick TEXT)")  # not a declared link
    con.execute("PRAGMA foreign_keys = OFF")  # not possible inside the savepoint
    wanted = "ab" * 16
    n = 0
    for t in scanned_tables(con):
        for c in con.execute(f'PRAGMA table_info("{t}")').fetchall():
            if c["type"].upper() != "TEXT" or (t, c["name"]) in OWN_COLUMNS:
                continue
            con.execute("SAVEPOINT s")
            _insert(con, t, c["name"], f'["{wanted}"]')
            assert t in {x for x, _ in SqliteReferences(con).find({wanted: ""})[wanted]}, (t, c[1])
            con.execute("ROLLBACK TO s")
            n += 1
    assert n > 150


@pytest.mark.parametrize(("made", "table", "column"), [x for x in LINKS if x not in PART_OF_A_NOTE])
def test_undo_keeps_what_a_link_points_at(
    container: Container, bid: str, made: str, table: str, column: str
) -> None:
    c = container
    note = c.board_outcomes.to_note(bid, "key-note1", item_ids=["b"], link_board=False)
    o = _make(c, bid)
    target = {"projects": o.project_id, "tasks": o.tasks[0].task_id, "notes": note.note_id}[made]
    con = _db(c)
    _insert(con, table, column, str(target))
    r = c.board_outcomes.undo((note if made == "notes" else o).undo or "")
    assert target in [k.id for k in r.kept], r
    there = f"SELECT count(*) FROM {made} WHERE id = ?"
    assert con.execute(there, (target,)).fetchone()[0] == 1
    count = f'SELECT count(*) FROM "{table}" WHERE "{column}" = ?'
    assert con.execute(count, (target,)).fetchone()[0] >= 1
    con.close()


@pytest.mark.parametrize("made", MADE)
def test_undo_keeps_what_a_table_added_later_uses(
    container: Container, bid: str, made: str
) -> None:
    c = container
    con = _db(c)
    con.execute(f"CREATE TABLE added_later (x TEXT REFERENCES {made} (id) ON DELETE CASCADE)")
    note = c.board_outcomes.to_note(bid, "key-note1", item_ids=["b"], link_board=False)
    o = _make(c, bid)
    target = {"projects": o.project_id, "tasks": o.tasks[0].task_id, "notes": note.note_id}[made]
    con.execute("INSERT INTO added_later VALUES (?)", (target,))
    r = c.board_outcomes.undo((note if made == "notes" else o).undo or "")
    assert (target, "it is used elsewhere") in [(k.id, k.reason) for k in r.kept]
    con.close()


# ---------------------------------------------------------------------- the ways people use it
def _trashed_note(c: Container, o: Outcome) -> None:
    c.notes.delete(c.notes.create("Old", "x", project_id=o.project_id).id)


def _trashed_task(c: Container, o: Outcome) -> None:
    c.tasks.delete(c.tasks.create("Old", project_id=o.project_id).id)


@pytest.mark.parametrize("use", [_trashed_note, _trashed_task])
def test_a_project_used_from_the_trash_stays(
    container: Container, bid: str, use: Callable[[Container, Outcome], None]
) -> None:
    o = _make(container, bid)
    use(container, o)
    r = container.board_outcomes.undo(o.undo or "")
    assert [k.kind for k in r.kept] == ["project"] and r.undone == 2


def test_a_project_linked_to_a_goal_stays(container: Container, bid: str) -> None:
    c = container
    o = _make(c, bid)
    goal = c.goals.create("Better offsites", horizon="year")
    c.goals.link(goal.id, "project", o.project_id or "")
    r = c.board_outcomes.undo(o.undo or "")
    assert [(k.kind, k.reason) for k in r.kept] == [("project", "a goal uses it")]
    with _db(c) as con:
        assert con.execute("SELECT count(*) FROM goal_projects").fetchone()[0] == 1


def _other_board(c: Container, kind: str, ref: str, trash: bool = False) -> None:
    b = c.boards.create("Another")
    c.boards.apply_changes(b.id, [{"id": "k", "kind": "card", "ref_type": kind, "ref_id": ref}], [])
    if trash:
        c.boards.delete(b.id)


@pytest.mark.parametrize("how", ["title", "alias", "id", "trashed title", "board", "trashed board"])
@pytest.mark.parametrize("kind", ["note", "task"])
def test_mentions_keep_a_note_or_task(container: Container, bid: str, kind: str, how: str) -> None:
    c = container
    if kind == "note":
        o = c.board_outcomes.to_note(bid, KEY, item_ids=["b"], title="Überblick")
        target, title = o.note_id or "", "überblick"
    else:
        o = c.board_outcomes.to_tasks(bid, KEY, [ItemChoice("a")])
        target, title = o.tasks[0].task_id, "book a  room"
    if "board" in how:
        _other_board(c, kind, target, trash=how.startswith("trashed"))
    else:
        body = {"id": f"see {kind}/{target}", "alias": f"see [[{title}#Part|this]]"}.get(
            how, f"see [[{title}]]"
        )
        ref = c.notes.create("Ref", body)
        if how.startswith("trashed"):
            c.notes.delete(ref.id)
    r = c.board_outcomes.undo(o.undo or "")
    assert r.undone == 0 and [k.id for k in r.kept] == [target]


def test_plans_and_comments_keep_a_task(container: Container, bid: str) -> None:
    c = container
    o = c.board_outcomes.to_tasks(bid, KEY, [ItemChoice("a"), ItemChoice("b")])
    first, second = (t.task_id for t in o.tasks)
    c.days.update_plan(c.clock.today(), {"top_priority_ids": [first]})
    c.boards.apply_changes(
        bid, [{"id": "m", "kind": "comment", "to_id": "b", "text": "who pays?"}], []
    )
    r = c.board_outcomes.undo(o.undo or "")
    assert r.undone == 0
    assert [(k.id, k.reason) for k in r.kept] == [
        (first, "it is in a day's plan"),
        (second, "a comment was added to its card"),
    ]


def test_an_edited_task_in_the_trash_keeps_its_project(container: Container, bid: str) -> None:
    c = container
    o = _make(c, bid)
    c.tasks.update(o.tasks[0].task_id, {"notes": "typed later"})
    c.tasks.delete(o.tasks[0].task_id)
    r = c.board_outcomes.undo(o.undo or "")
    assert {k.kind for k in r.kept} == {"task", "project"}  # the epic holds it, and so on
    assert c.tasks.restore(o.tasks[0].task_id).project_id == o.project_id
