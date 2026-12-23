"""Open points (B-121): the list, what stays out of it, ticking, making a task, the migration."""

import sqlite3
import time
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import pytest

from ppos.application.ports import NoteQuery, TaskQuery
from ppos.bootstrap import Container, build_container
from ppos.domain.note_homes import NoteHome, placement
from ppos.domain.notes import NoteKind
from ppos.domain.tasks import TaskStatus
from ppos.infrastructure import migrations as mig
from ppos.infrastructure import sqlite_repos
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError

PASSWORD = "correct horse battery"


def _texts(container: Container, person: str | None = None) -> list[str]:
    return [p.text for n in container.open_points.list(person).notes for p in n.points]


def _sql(settings: Settings, sql: str) -> list[tuple[Any, ...]]:
    conn = connect(settings.db_path)
    try:
        return [tuple(r) for r in conn.execute(sql).fetchall()]
    finally:
        conn.close()


def _ref(container: Container, at: int = 0) -> tuple[str, int, str, int]:
    note = container.open_points.list().notes[0]
    p = note.points[at]
    return note.note_id, p.position, p.digest, note.rev


def test_what_is_listed(container: Container) -> None:
    done = container.tasks.create("Done elsewhere")
    reopened = container.tasks.create("Reopened")
    container.tasks.move(done.id, status=TaskStatus.DONE)
    gone = container.tasks.create("Gone")
    body = (
        "- [ ] plain\n- [x] ticked\n"
        f"- [ ] tied and done [task](#/task/{done.id})\n"
        f"- [x] tied and open [task](#/task/{reopened.id})\n"
        f"- [ ] task deleted [task](#/task/{gone.id})\n"
    )
    container.notes.create("Meeting", body)
    container.tasks.delete(gone.id)
    assert _texts(container) == ["plain", "tied and open", "task deleted"]
    (note,) = container.open_points.list().notes
    assert [p.task.task_id if p.task else None for p in note.points] == [None, reopened.id, None]


def test_notes_that_do_not_count(container: Container) -> None:
    old = container.notes.create("Old", "- [ ] archived")
    container.note_homes.move([(old.id, placement(NoteHome.ARCHIVE, None))])
    container.notes.create("Form", "- [ ] template", kind=NoteKind.TEMPLATE)
    thrown = container.notes.create("Thrown", "- [ ] trashed")
    container.notes.delete(thrown.id)
    assert _texts(container) == []
    container.notes.restore_deleted(thrown.id)
    assert _texts(container) == ["trashed"]


def test_people_and_projects(container: Container) -> None:
    ana = container.people.add("Ana").person
    bo = container.people.add("Bo").person
    project = container.projects.create("Atlas")
    container.notes.create("Loose", "- [ ] ask [[Bo]]\n- [ ] nobody's")
    body = "With [[Ana]].\n\n- [ ] agenda\n- [ ] [[Bo]] books it\n- [x] [[Bo]] did\n"
    container.notes.create("1:1", body, project_id=project.id)
    # a name in one line is that line's alone; a name in the text is every line's
    assert _texts(container, ana.id) == ["agenda", "Bo books it"]
    assert _texts(container, bo.id) == ["Bo books it", "ask Bo"]
    out = container.open_points.list()
    assert out.people == {ana.id: "Ana", bo.id: "Bo"}
    assert out.projects == {project.id: "Atlas"}
    assert [n.title for n in out.notes] == ["1:1", "Loose"]  # newest first


def test_a_tick_is_one_letter_and_one_save(container: Container) -> None:
    note = container.notes.create("Call", "# A\r\n- [ ] one\r\n- [ ] two  \r\n")
    note_id, position, digest, rev = _ref(container, 1)
    assert container.open_points.tick(note_id, position, digest, rev) == rev + 1
    assert container.notes.get(note.id).body == "# A\r\n- [ ] one\r\n- [x] two  \r\n"
    assert _texts(container) == ["one"]


