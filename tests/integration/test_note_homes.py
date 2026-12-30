"""Every note has exactly one home, and moving it never loses or changes the note (B-073)."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container
from ppos.domain.note_homes import NoteHome, Placement
from ppos.domain.notes import NoteKind, preview
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.backup import create_backup, export_json, restore_backup
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock
from ppos.shared.errors import NotFoundError, ValidationError

PW = "correct horse"


def _make(client: TestClient, title: str, **data: object) -> str:
    r = client.post("/api/notes", json={"title": title, **data})
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def _where(client: TestClient, note_id: str) -> tuple[str, str | None, str | None]:
    n = client.get(f"/api/notes/{note_id}").json()
    return n["home"], n["project_id"], n["area_id"]


def _move(client: TestClient, ids: list[str], **to: object) -> dict:  # type: ignore[type-arg]
    r = client.post("/api/notes/move", json={"items": [{"id": i, **to} for i in ids]})
    assert r.status_code == 200, r.text
    return r.json()  # type: ignore[no-any-return]


# ------------------------------------------------------------------ migration
def _before_homes(tmp_path: Path) -> tuple[sqlite3.Connection, list[mig.Migration], mig.Migration]:
    conn = connect(tmp_path / "old.db")
    migrations = mig.discover(DEFAULT_MIGRATIONS_DIR)
    mine = next(m for m in migrations if m.name == "note_homes")
    mig.upgrade(conn, migrations, target=mine.version - 1)
    return conn, migrations, mine


def test_migration_gives_each_note_a_home_and_changes_nothing_else(tmp_path: Path) -> None:
    conn, migrations, mine = _before_homes(tmp_path)
    t = "2026-01-01T00:00:00+00:00"
    conn.execute(
        "INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p', 'P', ?, ?)", (t, t)
    )
    for nid, kind, project, locked in [
        ("a", "general", "p", 0),
        ("b", "journal", None, 0),
        ("c", "template", None, 0),
        ("d", "general", "p", 1),
    ]:
        conn.execute(
            "INSERT INTO notes (id, title, body, kind, project_id, tags, version, created_at,"
            " updated_at, locked, rev) VALUES (?,?,?,?,?,'[\"x\"]',3,?,?,?,7)",
            (nid, f"T{nid}", f"zebra {nid}", kind, project, t, t, locked),
        )
        conn.execute("INSERT INTO note_versions VALUES (?,3,'T','old',?,'')", (nid, t))
    before = [dict(r) for r in conn.execute("SELECT * FROM notes ORDER BY id")]
    found = "SELECT count(*) FROM search_index WHERE search_index MATCH 'zebra'"
    hits = conn.execute(found).fetchone()[0]

    mig.upgrade(conn, migrations, target=mine.version)
    after = [dict(r) for r in conn.execute("SELECT * FROM notes ORDER BY id")]
    assert [n["home"] for n in after] == ["project", "inbox", "inbox", "project"]
    assert [{k: v for k, v in n.items() if k in before[0]} for n in after] == before
    assert conn.execute(found).fetchone()[0] == hits

    # a note deleted while homes existed can still be restored after going back
    conn.execute(
        "INSERT INTO note_trash VALUES ('z','Z',?,?)",
        (t, '{"note":{"id":"z","title":"Z","home":"area","area_id":"q"},"versions":[]}'),
    )
    mig.downgrade(conn, migrations)
    assert [dict(r) for r in conn.execute("SELECT * FROM notes ORDER BY id")] == before
    assert conn.execute("SELECT count(*) FROM note_versions").fetchone()[0] == 4
    payload = conn.execute("SELECT payload FROM note_trash").fetchone()[0]
    assert payload == '{"note":{"id":"z","title":"Z"},"versions":[]}'
    mig.upgrade(conn, migrations, target=mine.version)
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    conn.close()


# ------------------------------------------------------------------ where notes land
def test_new_notes_land_in_the_inbox_unless_told_otherwise(client: TestClient) -> None:
    p = client.post("/api/projects", json={"name": "Website"}).json()["id"]
    a = client.post("/api/notes/areas", json={"name": "Career"}).json()["id"]
    assert _where(client, _make(client, "one")) == ("inbox", None, None)
    assert _where(client, _make(client, "two", project_id=p)) == ("project", p, None)
    assert _where(client, _make(client, "three", home="area", area_id=a)) == ("area", None, a)
    assert _where(client, _make(client, "four", home="library")) == ("library", None, None)
    # half a home is refused, and so is a place that does not exist
    assert client.post("/api/notes", json={"title": "x", "home": "area"}).status_code == 422
    r = client.post("/api/notes", json={"title": "x", "home": "area", "area_id": "nope"})
    assert r.status_code == 404
    journal = client.post("/api/days/2026-11-24/journal").json()
    assert journal["home"] == "inbox"

    # the older way to give a note a project (PATCH project_id) moves it there, and back
    n = _make(client, "five")
    client.patch(f"/api/notes/{n}", json={"project_id": p})
    assert _where(client, n) == ("project", p, None)
    client.patch(f"/api/notes/{n}", json={"project_id": None})
    assert _where(client, n) == ("inbox", None, None)


def test_a_move_changes_only_the_home_and_undo_puts_everything_back(client: TestClient) -> None:
    p = client.post("/api/projects", json={"name": "Website"}).json()["id"]
    a = client.post("/api/notes/areas", json={"name": "Career"}).json()["id"]
    ids = [
        _make(client, "in", body="text"),
        _make(client, "proj", project_id=p),
        _make(client, "area", home="area", area_id=a),
    ]
    full = [client.get(f"/api/notes/{i}").json() for i in ids]
    gone = _make(client, "gone")
    client.delete(f"/api/notes/{gone}")

    r = _move(client, [*ids, gone], home="library")
    assert r["moved"] == 3 and r["missing"] == [gone]
    assert {_where(client, i) for i in ids} == {("library", None, None)}
    now = client.get(f"/api/notes/{ids[0]}").json()
    assert {k for k in now if now[k] != full[0][k]} == {"home"}  # rev, version, date: untouched

    client.post("/api/notes/move", json={"items": r["before"], "undo": True})
    assert [client.get(f"/api/notes/{i}").json() for i in ids] == full


def test_a_move_is_all_or_nothing(client: TestClient) -> None:
    a, b = _make(client, "a"), _make(client, "b")
    r = client.post(
        "/api/notes/move",
        json={
            "items": [
                {"id": a, "home": "library"},
                {"id": b, "home": "project", "project_id": "nope"},
            ]
        },
    )
    assert r.status_code == 404
    assert _where(client, a) == ("inbox", None, None)


def test_undo_brings_back_all_it_can(client: TestClient) -> None:
    """One old place is gone: that note goes to the Inbox, the others go back."""
    area = client.post("/api/notes/areas", json={"name": "Gone"}).json()["id"]
    a, b = _make(client, "a", home="area", area_id=area), _make(client, "b", home="library")
    old = _make(client, "old", home="area", area_id=area)
    _move(client, [old], home="archive")
    done = _move(client, [a, b, old], home="inbox")
    client.post(f"/api/notes/areas/{area}/delete", json={})
    r = client.post("/api/notes/move", json={"items": done["before"], "undo": True})
    assert r.status_code == 200, r.text
    assert r.json()["inbox"] == [a]
    assert _where(client, a) == ("inbox", None, None)
    assert _where(client, b) == ("library", None, None)
    assert _where(client, old) == ("archive", None, None)


def test_more_than_5000_notes_move_in_one_step(client: TestClient) -> None:
    n = _make(client, "n")
    items = [{"id": f"gone{i}", "home": "library"} for i in range(6000)]
    r = client.post("/api/notes/move", json={"items": [*items, {"id": n, "home": "library"}]})
    assert r.status_code == 200 and r.json()["moved"] == 1 and len(r.json()["missing"]) == 6000


def test_typing_in_an_open_editor_survives_a_move(client: TestClient) -> None:
    n = client.post("/api/notes", json={"title": "Draft", "body": "one"}).json()
    _move(client, [n["id"]], home="library")
    r = client.patch(f"/api/notes/{n['id']}", json={"body": "one two", "base_rev": n["rev"]})
    assert r.status_code == 200 and r.json()["home"] == "library"  # no conflict, home kept


def test_the_archive_remembers_where_a_note_came_from(client: TestClient) -> None:
    a = client.post("/api/notes/areas", json={"name": "Health"}).json()["id"]
    n, plain = _make(client, "n", home="area", area_id=a), _make(client, "plain")
    first = _move(client, [n], home="archive")
    assert _where(client, n) == ("archive", None, a)
    # undoing a later move of a note archived from the Inbox does not invent an origin
    _move(client, [plain], home="archive")
    r = _move(client, [plain], home="area", area_id=a)
    client.post("/api/notes/move", json={"items": r["before"], "undo": True})
    assert _where(client, plain) == ("archive", None, None)
    client.post("/api/notes/move", json={"items": first["before"], "undo": True})
    assert _where(client, n) == ("area", None, a)


# ------------------------------------------------------------------ projects
def test_archiving_a_project_only_offers_to_archive_its_notes(client: TestClient) -> None:
    p = client.post("/api/projects", json={"name": "Website"}).json()["id"]
    n = _make(client, "n", project_id=p)
    client.patch(f"/api/projects/{p}", json={"status": "archived"})
    assert _where(client, n) == ("project", p, None)  # not by itself
    homes = client.get("/api/notes/homes").json()
    assert [(x["id"], x["count"], x["status"]) for x in homes["projects"]] == [(p, 1, "archived")]
    r = client.post(f"/api/notes/projects/{p}/archive").json()
    assert r["moved"] == 1 and _where(client, n) == ("archive", p, None)
    assert client.get("/api/notes/homes").json()["projects"] == []  # archived and empty: hidden
    client.post("/api/notes/move", json={"items": r["before"], "undo": True})
    assert _where(client, n) == ("project", p, None)


def test_deleting_a_project_leaves_its_notes_in_the_inbox(client: TestClient) -> None:
    p = client.post("/api/projects", json={"name": "Website"}).json()["id"]
    n, old = _make(client, "n", project_id=p), _make(client, "old", project_id=p)
    _move(client, [old], home="archive")
    client.delete(f"/api/projects/{p}")
    assert _where(client, n) == ("inbox", None, None)
    assert _where(client, old) == ("archive", None, None)


# ------------------------------------------------------------------ areas
def test_area_rules(container: Container) -> None:
    h = container.note_homes
    career = h.add_area(" Career  growth ")
    assert career.name == "Career growth"
    with pytest.raises(ValidationError):
        h.add_area("career GROWTH")  # the same name side by side
    level = career
    for name in ("one", "two", "three"):
        level = h.add_area(name, level.id)
    with pytest.raises(ValidationError):
        h.add_area("four", level.id)  # an area and three levels of sub-folders
    with pytest.raises(ValidationError):
        h.update_area(career.id, {"parent_id": level.id})  # into itself
    other = h.add_area("Team")
    with pytest.raises(ValidationError):
        h.update_area(career.id, {"parent_id": other.id})  # its sub-folders would be too deep
    h.update_area(level.id, {"parent_id": other.id, "name": "Moved"})
    n = container.notes.create("x", home=NoteHome.AREA, area_id=level.id)
    assert h.labels([n.id]) == {n.id: "Folders › Team › Moved"}
    with pytest.raises(NotFoundError):
        h.update_area("nope", {"name": "x"})


def test_deleting_an_area_asks_where_its_notes_go_and_can_be_undone(client: TestClient) -> None:
    top = client.post("/api/notes/areas", json={"name": "Career"}).json()["id"]
    sub = client.post("/api/notes/areas", json={"name": "Feedback", "parent_id": top}).json()["id"]
    a = _make(client, "a", home="area", area_id=top)
    b = _make(client, "b", home="area", area_id=sub)
    old = _make(client, "old", home="area", area_id=sub)
    _move(client, [old], home="archive")
    r = client.post(f"/api/notes/areas/{top}/delete", json={})
    assert r.status_code == 422 and _where(client, a) == ("area", None, top)
    r = client.post(f"/api/notes/areas/{top}/delete", json={"to": {"home": "area", "area_id": sub}})
    assert r.status_code == 422  # not into what is being deleted
    r = client.post(f"/api/notes/areas/{top}/delete", json={"to": {"home": "library"}})
    done = r.json()
    assert _where(client, a) == _where(client, b) == ("library", None, None)
    assert _where(client, old) == ("archive", None, None)
    assert client.get("/api/notes/homes").json()["areas"] == []

    r = client.post(
        "/api/notes/areas/restore", json={"areas": done["areas"], "before": done["before"]}
    )
    assert r.status_code == 200, r.text
    assert _where(client, a) == ("area", None, top) and _where(client, b) == ("area", None, sub)
    assert _where(client, old) == ("archive", None, sub)
    areas = client.get("/api/notes/homes").json()["areas"]
    assert [(x["name"], x["parent_id"], x["count"]) for x in areas] == [
        ("Career", None, 1),
        ("Feedback", top, 1),
    ]
    # an empty area goes without a question
    empty = client.post("/api/notes/areas", json={"name": "Empty"}).json()["id"]
    assert client.post(f"/api/notes/areas/{empty}/delete", json={}).status_code == 200


def test_a_home_is_never_lost_even_when_an_area_row_vanishes(container: Container) -> None:
    area = container.note_homes.add_area("Career")
    n = container.notes.create("x", home=NoteHome.AREA, area_id=area.id)
    with container.uow() as uow:
        uow.note_homes.delete_area(area.id)  # past the service, as a stray script would
        uow.commit()
    assert container.notes.get(n.id).home == "inbox"


# ------------------------------------------------------------------ trash and lock
def test_a_restored_note_goes_back_home_or_to_the_inbox(client: TestClient) -> None:
    p = client.post("/api/projects", json={"name": "Website"}).json()["id"]
    a = client.post("/api/notes/areas", json={"name": "Career"}).json()["id"]
    in_project = _make(client, "p", project_id=p)
    in_area = _make(client, "a", home="area", area_id=a)
    again = _make(client, "again", home="area", area_id=a)
    for i in (in_project, in_area, again):
        client.delete(f"/api/notes/{i}")
    r = client.post(f"/api/notes/trash/{again}/restore")
    assert r.json()["home"] == "area" and r.json()["area_id"] == a
    client.delete(f"/api/projects/{p}")
    client.post(f"/api/notes/areas/{a}/delete", json={"to": {"home": "inbox"}})
    for i in (in_project, in_area):  # their home is gone: the note is not
        assert client.post(f"/api/notes/trash/{i}/restore").status_code == 200
        assert _where(client, i) == ("inbox", None, None)


def test_a_note_deleted_before_homes_existed_can_be_restored(container: Container) -> None:
    p = container.projects.create("Website")
    n = container.notes.create("old", project_id=p.id)
    container.notes.delete(n.id)
    with container.uow() as uow:
        uow.conn.execute(  # type: ignore[attr-defined]
            "UPDATE note_trash SET payload ="
            " json_remove(payload, '$.note.home', '$.note.area_id', '$.note.opened_at')"
        )
        uow.commit()
    back = container.notes.restore_deleted(n.id)
    assert (back.home, back.project_id) == ("project", p.id)


def test_a_locked_note_moves_without_the_password_and_stays_sealed(container: Container) -> None:
    c = container
    c.locks.setup(PW)
    n = c.notes.create("Secret", "the zebra text")
    c.notes.lock(n.id)
    c.locks.lock()
    c.note_homes.move([(n.id, Placement(NoteHome.LIBRARY))])
    assert c.notes.get(n.id).sealed and c.notes.get(n.id).home == "library"
    rows, _ = c.notes.page(NoteQuery())
    assert rows[0].locked and rows[0].preview == ""
    assert c.notes.page(NoteQuery(text="zebra"))[1] == 0
    c.locks.unlock(PW)
    assert c.notes.get(n.id).body == "the zebra text"


# ------------------------------------------------------------------ names, search, backup
def test_homes_can_be_renamed_and_search_says_where_a_note_is(client: TestClient) -> None:
    a = client.post("/api/notes/areas", json={"name": "Career"}).json()["id"]
    _make(client, "Zebra plan", home="area", area_id=a)
    r = client.put("/api/notes/homes/area/name", json={"name": "  Life   topics "})
    assert {h["home"]: h["name"] for h in r.json()["homes"]}["area"] == "Life topics"
    hit = client.get("/api/search", params={"q": "zebra"}).json()[0]
    assert hit["home"] == "Life topics › Career"
    assert client.put("/api/notes/homes/inbox/name", json={"name": "library"}).status_code == 422
    r = client.put("/api/notes/homes/area/name", json={"name": ""})
    assert {h["home"]: h["name"] for h in r.json()["homes"]}["area"] == "Folders"
    task = client.post("/api/tasks", json={"title": "Zebra task"})
    assert task.status_code == 201
    hits = client.get("/api/search", params={"q": "zebra task"}).json()
    assert [h["home"] for h in hits if h["entity_type"] == "task"] == [None]


def test_homes_survive_backup_restore_and_export(
    settings: Settings, container: Container, tmp_path: Path
) -> None:
    c = container
    area = c.note_homes.add_area("Career")
    c.note_homes.rename_home(NoteHome.INBOX, "New")
    n = c.notes.create("x", home=NoteHome.AREA, area_id=area.id)
    backup = create_backup(settings)
    c.note_homes.move([(n.id, Placement(NoteHome.ARCHIVE))])
    export = export_json(settings, tmp_path / "e.json").read_text(encoding="utf-8")
    assert '"note_areas"' in export and '"note_views"' in export
    restore_backup(settings, backup.path, force=True)
    from ppos.bootstrap import build_container

    again = build_container(settings, FixedClock(c.clock.now()))
    assert again.notes.get(n.id).home == "area"
    assert again.note_homes.labels([n.id]) == {n.id: "Folders › Career"}
    assert again.note_homes.overview().names[NoteHome.INBOX] == "New"


def test_templates_and_kinds_keep_working_in_any_home(container: Container) -> None:
    c = container
    t = c.notes.create("Standup", "Hello {{title}}", kind=NoteKind.TEMPLATE, home=NoteHome.LIBRARY)
    made = c.notes.from_template(t.id, "Monday")
    assert (made.body, made.home) == ("Hello Monday", "inbox")
    assert [n.id for n in c.notes.page(NoteQuery(kind=NoteKind.TEMPLATE))[0]] == [t.id]


# ------------------------------------------------------------------ preview
@pytest.mark.parametrize(
    ("text", "want"),
    [
        (
            "# Title\n\nFirst **bold** line\n- [ ] do [[Plan|the plan]]",
            "First bold line do the plan",
        ),
        ("---\na: 1\n---\nBody", "Body"),
        ("---\na: 1\n" + "b: 2\n" * 5, ""),  # front matter longer than what was read
        (
            "> \\[!tip\\] Use snake_case_names\n\n```py\nx = 1\n```",
            "[!tip] Use snake_case_names x = 1",
        ),
        ("![shot](/api/x.png) see [docs](https://e.org)", "shot see docs"),
        ("| a | b |\n|---|---|\n| 1 | 2 |", "| a | b | | 1 | 2 |"),
    ],
)
def test_preview_is_plain_text(text: str, want: str) -> None:
    assert preview(text, "Title") == want


def test_preview_is_short() -> None:
    assert len(preview("word " * 300)) <= 240
