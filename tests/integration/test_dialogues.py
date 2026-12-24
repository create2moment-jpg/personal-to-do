"""Reviews and development dialogues (B-180, step 3): nothing typed is lost, what is typed goes
under the lock with the note, the page holds each line once, the period's borders are the owner's
days, and the reading stays small with years on record."""

from __future__ import annotations

import hashlib
import sqlite3
import uuid
from collections.abc import Iterator
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.domain.tasks import TaskStatus
from ppos.infrastructure import sqlite_dialogues, sqlite_repos
from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError, LockedError
from ppos_api.main import create_app
from tests.conftest import NOW
from tests.integration.test_speed import Counter, Work

PASSWORD = "office secret 42"


def new_id() -> str:
    return uuid.uuid4().hex


def occasion(c: Container, day: date = date(2026, 12, 1), **kw: Any) -> str:
    fields: dict[str, Any] = {"title": "Development dialogue", "kind": "development"} | kw
    return c.dialogues.create(new_id(), day=day, **fields)


def done(c: Container, title: str, at: datetime = NOW, **kw: Any) -> str:
    return c.tasks.create(title, status=TaskStatus.DONE, completed_at=at, **kw).id


def bring(c: Container, ident: str, text: str, **kw: Any) -> str:
    item = new_id()
    c.dialogues.add_item(ident, item, "own", text=text, **kw)
    return item


def content(c: Container, ident: str) -> Any:
    found = c.dialogues.get(ident).content
    assert found is not None
    return found


def test_sent_twice_it_is_one_occasion_one_line_and_one_order(container: Container) -> None:
    c = container
    ident = new_id()
    for _ in range(2):
        c.dialogues.create(ident, "Review", "review", date(2026, 12, 1))
    assert [d.id for d, _p in c.dialogues.occasions()] == [ident]
    task = done(c, "Shipped the reranker")
    c.dialogues.change(ident, {"period_to": date(2026, 12, 1)})
    c.dialogues.add_item(ident, new_id(), "task", task)
    c.dialogues.add_item(ident, new_id(), "task", task)  # the same line, chosen again
    mine = bring(c, ident, "Helped Sam")
    bring(c, ident, "Helped Sam again")
    c.dialogues.add_item(ident, mine, "own", text="Helped Sam")
    assert [x.text for x in content(c, ident).items] == [
        "Shipped the reranker",
        "Helped Sam",
        "Helped Sam again",
    ]
    c.dialogues.order_items(ident, [mine])  # an order from a window that knows one line only
    assert next(x.text for x in content(c, ident).items) == "Helped Sam"
    assert len(content(c, ident).items) == 3


def test_a_text_typed_over_an_older_one_is_refused_and_a_removed_line_comes_back(
    container: Container,
) -> None:
    c = container
    ident = occasion(c)
    item = bring(c, ident, "A line")
    c.dialogues.keep_field(ident, "changed", "from window one", item, {"changed": ""})
    with pytest.raises(ConflictError):
        c.dialogues.keep_field(ident, "changed", "from window two", item, {"changed": ""})
    assert content(c, ident).items[0].changed == "from window one"
    token = c.dialogues.delete(ident)
    assert c.dialogues.occasions() == []
    c.dialogues.undo_delete(token)
    assert content(c, ident).items[0].changed == "from window one"


def test_the_page_holds_each_line_once_and_keeps_what_the_owner_wrote(
    container: Container,
) -> None:
    c = container
    ident = occasion(c)
    item = bring(c, ident, "Led the eval work", changed="Releases are trusted now")
    c.dialogues.keep_field(ident, "ask", "What would L5 look like?\n# not a heading")
    c.dialogues.keep_field(ident, "agree", "A conference")
    first = c.dialogues.make_page(ident)
    assert first.added is False and first.undo is None
    body = first.note.body
    assert "- Led the eval work\n  - What it changed: Releases are trusted now" in body
    assert "## Agreed" in body
    assert "- \\# not a heading" in body  # stays a line
    order = [
        "Development dialogue on ",
        "## What I bring",
        "## What I want to ask",
        "## What I want to agree on",
        "## Agreed",
    ]
    assert sorted(order, key=body.index) == order
    again = c.dialogues.make_page(ident)
    assert again.note.body == body and again.note.version == first.note.version

    mine = body.replace("## Agreed\n", "## Agreed\n\n- [ ] Mentor Ana\n\nMy own words.\n")
    c.notes.update(first.note.id, {"body": mine})
    c.dialogues.keep_field(ident, "learned", "Write the metric first", item)
    bring(c, ident, "Fixed the build")
    added = c.dialogues.make_page(ident)
    assert added.added and added.undo is not None and added.note.id == first.note.id
    body = added.note.body
    assert body.count("Led the eval work") == 1 and body.count("Releases are trusted now") == 1
    assert "  - What it changed: Releases are trusted now\n  - What I learned: Write" in body
    assert body.count("Fixed the build") == 1 and body.count("A conference") == 1
    assert "- [ ] Mentor Ana" in body and "My own words." in body
    c.preparation.undo(added.note.id, added.note.rev, added.undo)
    assert c.notes.get(first.note.id).body == mine