def test_a_tick_against_a_changed_note_writes_nothing(container: Container) -> None:
    note = container.notes.create("Call", "- [ ] one\n- [ ] two\n")
    stale = _ref(container)
    changed = container.notes.update(note.id, {"body": "- [ ] new first\n- [ ] one\n- [ ] two\n"})
    with pytest.raises(ConflictError):
        container.open_points.tick(*stale)
    with pytest.raises(ConflictError):
        container.open_points.make_task(*stale)
    # the right revision with another line at that place: nothing either
    with pytest.raises(ConflictError):
        container.open_points.tick(note.id, stale[1], stale[2], changed.rev)
    after = container.notes.get(note.id)
    assert (after.body, after.rev) == (changed.body, changed.rev)
    assert container.tasks.find(TaskQuery()) == []


def test_a_task_made_from_a_point(container: Container) -> None:
    note = container.notes.create("Call", "- [ ] send **figures**  \r\n- [ ] two\r\n")
    ref = _ref(container)
    task = container.tasks.get(container.open_points.make_task(*ref).task_id)
    assert (task.title, task.description) == ("send figures", "From the note [[Call]]")
    body = container.notes.get(note.id).body
    assert body == f"- [ ] send **figures** [task](#/task/{task.id})  \r\n- [ ] two\r\n"
    assert "- [ ] send **figures**  \r\n- [ ] two\r\n" in [
        v.body for v in container.notes.versions(note.id)
    ]
    with pytest.raises(ConflictError):
        container.open_points.make_task(*_ref(container))
    assert len(container.tasks.find(TaskQuery())) == 1


def test_a_line_break_in_an_item_is_kept(container: Container) -> None:
    note = container.notes.create("Call", "- [ ] one\\\n  more\n")
    task_id = container.open_points.make_task(*_ref(container)).task_id
    assert container.notes.get(note.id).body == f"- [ ] one [task](#/task/{task_id})\\\n  more\n"
    later = container.tasks.create("Later line")
    container.notes.create("Two", f"- [x] first\\\n  [task](#/task/{later.id})\n")
    assert [p.task.task_id for p in container.open_points.list().notes[0].points if p.task] == [
        later.id
    ]


def _nothing_of(settings: Settings, container: Container, word: str) -> None:
    assert _sql(settings, "SELECT * FROM note_points") == []
    assert _sql(settings, f"SELECT * FROM search_index WHERE body LIKE '%{word}%'") == []
    assert container.open_points.list().notes == []


def test_nothing_of_a_locked_note(
    container: Container, settings: Settings, clock: FixedClock
) -> None:
    container.locks.setup(PASSWORD)
    note = container.notes.create("Secret", "- [ ] zebrawood\n")
    assert _texts(container) == ["zebrawood"]
    container.notes.lock(note.id)
    _nothing_of(settings, container, "zebrawood")
    container.notes.update(note.id, {"body": "- [ ] zebrawood\n- [ ] more zebrawood\n"})
    container.notes.update(note.id, {"tags": ["x"]})
    _nothing_of(settings, container, "zebrawood")
    born = container.notes.create("Born locked", "- [ ] zebrawood too", locked=True)
    container.notes.delete(born.id)
    container.notes.restore_deleted(born.id)
    again = build_container(settings, clock)
    _nothing_of(settings, again, "zebrawood")
    container.notes.remove_lock(note.id)
    assert _texts(container) == ["zebrawood", "more zebrawood"]


def test_search_does_not_hold_the_task_link(container: Container, settings: Settings) -> None:
    t = container.tasks.create("Send")
    note = container.notes.create("Call", f"- [ ] Send figures [task](#/task/{t.id})")
    for change in ({"tags": ["a"]}, {"title": "Call two"}, {"body": note.body + "\nmore"}):
        container.notes.update(note.id, change)
        ((held,),) = _sql(settings, "SELECT body FROM search_index WHERE entity_type = 'note'")
        assert "task" not in held and t.id not in held and "Send figures" in held
    assert all("task](" not in h.snippet for h in container.search("figures"))
    assert [n.id for n in container.notes.find(NoteQuery())] == [note.id]


def test_the_migration_up_down_and_up_with_data(settings: Settings, clock: FixedClock) -> None:
    first = build_container(settings, clock)
    t = first.tasks.create("Send")
    body = f"- [ ] Send [task](#/task/{t.id})\n- [ ] other\n"
    note = first.notes.create("Call", body)
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)

    def indexed() -> str:
        sql = "SELECT body FROM search_index WHERE entity_type = 'note'"
        return str(_sql(settings, sql)[0][0])

    conn = connect(settings.db_path)
    mig.downgrade(conn, migrations, steps=len(migrations) - 43)
    conn.close()
    assert indexed() == body  # as before 0044
    assert _sql(settings, "SELECT name FROM sqlite_master WHERE name = 'note_points'") == []
    conn = connect(settings.db_path)
    mig.upgrade(conn, migrations)
    conn.close()
    again = build_container(settings, clock)
    assert _texts(again) == ["Send", "other"]
    assert t.id not in indexed()
    assert _sql(settings, "SELECT * FROM upgrade_steps") == []
    kept = again.notes.get(note.id)
    assert (kept.body, kept.rev, kept.updated_at) == (note.body, note.rev, note.updated_at)


def test_dates_are_of_the_last_save(container: Container, clock: FixedClock) -> None:
    container.notes.create("Call", "- [ ] a", note_date=date(2020, 1, 1))
    (note,) = container.open_points.list().notes
    assert note.updated_at.startswith(clock.today().isoformat())


def test_a_big_list_is_quick(tmp_path: Path) -> None:
    """5,000 notes with 20,000 points: the list is a few statements, and what it reads grows
    with the lines that may be open, not with the text of the notes."""
    settings = Settings(local_data_dir=tmp_path / "data")
    clock = FixedClock(datetime(2026, 11, 24, 9, tzinfo=timezone.utc))
    container = build_container(settings, clock)
    text = "Some words about the meeting. " * 40
    body = (
        f"# Notes\n\n{text}\n\n- [ ] one\n- [ ] two [[Ana]]\n- [ ] three\n- [ ] four\n- [x] done\n"
    )
    container.people.add("Ana")
    conn = connect(settings.db_path)
    stamp = clock.now().isoformat()
    conn.execute("BEGIN")
    conn.executemany(
        "INSERT INTO notes (id, title, body, kind, project_id, note_date, tags, version,"
        " last_snapshot_at, created_at, updated_at, inline_tags, home, area_id)"
        " VALUES (?,?,?,'meeting',NULL,NULL,'[]',1,NULL,?,?,'[]','inbox',NULL)",
        [(f"{i:032x}", f"Note {i}", body, stamp, stamp) for i in range(5000)],
    )
    conn.execute("INSERT INTO upgrade_steps VALUES ('note_points')")
    conn.execute("COMMIT")
    conn.close()
    assert container.notes.ensure_note_points() == 5000

    steps = rows = statements = 0

    def step() -> int:
        nonlocal steps
        steps += 1
        return 0

    def row(cursor: sqlite3.Cursor, values: tuple[Any, ...]) -> sqlite3.Row:
        nonlocal rows
        rows += 1
        return sqlite3.Row(cursor, values)

    def statement(sql: str) -> None:
        nonlocal statements
        statements += 1

    def counted(path: Path | str) -> sqlite3.Connection:
        made = connect(path)
        made.row_factory = row
        made.set_progress_handler(step, 1000)
        made.set_trace_callback(statement)
        return made

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(sqlite_repos, "connect", counted)
        started = time.process_time()
        out = container.open_points.list()
        took = time.process_time() - started
    print(f"open points: {statements} statements, {rows} rows, {steps}k steps, {took:.3f}s")
    assert sum(len(n.points) for n in out.notes) == 20_000
    # 20,000 lines, 5,000 notes, and the 5,000 lines that name someone
    assert statements <= 12 and rows <= 31_000 and steps <= 900
    assert took < 1.5  # about 0.2 s alone; generous for a busy machine