def test_the_next_occasion_starts_with_what_was_agreed(container: Container) -> None:
    c = container
    first = occasion(c, date(2026, 6, 1))
    bring(c, first, "Something")
    note = c.dialogues.make_page(first).note
    c.notes.update(note.id, {"body": note.body + "\n- [x] A course\n- [ ] Mentor Ana\n"})
    then = occasion(c, date(2026, 12, 1))
    before = c.dialogues.get(then).before
    assert before is not None and before.id == first
    assert [(a.text, a.state) for a in before.agreements] == [
        ("A course", "done"),
        ("Mentor Ana", "open"),
    ]
    assert c.periods.holds(then) is not None
    d = c.dialogues.get(then).dialogue
    assert d.period_from == date(2026, 6, 2)  # from the day after the one before
    bring(c, then, "New")
    page = c.dialogues.make_page(then).note
    assert "## Agreed last time" in page.body and "- Mentor Ana (open)" in page.body
    c.notes.update(note.id, {"body": note.body + "\n- [x] A course\n- [x] Mentor Ana\n"})
    assert c.dialogues.make_page(then).note.body.count("Mentor Ana") == 1


def stored(settings: Settings) -> str:
    conn = sqlite3.connect(settings.db_path)
    try:
        return "\n".join(str(r) for r in conn.execute("SELECT * FROM dialogues"))
    finally:
        conn.close()


def test_typed_text_goes_under_the_lock_with_the_note(
    container: Container, settings: Settings
) -> None:
    c = container
    ident = occasion(c)
    item = bring(c, ident, "Zqx line", changed="Zqx changed")
    c.dialogues.keep_field(ident, "ask", "Zqx question")
    note = c.dialogues.make_page(ident).note
    words = str(c.export_all._rows.read(timezone.utc, include_locked=True).tables)
    assert all(x in words for x in ("Zqx line", "Zqx changed", "Zqx question"))
    c.locks.setup(PASSWORD)
    c.notes.lock(note.id)
    assert "Zqx" not in stored(settings)
    for path in (settings.db_path, Path(f"{settings.db_path}-wal")):
        assert not path.exists() or b"Zqx" not in path.read_bytes()
    opened = c.dialogues.get(ident)
    assert opened.note.state == "locked" and opened.content and opened.content.ask == "Zqx question"
    with pytest.raises(LockedError):
        c.dialogues.make_page(ident)
    # a save that was on its way from another window: kept, and sealed
    c.dialogues.keep_field(ident, "learned", "Zqx late", item, {"learned": ""})
    assert "Zqx" not in stored(settings)

    c.locks.lock()
    closed = c.dialogues.get(ident)
    assert closed.content is None and closed.dialogue.title == "Development dialogue"
    for refused in (
        lambda: c.dialogues.field(ident, "ask"),
        lambda: c.dialogues.keep_field(ident, "ask", "over it"),
        lambda: c.dialogues.add_item(ident, new_id(), "own", text="x"),
        lambda: c.dialogues.remove_item(ident, item),
    ):
        with pytest.raises(LockedError):
            refused()
    rows = c.export_all._rows.read(timezone.utc, include_locked=True)
    assert "Zqx" not in str(rows.tables)

    c.locks.unlock(PASSWORD)
    assert content(c, ident).items[0].learned == "Zqx late"
    c.notes.remove_lock(note.id)
    c.locks.lock()
    assert content(c, ident).ask == "Zqx question"