def _tied(container: Container, extra: str = "") -> tuple[str, str, str]:
    """A line with a task made for it: (note id, task id, the text before)."""
    before = f"- [ ] call Ana  \r\n{extra}- [ ] two\r\n"
    note = container.notes.create("Call", before)
    made = container.open_points.make_task(*_ref(container))
    assert (made.was, made.rev) == ("new", note.rev + 1)
    return note.id, made.task_id, before


@pytest.mark.parametrize("purged", [False, True])
def test_a_line_of_a_deleted_task_is_tied_anew_with_one_link(
    container: Container, purged: bool
) -> None:
    note_id, old, _ = _tied(container)
    container.tasks.delete(old)
    if purged:
        container.tasks.purge(old)
    assert container.open_points.list().notes[0].points[0].task is None
    ref = _ref(container)
    made = container.open_points.make_task(*ref)
    assert made.was == ("purged" if purged else "trash")
    body = container.notes.get(note_id).body
    assert body == f"- [ ] call Ana [task](#/task/{made.task_id})  \r\n- [ ] two\r\n"
    assert container.open_points.list().notes[0].points[0].task is not None
    with pytest.raises(ConflictError):  # a second click makes nothing
        container.open_points.make_task(*ref)
    with pytest.raises(ConflictError):
        container.open_points.make_task(*_ref(container))
    assert [t.id for t in container.tasks.find(TaskQuery())] == [made.task_id]
    # Undo gives back the line with the dead link, byte for byte
    container.open_points.undo_task(note_id, made.task_id, made.rev, made.version)
    assert (
        container.notes.get(note_id).body
        == f"- [ ] call Ana [task](#/task/{old})  \r\n- [ ] two\r\n"
    )


def test_a_dead_link_before_a_good_one_is_only_taken_off(container: Container) -> None:
    good = container.tasks.create("good")
    note = container.notes.create("Call", f"- [ ] a [task](#/task/gone) [task](#/task/{good.id})\n")
    made = container.open_points.make_task(*_ref(container))
    assert (made.was, made.task_id) == ("kept", good.id)
    assert container.notes.get(note.id).body == f"- [ ] a [task](#/task/{good.id})\n"
    assert len(container.tasks.find(TaskQuery())) == 1


def test_undo_leaves_neither_task_nor_link(container: Container, settings: Settings) -> None:
    before = "- [ ] call Ana  \r\n- [ ] two\r\n"
    note = container.notes.create("Call", before)
    made = container.open_points.make_task(*_ref(container))
    container.open_points.undo_task(note.id, made.task_id, made.rev, made.version)
    assert container.notes.get(note.id).body == before
    assert _sql(settings, f"SELECT id FROM tasks WHERE id = '{made.task_id}'") == []


def test_undo_after_more_typing_takes_only_the_link(container: Container) -> None:
    note = container.notes.create("Call", "- [ ] one\n")
    made = container.open_points.make_task(*_ref(container))
    typed = container.notes.get(note.id).body + "typed since\n"
    container.notes.update(note.id, {"body": typed})
    container.tasks.update(made.task_id, {"description": "worked on"})
    container.clock.advance(seconds=5)  # type: ignore[attr-defined]
    container.open_points.undo_task(note.id, made.task_id, made.rev, made.version)
    assert container.notes.get(note.id).body == "- [ ] one\ntyped since\n"
    with pytest.raises(ConflictError):
        container.open_points.undo_task(note.id, made.task_id, made.rev, made.version)


@pytest.mark.parametrize(
    "line", ["  [task](#/task/t{i})\n", "word [task](#/task/t{i}) `code`\n"], ids=["bare", "code"]
)
def test_a_long_paragraph_of_links_is_saved_in_linear_time(container: Container, line: str) -> None:
    note = container.notes.create("Long", "x\n")

    def save(lines: int) -> float:
        body = "- [ ] first\n" + "".join(line.format(i=i) for i in range(lines))
        began = time.process_time()
        container.notes.update(note.id, {"body": body})
        return time.process_time() - began

    save(10)
    assert save(3000) < 1.0