def test_a_deleted_occasion_of_a_locked_note_comes_back_sealed(
    container: Container, settings: Settings
) -> None:
    c = container
    ident = occasion(c)
    bring(c, ident, "Zqx line")
    note = c.dialogues.make_page(ident).note
    token = c.dialogues.delete(ident)
    c.locks.setup(PASSWORD)
    c.notes.lock(note.id)
    c.locks.lock()
    with pytest.raises(LockedError):
        c.dialogues.undo_delete(token)
    c.locks.unlock(PASSWORD)
    c.dialogues.undo_delete(token)  # the same Undo, asked again
    assert "Zqx" not in stored(settings)


def test_the_period_holds_the_owners_days_and_no_text_of_a_locked_note(
    container: Container, client: TestClient
) -> None:
    c = container
    c.settings_service.update({"timezone": "Pacific/Auckland"})  # UTC+13 in December
    ident = occasion(
        c, date(2026, 12, 10), period_from=date(2026, 12, 1), period_to=date(2026, 12, 7)
    )
    utc = timezone.utc
    done(c, "first minute", datetime(2026, 11, 30, 11, 0, tzinfo=utc))  # 1 Dec 00:00 there
    done(c, "just before", datetime(2026, 11, 30, 10, 59, tzinfo=utc))
    done(c, "last minute", datetime(2026, 12, 7, 10, 59, tzinfo=utc))
    done(c, "just after", datetime(2026, 12, 7, 11, 0, tzinfo=utc))
    holds = c.periods.holds(ident)
    assert sorted(x.text for p in holds.projects for x in p.lines) == [
        "first minute",
        "last minute",
    ]
    assert sum(holds.projects[0].weeks) == 2
    assert {x.at for p in holds.projects for x in p.lines} == {date(2026, 12, 1), date(2026, 12, 7)}

    note = c.notes.create(title="Zed feedback", body="Zqx secret words", tags=["feedback"])
    c.dialogues.change(ident, {"period_from": date(2026, 11, 1)})
    line = next(x for x in c.periods.holds(ident).feedback)
    c.dialogues.add_item(ident, new_id(), line.kind, line.ref)
    c.notes.update(note.id, {"title": "New title"})
    c.locks.setup(PASSWORD)
    c.notes.lock(note.id)
    assert content(c, ident).items[0].text == "New title"  # never what it was called before
    for path in (f"/api/dialogues/{ident}", f"/api/dialogues/{ident}/holds"):
        assert "Zqx" not in client.get(path).text and "Zed feedback" not in client.get(path).text


def test_what_the_period_holds_is_grouped_and_nothing_is_chosen(container: Container) -> None:
    c = container
    project = c.projects.create("Retrieval")
    goal = c.goals.create("Better search", "year", "2026")
    c.goals.link(goal.id, "project", project.id)
    for i in range(40):
        done(c, f"small {i}", project_id=project.id)
    big = done(c, "the large one", project_id=project.id, estimate_minutes=480)
    sam = c.meetings.people() or []
    c.people.add("Sam")
    sam = c.meetings.people()
    c.tasks.create("Handed one", with_person_id=sam[0].id)
    skill = c.skills.create("Python")
    c.skills.rate(skill.id, 3)
    ident = occasion(c, date(2026, 12, 10), period_to=date(2026, 12, 10))
    holds = c.periods.holds(ident)
    found = holds.projects[0]
    assert found.done == 41 and len(found.lines) == 5 and found.lines[0].ref == big
    assert holds.goals[0].done == 41 and holds.goals[0].goal.tag == "open"
    assert [(p.name, p.total) for p in holds.handed] == [("Sam", 1)]
    assert holds.skills[0].text == "Python: not rated → Practitioner (3)"
    lines, total = c.periods.all_of(ident, project=project.id)
    assert total == 41 and len(lines) == 41
    assert content(c, ident).items == []


def five_years(settings: Settings) -> str:
    """Sixty tasks a week, ten projects, meetings, notes and ratings, five years long."""
    conn = sqlite3.connect(settings.db_path)
    at = lambda days: (NOW - timedelta(days=days)).isoformat()  # noqa: E731
    with conn:
        conn.executemany(
            "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?,?,?,?)",
            [(f"p{i}", f"Project {i}", at(1900), at(1)) for i in range(10)],
        )
        conn.execute(
            "INSERT INTO people (id, name, created_at) VALUES ('h1', 'Sam', ?)", (at(1900),)
        )
        conn.executemany(
            "INSERT INTO tasks (id, title, status, project_id, completed_at, created_at,"
            " updated_at, position, with_person_id, with_since) VALUES (?,?,?,?,?,?,?,?,?,?)",
            [
                (f"t{i}", f"Task {i}", "done", f"p{i % 10}", at(i // 8), at(i // 8 + 3), at(0), i,
                 "h1" if i % 20 == 0 else None, at(i // 8 + 1) if i % 20 == 0 else None)
                for i in range(1825 * 8)
            ],
        )  # fmt: skip
        conn.executemany(
            "INSERT INTO meetings (id, title, start_at, end_at, project_id, project_own, source,"
            " kind, created_at, updated_at) VALUES (?,?,?,?,?,1,'manual','meeting',?,?)",
            [(f"m{i}", "Sync", at(i), at(i), f"p{i % 10}", at(i), at(i)) for i in range(1825)],
        )
    conn.close()
    return "h1"


@pytest.fixture
def counted(
    settings: Settings, clock: FixedClock, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[TestClient, Counter]]:
    app = create_app(settings, clock)
    counter = Counter()
    monkeypatch.setattr(sqlite_repos, "connect", counter.connect)
    headers = {"Authorization": f"Bearer {app.state.api_token}"}
    with TestClient(app, base_url="http://127.0.0.1", headers=headers) as client:
        yield client, counter


def test_the_reading_stays_small_with_five_years_on_record(
    counted: tuple[TestClient, Counter], settings: Settings
) -> None:
    client, counter = counted
    ident = new_id()
    body = {"id": ident, "title": "Review", "kind": "review", "day": "2026-11-24",
            "period_from": "2025-11-25", "period_to": "2026-11-24"}  # fmt: skip
    assert client.post("/api/dialogues", json=body).status_code == 201
    five_years(settings)
    for path in (f"/api/dialogues/{ident}/holds", f"/api/dialogues/{ident}", "/api/dialogues"):
        counter.work = Work()
        answer = client.get(path)
        assert answer.status_code == 200
        assert 0 < counter.work.statements <= 30, counter.work
        # rows: a week of a project at most once, however many years lie behind the period
        assert counter.work.rows <= 1300 and counter.work.ksteps <= 12000, (path, counter.work)
    holds = client.get(f"/api/dialogues/{ident}/holds").json()
    assert sum(p["done"] for p in holds["projects"]) == pytest.approx(365 * 8, abs=16)


def person(c: Container, name: str, days_ago: int = 7) -> str:
    c.meetings.log_call("Catch up", NOW - timedelta(days=days_ago), 30, [name])
    return next(x.id for x in c.meetings.people() if x.name == name)


def test_what_is_kept_for_one_person_reaches_no_other_and_no_sheet(container: Container) -> None:
    c = container
    ana, ben = person(c, "Ana"), person(c, "Ben")
    first = occasion(c, date(2026, 6, 1), person_id=ana)
    bring(c, first, "Zqx about Ana")
    note = c.dialogues.make_page(first).note
    c.notes.update(note.id, {"body": note.body + "\n- [ ] Zqx mentor with [[Ana]] [[Ben]]\n"})
    for other in (
        occasion(c, date(2026, 12, 1), person_id=ben),
        occasion(c, date(2026, 12, 1)),
        occasion(c, date(2026, 12, 1), person_id=ana, kind="review"),
    ):
        assert c.dialogues.get(other).before is None
    same = occasion(c, date(2026, 12, 2), person_id=ana)
    before = c.dialogues.get(same).before
    assert before is not None and before.id == first

    soon = NOW + timedelta(days=2)
    one = c.meetings.schedule("One", soon.date(), "10:00", 30, people=["Ana"])
    team = c.meetings.schedule("Team", soon.date(), "11:00", 30, people=["Ana", "Ben"])
    for meeting in (one, team):
        assert "Zqx" not in str(c.preparation.sheet(meeting.id))
    c.dialogues.delete(first)  # its page stays, and stays off the sheets
    assert "Zqx" not in str(c.preparation.sheet(team.id))

    # Ana is gone: her occasion is taken up by nobody else's, one of nobody's either
    kept = occasion(c, date(2026, 7, 1), person_id=ana)
    nobody = occasion(c, date(2027, 1, 1))
    c.meetings.forget_person(ana)
    found = c.dialogues.get(nobody).before
    assert found is None or found.id != kept
    c.dialogues.change(kept, {"title": "Still editable"})


def body_of(c: Container, note_id: str) -> str:
    return c.notes.get(note_id).body


def test_what_was_taken_out_of_the_page_stays_out_and_what_is_typed_goes_in(
    container: Container,
) -> None:
    c = container
    first = occasion(c, date(2026, 6, 1))
    bring(c, first, "Old")
    old = c.dialogues.make_page(first).note
    c.notes.update(old.id, {"body": old.body + "\n- [ ] Mentor Ana\n"})

    ident = occasion(c, date(2026, 12, 1))
    led = bring(c, ident, "Led the eval work", changed="Releases are trusted")
    bring(c, ident, "Fixed the build", learned="Ask early")
    c.dialogues.keep_field(ident, "ask", "Time for research?\nA course?")
    note = c.dialogues.make_page(ident).note
    body = body_of(c, note.id)
    assert "Mentor Ana (open)" in body
    # the owner removes a line with what stood under it, rewords another and drops two more
    gone = (
        "- Led the eval work\n  - What it changed: Releases are trusted\n",
        "  - What I learned: Ask early\n",
        "- A course?\n",
        "- Mentor Ana (open)\n",
    )
    for piece in gone:
        assert piece in body
        body = body.replace(piece, "")
    body = body.replace("Time for research?", "Research on Fridays?")
    c.notes.update(note.id, {"body": body})

    assert c.dialogues.make_page(ident).note.body == body  # nothing comes back by itself
    out = c.dialogues.get(ident).gone
    assert sorted(g.text for g in out) == [
        "A course?",
        "Led the eval work",
        "Mentor Ana (open)",
        "Time for research?",
        "What I learned: Ask early",
        "What it changed: Releases are trusted",
    ]
    assert not any(g.again for g in out)

    # what is typed now goes in, without bringing back the words that were removed
    c.dialogues.keep_field(ident, "next", "A second reviewer", led)
    made = c.dialogues.make_page(ident)
    assert "A second reviewer" in made.note.body and "Led the eval work" not in made.note.body
    assert made.undo is not None
    c.dialogues.undo_page(ident, made.note.rev, made.undo)
    assert "A second reviewer" not in body_of(c, note.id)
    assert "A second reviewer" in c.dialogues.make_page(ident).note.body  # an Undo is no removal

    # chosen once more, one line: only that one is written
    course = next(g.id for g in out if g.text == "A course?")
    c.dialogues.choose_again(ident, course, True)
    body = c.dialogues.make_page(ident).note.body
    assert body.count("A course?") == 1 and "Mentor Ana" not in body
    assert not any(g.again for g in c.dialogues.get(ident).gone)


def test_a_page_locked_in_another_window_takes_nothing_and_nothing_lies_open(
    container: Container, settings: Settings
) -> None:
    c = container
    ident = occasion(c)
    bring(c, ident, "Zqx line")
    note = c.dialogues.make_page(ident).note
    c.dialogues.keep_field(ident, "ask", "Zqx typed since")
    c.locks.setup(PASSWORD)
    c.notes.lock(note.id)  # the other window: the lock stays open
    with pytest.raises(LockedError):
        c.dialogues.make_page(ident)
    assert "Zqx typed since" not in c.notes.get(note.id).body
    c.dialogues.keep_field(ident, "agree", "Zqx late")
    for path in (settings.db_path, Path(f"{settings.db_path}-wal")):
        assert not path.exists() or b"Zqx" not in path.read_bytes()


def test_a_lock_that_falls_while_the_page_is_being_written(
    container: Container, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    c = container
    c.locks.setup(PASSWORD)
    ident = occasion(c)
    bring(c, ident, "Zqx line")
    create = c.notes.create

    def locked_at_once(**kw: Any) -> Any:  # another window locks the page the moment it is there
        made = create(**kw)
        c.notes.lock(made.id)
        return made

    monkeypatch.setattr(c.notes, "create", locked_at_once)
    note = c.dialogues.make_page(ident).note
    assert "Zqx" not in stored(settings)

    # and between reading the occasion and adding to its page
    stale = content(c, ident)
    stale.ask = "Zqx late"
    with pytest.raises(LockedError):
        c.dialogues._add(ident, note.id, stale, [])
    assert "Zqx late" not in c.notes.get(note.id).body


def test_without_a_person_only_reviews_and_dialogues_carry_on(container: Container) -> None:
    c = container
    for kind, follows in (("development", True), ("review", True), ("other", False)):
        first = occasion(c, date(2026, 6, 1), kind=kind)
        then = occasion(c, date(2026, 12, 1), kind=kind)
        before = c.dialogues.get(then).before
        assert (before is not None and before.id == first) is follows, kind


def test_handed_over_long_ago_and_untouched_is_not_of_the_period(
    container: Container, settings: Settings
) -> None:
    c = container
    ana = person(c, "Ana")
    ids = {t: c.tasks.create(t, with_person_id=ana).id for t in ("old", "old and changed", "new")}
    conn = sqlite3.connect(settings.db_path)
    for title in ("old", "old and changed"):
        conn.execute(
            "UPDATE tasks SET with_since = '2026-01-10T10:00:00+00:00',"
            " created_at = '2026-01-10T10:00:00+00:00', updated_at = ? WHERE id = ?",
            (
                "2026-01-10T10:00:00+00:00" if title == "old" else "2026-11-20T10:00:00+00:00",
                ids[title],
            ),
        )
    conn.commit()
    conn.close()
    ident = occasion(c, period_from=date(2026, 11, 1), period_to=date(2026, 11, 30))
    handed = c.periods.holds(ident).handed
    assert [sorted(x.text for x in p.lines) for p in handed] == [["new", "old and changed"]]
    assert {x.tag for p in handed for x in p.lines} == {"handed"}


def test_a_chosen_task_says_whether_it_is_finished_or_with_whom(container: Container) -> None:
    c = container
    ident = occasion(c)
    finished, with_sam = (
        done(c, "Done one"),
        c.tasks.create("With Sam", with_person_id=person(c, "Sam")).id,
    )
    a, b = new_id(), new_id()
    c.dialogues.add_item(ident, a, "task", finished)
    c.dialogues.add_item(ident, b, "task", with_sam)
    assert c.dialogues.get(ident).sources == {a: "finished task", b: "with Sam"}


def test_a_chosen_note_is_named_only_as_the_lists_name_it(container: Container) -> None:
    c = container
    ident = occasion(c)
    kept = c.notes.create(title="Zqx trashed", tags=["feedback"])
    locked = c.notes.create(title="Secret before")
    for note in (kept, locked):
        c.dialogues.add_item(ident, new_id(), "note", note.id)
    c.locks.setup(PASSWORD)
    c.notes.lock(locked.id)
    c.notes.update(locked.id, {"title": "Shown now"})
    c.notes.delete(kept.id)
    tables = c.export_all._rows.read(timezone.utc, include_locked=True).tables
    rows = str(next(t for t in tables if t.name == "dialogue lines").rows)
    assert "Zqx" not in rows and "Secret before" not in rows
    assert "Shown now" in rows and "no longer here" in rows
    # and the page is not written with a stand-in for the one that is gone
    body = c.dialogues.make_page(ident).note.body
    assert "Shown now" in body and "no longer here" not in body


def test_a_note_line_taken_out_of_the_page_stays_out(container: Container) -> None:
    c = container
    ident = occasion(c)
    said = c.notes.create(title="What Priya said")
    c.dialogues.add_item(ident, new_id(), "note", said.id)
    bring(c, ident, "Mine")
    page = c.dialogues.make_page(ident).note
    c.notes.update(page.id, {"body": page.body.replace("- What Priya said\n", "")})
    assert "Priya" not in c.dialogues.make_page(ident).note.body
    gone = c.dialogues.get(ident).gone
    assert [g.text for g in gone] == ["What Priya said"]
    c.notes.update(said.id, {"title": "What Priya told me"})  # renamed: still the line taken out
    assert "Priya" not in c.dialogues.make_page(ident).note.body
    c.dialogues.choose_again(ident, c.dialogues.get(ident).gone[0].id, True)
    assert c.dialogues.make_page(ident).note.body.count("What Priya told me") == 1


def page(c: Container, ident: str) -> str:
    note = c.dialogues.get(ident).note
    assert note.id
    return c.notes.get(note.id).body


def edit_page(c: Container, ident: str, old: str, new: str) -> None:
    note = c.dialogues.get(ident).note
    assert note.id
    body = page(c, ident)
    assert old in body
    c.notes.update(note.id, {"body": body.replace(old, new, 1)})


def test_a_field_with_two_versions_is_not_written_until_it_is_tidied(container: Container) -> None:
    c = container
    ident = occasion(c)
    two = "Theirs\n\n--- Conflict copy: what you typed here at 1 Dec, kept because of it ---\nMine"
    item = bring(c, ident, "Led the eval work", changed=two, learned="Ship small")
    mine = new_id()
    c.dialogues.add_item(ident, mine, "own", text=two)  # collapsed to one line
    c.dialogues.keep_field(ident, "ask", two)
    c.dialogues.keep_field(ident, "agree", "A course")
    made = c.dialogues.make_page(ident)
    assert sorted(made.left_out) == sorted(
        ["What it changed (Led the eval work)", "a line of your own", "What I want to ask"]
    )
    body = made.note.body
    assert "Conflict copy" not in body and "Theirs" not in body and "Mine" not in body
    assert "What I learned: Ship small" in body and "A course" in body
    c.dialogues.keep_field(ident, "ask", "Theirs and mine")  # tidied
    c.dialogues.keep_field(ident, "changed", "Both", item)
    after = c.dialogues.make_page(ident)
    assert after.left_out == ("a line of your own",)
    assert "Theirs and mine" in after.note.body and "What it changed: Both" in after.note.body


def test_a_rewording_takes_the_place_of_a_line_nobody_touched(container: Container) -> None:
    c = container
    ident = occasion(c)
    item = bring(c, ident, "Led the eval work", changed="Releases are trusted")
    c.dialogues.keep_field(ident, "ask", "What is L5?\nWho decides?")
    c.dialogues.make_page(ident)
    first = page(c, ident)
    c.dialogues.keep_field(ident, "text", "Led the evaluation work", item)
    c.dialogues.keep_field(ident, "changed", "Releases are trusted now", item)
    c.dialogues.keep_field(ident, "ask", "What does L5 look like?\nWho decides?")
    added = c.dialogues.make_page(ident)
    body = added.note.body
    assert body == first.replace("eval work", "evaluation work").replace(
        "are trusted", "are trusted now"
    ).replace("What is L5?", "What does L5 look like?")
    assert c.dialogues.get(ident).older == 0 and c.dialogues.get(ident).gone == []
    assert added.added and added.undo is not None
    c.dialogues.undo_page(ident, added.note.rev, added.undo)
    assert page(c, ident) == first  # exactly what was there
    assert c.dialogues.make_page(ident).note.body == body


def test_a_line_changed_in_the_note_stays_and_is_counted(container: Container) -> None:
    c = container
    ident = occasion(c)
    item = bring(c, ident, "Led the eval work", changed="Releases are trusted")
    c.dialogues.keep_field(ident, "agree", "A course")
    c.dialogues.make_page(ident)
    edit_page(c, ident, "Releases are trusted", "Releases are trusted by all of us")
    edit_page(c, ident, "- A course", "- [x] A course")  # ticked: the owner's
    c.dialogues.keep_field(ident, "changed", "Releases are relied on", item)
    c.dialogues.keep_field(ident, "agree", "A longer course")
    body = c.dialogues.make_page(ident).note.body
    assert "What it changed: Releases are trusted by all of us" in body
    assert "What it changed: Releases are relied on" in body
    assert "- [x] A course" in body and "- A longer course" in body
    assert c.dialogues.get(ident).older == 2
    edit_page(c, ident, "  - What it changed: Releases are trusted by all of us\n", "")
    edit_page(c, ident, "- [x] A course\n", "")
    assert c.dialogues.get(ident).older == 0


def test_no_words_of_what_was_written_are_kept_beside_the_typed_fields(
    container: Container, settings: Settings
) -> None:
    c = container
    note = c.notes.create(title="Old secret title")
    ident = occasion(c)
    c.dialogues.add_item(ident, new_id(), "note", note.id)
    c.dialogues.keep_field(ident, "ask", "Zebra crossing")
    c.dialogues.make_page(ident)
    c.notes.update(note.id, {"title": "New title"})
    c.locks.setup(PASSWORD)
    c.notes.lock(note.id)
    raw = stored(settings)
    assert "old secret title" not in raw.lower()
    assert raw.count("Zebra crossing") == 1  # the field itself, not a second time


def test_two_own_lines_of_the_same_words_keep_their_own_texts(container: Container) -> None:
    c = container
    ident = occasion(c)
    one = bring(c, ident, "Helped Sam", changed="first")
    two = bring(c, ident, "Helped Sam", changed="second")
    body = c.dialogues.make_page(ident).note.body
    line = "- Helped Sam\n  - What it changed: "
    assert f"{line}first\n{line}second" in body
    c.dialogues.keep_field(ident, "learned", "of the second", two)
    c.dialogues.keep_field(ident, "next", "of the first", one)
    body = c.dialogues.make_page(ident).note.body
    assert (
        "- Helped Sam\n  - What it changed: first\n  - What I want next: of the first\n"
        "- Helped Sam\n  - What it changed: second\n  - What I learned: of the second"
    ) in body
    assert c.dialogues.get(ident).gone == []


def test_several_lines_of_a_field_stay_several_lines(container: Container) -> None:
    c = container
    ident = occasion(c)
    item = bring(c, ident, "Led the eval work", changed="one\ntwo", learned="two")
    body = c.dialogues.make_page(ident).note.body
    assert (
        "- Led the eval work\n  - What it changed: one\n    - two\n  - What I learned: two"
    ) in body
    c.dialogues.keep_field(ident, "changed", "one\ntwo\nthree", item)
    body = c.dialogues.make_page(ident).note.body
    assert "  - What it changed: one\n    - two\n    - three\n  - What I learned: two" in body
    assert body.count("three") == 1 and c.dialogues.make_page(ident).note.body == body


def test_an_earlier_one_that_lies_ahead_does_not_shorten_the_period(
    container: Container,
) -> None:
    c = container
    occasion(c, date(2027, 3, 1))
    ahead = occasion(c, date(2027, 6, 1))
    d = c.dialogues.get(ahead).dialogue
    assert (d.period_to - d.period_from).days == 364


def test_a_reworded_item_with_several_lines_is_not_written_on_every_press(
    container: Container,
) -> None:
    c = container
    ident = occasion(c)
    item = bring(c, ident, "Led the eval work")
    c.dialogues.make_page(ident)
    edit_page(c, ident, "Led the eval work", "Led the evaluation, in my words")
    c.dialogues.keep_field(ident, "changed", "faster\nand safer", item)
    body = c.dialogues.make_page(ident).note.body
    for _ in range(3):
        assert c.dialogues.make_page(ident).note.body == body
    assert body.count("and safer") == 1
    assert "- What it changed: faster\n  - and safer" in body


def test_a_rewording_leaves_what_was_written_under_agreed(container: Container) -> None:
    c = container
    ident = occasion(c)
    c.dialogues.keep_field(ident, "ask", "Who decides?")
    c.dialogues.keep_field(ident, "agree", "A course")
    c.dialogues.make_page(ident)
    note = c.dialogues.get(ident).note
    assert note.id
    # in the conversation: the same words, typed below; and one line moved down there
    moved = page(c, ident).replace("- Who decides?", "- gone")
    c.notes.update(note.id, {"body": f"{moved}\nA course\n\n- A course\n- Who decides?\n"})
    # moved there too
    edit_page(c, ident, "agree on\n- A course\n", "agree on\n")
    agreed_before = page(c, ident).split("## Agreed\n")[1]
    c.dialogues.keep_field(ident, "agree", "A longer course")
    c.dialogues.keep_field(ident, "ask", "Who decides it?")
    body = c.dialogues.make_page(ident).note.body
    assert body.split("## Agreed\n")[1] == agreed_before


def test_what_was_written_cannot_be_recognised_without_the_occasions_key(
    container: Container, settings: Settings
) -> None:
    c = container
    one, two = occasion(c), occasion(c, date(2026, 12, 2), kind="other")
    for ident in (one, two):
        c.dialogues.keep_field(ident, "ask", "Who decides?")
        c.dialogues.make_page(ident)
    a, b = content(c, one), content(c, two)
    plain = hashlib.sha256(b"Who decides?").hexdigest()[:16]
    assert a.salt and b.salt and a.salt != b.salt
    assert a.written[0][1] != b.written[0][1]
    assert plain not in stored(settings)


def test_the_page_and_what_marks_it_are_stored_together(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    c = container
    ident = occasion(c)
    c.dialogues.keep_field(ident, "ask", "Who decides?")

    def fail(*_a: object) -> None:
        raise RuntimeError("the disk")

    monkeypatch.setattr(sqlite_dialogues.SqliteDialogueRepository, "put", fail)
    with pytest.raises(RuntimeError):
        c.dialogues.make_page(ident)
    with c.uow.read() as uow:
        assert [t for _i, t, _k, _u in uow.notes.titles()] == []
