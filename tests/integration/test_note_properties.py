"""Properties of notes (B-068) through the API: values, conflicts, locks, the trash and Undo."""

from __future__ import annotations

import sqlite3
import time
from contextlib import closing, suppress
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure import migrations
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect

PW = "correct horse"
# typed into a text, a number and a date property: none may stay readable once the note is locked
MARKERS = ("zq-marker-value", "918273645546", "2093-07-23")


def _post(c: TestClient, path: str, body: Any = None, code: int = 0) -> Any:
    r = c.post(path, json=body if body is not None else {})
    assert r.status_code == code if code else r.status_code < 300, r.text
    return r.json() if r.content else None


def _note(c: TestClient, title: str = "Data quality check", **more: Any) -> str:
    return str(_post(c, "/api/notes", {"title": title, "body": "text", **more})["id"])


def _prop(c: TestClient, name: str, type_: str, *options: str) -> dict[str, Any]:
    body = {"name": name, "type": type_, "options": [{"name": o} for o in options]}
    return dict(_post(c, "/api/notes/properties", body))


def _set(c: TestClient, note: str, prop: str, value: Any, was: Any = None, **more: Any) -> Any:
    return c.put(f"/api/notes/{note}/properties/{prop}", json={"value": value, "was": was, **more})


def _values(c: TestClient, note: str) -> dict[str, Any]:
    r = c.get(f"/api/notes/{note}/properties")
    assert r.status_code == 200, r.text
    return dict(r.json()["values"])


def _rows(c: TestClient) -> dict[str, dict[str, Any]]:
    return {r["id"]: r for r in c.get("/api/notes/table").json()}


def _option(prop: dict[str, Any], name: str) -> str:
    return str(next(o["id"] for o in prop["options"] if o["name"] == name))


def _lock_on(c: TestClient) -> None:
    _post(c, "/api/lock/setup", {"password": PW})


def _shut(c: TestClient) -> None:
    _post(c, "/api/lock/lock")


def _open(c: TestClient) -> None:
    _post(c, "/api/lock/unlock", {"password": PW})


def _raw(settings: Settings) -> bytes:
    """The database file and its write-ahead log, as they lie on the disk."""
    files = [settings.db_path, settings.db_path.with_name(settings.db_path.name + "-wal")]
    out = b""
    for f in files:
        with suppress(FileNotFoundError):  # the log can be folded in and gone at any moment
            out += f.read_bytes()
    return out


def _left(settings: Settings) -> list[str]:
    """The markers still on the disk. A background reader can hold up the clean-up of the log for
    a moment; it is done by the next one, so what counts is what stays."""
    end = time.monotonic() + 5
    while (left := [m for m in MARKERS if m.encode() in _raw(settings)]) and time.monotonic() < end:
        time.sleep(0.1)
    return left


def _marked(c: TestClient) -> tuple[str, list[dict[str, Any]]]:
    note = _note(c)
    props = [_prop(c, "Remark", "text"), _prop(c, "Count", "number"), _prop(c, "Due", "date")]
    for prop, value in zip(props, (MARKERS[0], int(MARKERS[1]), MARKERS[2]), strict=True):
        assert _set(c, note, prop["id"], value).status_code == 200
    return note, props


def test_a_value_is_saved_alone_and_a_stale_one_is_not(client: TestClient) -> None:
    status = _prop(client, "Status", "choice", "Not started", "Done")
    new, done = _option(status, "Not started"), _option(status, "Done")
    note = _note(client)
    before = client.get(f"/api/notes/{note}").json()

    assert _set(client, note, status["id"], new).json() == {"value": new}
    stale = _set(client, note, status["id"], done)  # this window still believes it is empty
    assert stale.status_code == 409 and stale.json()["value"] == new
    assert _values(client, note) == {status["id"]: new}
    # the same request again (its answer was lost) is no conflict
    assert _set(client, note, status["id"], new).status_code == 200
    assert _set(client, note, status["id"], done, new).status_code == 200
    assert _set(client, note, status["id"], None, done).json() == {"value": None}
    assert _set(client, note, status["id"], "no such choice").status_code == 422

    after = client.get(f"/api/notes/{note}").json()
    for key in ("rev", "version", "updated_at"):
        assert after[key] == before[key]


def test_the_starters_are_made_once_and_names_stay_unique(client: TestClient) -> None:
    made = _post(client, "/api/notes/properties/starters")
    assert [p["name"] for p in made] == ["Status", "Owner", "Due"]
    assert _post(client, "/api/notes/properties/starters") == []
    _post(client, "/api/notes/properties", {"name": "status", "type": "text"}, 422)
    _post(client, "/api/notes/properties", {"name": "Tags", "type": "text"}, 422)


@pytest.mark.parametrize("when", ["value then lock", "locked then value"])
def test_nothing_of_a_locked_note_stays_readable(
    client: TestClient, settings: Settings, when: str
) -> None:
    _lock_on(client)
    if when == "value then lock":
        note, props = _marked(client)
        assert all(m.encode() in _raw(settings) for m in MARKERS)
        _post(client, f"/api/notes/{note}/lock")
    else:
        note = _note(client)
        _post(client, f"/api/notes/{note}/lock")
        props = [_prop(client, "Remark", "text"), _prop(client, "Count", "number")]
        props.append(_prop(client, "Due", "date"))
        for prop, value in zip(props, (MARKERS[0], int(MARKERS[1]), MARKERS[2]), strict=True):
            assert _set(client, note, prop["id"], value).status_code == 200
    text, count, due = (p["id"] for p in props)
    assert not _left(settings)
    wanted = {text: MARKERS[0], count: int(MARKERS[1]), due: MARKERS[2]}
    assert _values(client, note) == wanted and _rows(client)[note]["values"] == wanted

    _shut(client)
    said = client.get(f"/api/notes/{note}/properties").json()
    assert said == {"locked": True, "sealed": True, "values": {}, "choices": {}}
    assert _rows(client)[note]["sealed"] and _rows(client)[note]["values"] == {}
    assert _set(client, note, text, "x", MARKERS[0]).status_code == 423
    assert client.delete(f"/api/notes/properties/{text}").status_code == 423
    assert client.get(f"/api/notes/properties/{text}/use").status_code == 423

    _open(client)
    assert _values(client, note) == wanted
    client.delete(f"/api/notes/{note}/lock").raise_for_status()
    _shut(client)
    assert _values(client, note) == wanted


def test_the_trash_carries_the_values(client: TestClient, settings: Settings) -> None:
    _lock_on(client)
    note, props = _marked(client)
    locked, _ = _note(client, "Locked one"), None
    assert _set(client, locked, props[0]["id"], "secret").status_code == 200
    _post(client, f"/api/notes/{locked}/lock")
    had = _values(client, note)
    for ident in (note, locked):
        client.delete(f"/api/notes/{ident}").raise_for_status()
    _shut(client)  # restoring a locked note needs no password while nothing was removed
    for ident in (note, locked):
        _post(client, f"/api/notes/trash/{ident}/restore")
    assert _values(client, note) == had
    _open(client)
    assert _values(client, locked) == {props[0]["id"]: "secret"}

    client.delete(f"/api/notes/{note}").raise_for_status()
    client.delete(f"/api/notes/trash/{note}").raise_for_status()
    assert not _left(settings)  # deleted for good


def test_what_was_removed_meanwhile_is_made_again_only_if_needed(client: TestClient) -> None:
    _lock_on(client)
    status = _prop(client, "Status", "choice", "Open", "Done")
    other = _prop(client, "Unused", "text")
    done = _option(status, "Done")
    note, locked = _note(client), _note(client, "Locked one")
    for ident in (note, locked):
        assert _set(client, ident, status["id"], done).status_code == 200
    _post(client, f"/api/notes/{locked}/lock")
    client.delete(f"/api/notes/{note}").raise_for_status()
    client.delete(f"/api/notes/{locked}").raise_for_status()
    client.delete(f"/api/notes/properties/{status['id']}").raise_for_status()
    client.delete(f"/api/notes/properties/{other['id']}").raise_for_status()
    _prop(client, "Status", "number")  # the name is taken meanwhile

    _shut(client)
    _post(client, f"/api/notes/trash/{locked}/restore", code=423)
    _open(client)
    for ident in (note, locked):
        _post(client, f"/api/notes/trash/{ident}/restore")
        assert _values(client, ident) == {status["id"]: done}
    names = [p["name"] for p in client.get("/api/notes/properties").json()]
    assert sorted(names) == ["Status", "Status 2"]


def test_removing_a_property_says_how_many_and_can_be_undone(client: TestClient) -> None:
    _lock_on(client)
    prop = _prop(client, "Client", "text")
    plain, locked = _note(client), _note(client, "Locked one")
    for ident in (plain, locked):
        assert _set(client, ident, prop["id"], "ACME").status_code == 200
    _post(client, f"/api/notes/{locked}/lock")
    assert client.get(f"/api/notes/properties/{prop['id']}/use").json() == {"notes": 2}
    assert client.delete(f"/api/notes/properties/{prop['id']}").json() == {"notes": 2}
    assert _values(client, plain) == {} and client.get("/api/notes/properties").json() == []
    _post(client, f"/api/notes/properties/{prop['id']}/restore")
    assert _values(client, plain) == _values(client, locked) == {prop["id"]: "ACME"}


def test_a_choice_in_use_is_removed_with_what_takes_its_place(client: TestClient) -> None:
    _lock_on(client)
    status = _prop(client, "Status", "choice", "Open", "Waiting", "Done")
    waiting, done = _option(status, "Waiting"), _option(status, "Done")
    notes = [_note(client, f"n{i}") for i in range(3)]
    for ident in notes:
        assert _set(client, ident, status["id"], waiting).status_code == 200
    _post(client, f"/api/notes/{notes[2]}/lock")
    url = f"/api/notes/properties/{status['id']}/options/{waiting}"
    _shut(client)
    _post(client, f"{url}/remove", {"replace_with": done}, 423)
    _open(client)
    got = _post(client, f"{url}/remove", {"replace_with": done})
    assert sorted(got["changed"]) == sorted(notes)
    assert [_values(client, n)[status["id"]] for n in notes] == [done] * 3
    open_ = _option(status, "Open")
    assert _set(client, notes[0], status["id"], open_, done).status_code == 200  # since
    assert _set(client, notes[1], status["id"], waiting, done).status_code == 422

    _post(client, f"{url}/restore", {"notes": got["changed"], "replaced_with": done})
    assert [_values(client, n)[status["id"]] for n in notes] == [open_, waiting, waiting]


def test_text_and_choice_turn_into_each_other_and_other_types_wait(
    client: TestClient, settings: Settings
) -> None:
    _lock_on(client)
    prop = _prop(client, "Client", "text")
    a, b, locked = _note(client, "a"), _note(client, "b"), _note(client, "c")
    for ident, text in ((a, "ACME"), (b, "acme"), (locked, MARKERS[0])):
        assert _set(client, ident, prop["id"], text).status_code == 200
    _post(client, f"/api/notes/{locked}/lock")
    _shut(client)  # sealed values are not rewritten, so this needs no password

    def change(to: str, code: int = 200) -> Any:
        r = client.patch(f"/api/notes/properties/{prop['id']}", json={"type": to})
        assert r.status_code == code, r.text
        return r.json()

    choice = change("choice")
    assert [o["name"] for o in choice["options"]] == ["ACME", "acme"]
    assert _values(client, a) == {prop["id"]: _option(choice, "ACME")}
    assert MARKERS[0] not in str(choice)  # a sealed text never becomes a readable choice
    change("number", 423)
    _open(client)
    change("number", 422)
    assert _values(client, locked) == {prop["id"]: MARKERS[0]}
    change("text")
    assert _values(client, a) == {prop["id"]: "ACME"} and _values(client, b) == {prop["id"]: "acme"}
    assert not change("choice")["options"][0]["gone"]
    change("text")
    for ident in (a, b):
        assert _set(client, ident, prop["id"], None, _values(client, ident)[prop["id"]])
    client.delete(f"/api/notes/{locked}/lock").raise_for_status()
    assert _values(client, locked) == {prop["id"]: MARKERS[0]}


def test_a_note_with_a_value_is_not_thrown_away_as_unused(client: TestClient) -> None:
    prop = _prop(client, "Client", "text")
    note = str(_post(client, "/api/notes", {})["id"])
    assert _set(client, note, prop["id"], "ACME").status_code == 200
    r = client.delete(f"/api/notes/{note}", params={"if_empty": True})
    assert r.status_code < 300 and client.get(f"/api/notes/{note}").status_code == 200


def test_the_table_holds_a_folder_with_its_sub_folders(client: TestClient) -> None:
    top = _post(client, "/api/notes/areas", {"name": "GT"})["id"]
    sub = _post(client, "/api/notes/areas", {"name": "V5 release", "parent_id": top})["id"]
    a = _note(client, "a", home="area", area_id=top)
    b = _note(client, "b", home="area", area_id=sub)
    _note(client, "elsewhere")
    prop = _prop(client, "Due", "date")
    assert _set(client, b, prop["id"], "2026-12-30").status_code == 200
    rows = client.get("/api/notes/table", params={"home": "area", "area_id": top}).json()
    assert {r["id"]: r["values"] for r in rows} == {a: {}, b: {prop["id"]: "2026-12-30"}}

    settings = {
        "mode": "table",
        "columns": [{"id": prop["id"], "width": 160}],
        "sort": {"key": prop["id"], "dir": "desc"},
        "group": None,
        "filters": [{"property": prop["id"], "op": "week", "value": None}],
    }
    client.put(f"/api/notes/tables/area:{top}", json=settings).raise_for_status()
    assert client.get("/api/notes/tables").json() == {f"area:{top}": settings}
    assert client.put("/api/notes/tables/nonsense", json=settings).status_code == 422


def test_values_are_not_searched_or_kept_in_the_history_of_actions(client: TestClient) -> None:
    note = _note(client)
    prop = _prop(client, "Client", "text")
    assert _set(client, note, prop["id"], MARKERS[0]).status_code == 200
    assert client.get("/api/search", params={"q": MARKERS[0]}).json() in ([], {"results": []})
    with client.app.state.container.uow.read() as uow:  # type: ignore[attr-defined]
        kept = uow.conn.execute("SELECT group_concat(details) FROM audit_log").fetchone()[0]
    assert MARKERS[0] not in (kept or "")


def _options(c: TestClient, prop: str) -> list[dict[str, Any]]:
    return next(p for p in c.get("/api/notes/properties").json() if p["id"] == prop)["options"]


def _to(c: TestClient, prop: str, type_: str) -> None:
    c.patch(f"/api/notes/properties/{prop}", json={"type": type_}).raise_for_status()


def _named(c: TestClient, note: str, prop: str) -> tuple[str, str]:
    """(name, colour) of the choice a note shows, as the strip works it out."""
    said = c.get(f"/api/notes/{note}/properties").json()
    value = said["values"][prop]
    known = {o["id"]: o for o in _options(c, prop)}
    option = known.get(value) or said["choices"][prop]
    row = _rows(c)[note]
    assert row["values"][prop] == value and row["choices"] == said["choices"]
    return option["name"], option["color"]


def _container(c: TestClient) -> Any:
    return c.app.state.container  # type: ignore[attr-defined]


def test_a_plain_value_cannot_be_stored_for_a_locked_note(client: TestClient) -> None:
    _lock_on(client)
    prop = _prop(client, "Client", "text")
    note = _note(client)
    _post(client, f"/api/notes/{note}/lock")
    with pytest.raises(sqlite3.IntegrityError), _container(client).uow() as uow:
        uow.note_properties.put(note, prop["id"], "plain")


@pytest.mark.parametrize("locked_when", ["before the removal", "before the undo"])
def test_undo_of_a_removed_choice_never_writes_a_locked_value_plainly(
    client: TestClient, locked_when: str
) -> None:
    _lock_on(client)
    status = _prop(client, "Status", "choice", "Open", "Done")
    done = _option(status, "Done")
    note = _note(client)
    assert _set(client, note, status["id"], done).status_code == 200
    url = f"/api/notes/properties/{status['id']}/options/{done}"
    if locked_when == "before the removal":
        _post(client, f"/api/notes/{note}/lock")
    changed = _post(client, f"{url}/remove", {"replace_with": None})["changed"]
    if locked_when == "before the undo":
        _post(client, f"/api/notes/{note}/lock")
    _shut(client)
    body = {"notes": changed, "replaced_with": None, "name": "Done", "color": "gray"}
    _post(client, f"{url}/restore", body, 423)
    assert _count(client, "note_property_values") == 0
    assert [o["gone"] for o in _options(client, status["id"]) if o["id"] == done] == [True]
    _open(client)
    _post(client, f"{url}/restore", body)
    assert _count(client, "note_property_values") == 0
    assert _values(client, note) == {status["id"]: done}


def _count(c: TestClient, table: str) -> int:
    with _container(c).uow.read() as uow:
        return int(uow.conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0])


def _from_text(c: TestClient, *texts: str) -> tuple[str, list[str]]:
    """A text property turned into a choice, with a note per text."""
    prop = _prop(c, "Client", "text")["id"]
    notes = []
    for i, text in enumerate(texts):
        notes.append(_note(c, f"note {i}"))
        assert _set(c, notes[-1], prop, text).status_code == 200
    _to(c, prop, "choice")
    return prop, notes


def test_a_choice_made_from_a_text_goes_under_the_lock_with_its_note(
    client: TestClient, settings: Settings
) -> None:
    _lock_on(client)
    prop, (a, b, _open_one) = _from_text(client, MARKERS[0], MARKERS[0], "shared")
    colour = _named(client, a, prop)[1]
    _post(client, f"/api/notes/{a}/lock")
    assert [o["name"] for o in _options(client, prop)] == [MARKERS[0], "shared"]  # b says it
    _post(client, f"/api/notes/{b}/lock")
    assert [o["name"] for o in _options(client, prop)] == ["shared"]
    assert MARKERS[0] not in _left(settings)
    for note in (a, b):
        assert _named(client, note, prop) == (MARKERS[0], colour)
    _shut(client)
    assert client.get(f"/api/notes/{a}/properties").json()["choices"] == {}
    assert (
        MARKERS[0]
        not in client.get("/api/notes/properties").text + client.get("/api/notes/table").text
    )
    _open(client)

    # type back to text: the sealed one still says its word
    _to(client, prop, "text")
    assert _values(client, a) == {prop: MARKERS[0]}
    _to(client, prop, "choice")
    assert _named(client, a, prop) == (MARKERS[0], colour)

    # chosen away and back again: nothing forgets the name while the note is locked
    was = _values(client, a)[prop]
    assert _set(client, a, prop, None, was).status_code == 200
    assert _set(client, a, prop, was, None, undo=True).status_code == 200
    assert _named(client, a, prop) == (MARKERS[0], colour)

    for note in (a, b):
        client.delete(f"/api/notes/{note}/lock").raise_for_status()
    assert _values(client, a) == _values(client, b)
    assert _named(client, a, prop) == (MARKERS[0], colour)
    assert _count(client, "note_property_seals") == 0


def test_a_made_choice_and_the_trash(client: TestClient, settings: Settings) -> None:
    _lock_on(client)
    prop, (a, b) = _from_text(client, MARKERS[0], MARKERS[0])
    colour = _named(client, a, prop)[1]
    client.delete(f"/api/notes/{a}").raise_for_status()  # an open note, in the trash
    _post(client, f"/api/notes/{b}/lock")
    assert _options(client, prop) == []
    client.delete(f"/api/notes/{b}").raise_for_status()  # a locked one too
    for note in (b, a):
        _post(client, f"/api/notes/trash/{note}/restore")
        assert _named(client, note, prop) == (MARKERS[0], colour)


def test_a_made_choice_a_person_edits_becomes_their_own(client: TestClient) -> None:
    _lock_on(client)
    prop, (a,) = _from_text(client, "ACME")
    option = _options(client, prop)[0]["id"]
    url = f"/api/notes/properties/{prop}/options/{option}"
    client.patch(url, json={"color": "pink"}).raise_for_status()
    _post(client, f"/api/notes/{a}/lock")
    assert [(o["name"], o["color"]) for o in _options(client, prop)] == [("ACME", "pink")]


def test_undo_of_a_removed_made_choice_after_every_note_was_locked(
    client: TestClient, settings: Settings
) -> None:
    _lock_on(client)
    prop, (a, _b) = _from_text(client, MARKERS[0], "other")
    gone, other = (o["id"] for o in _options(client, prop))
    url = f"/api/notes/properties/{prop}/options/{gone}"
    changed = _post(client, f"{url}/remove", {"replace_with": other})["changed"]
    _post(client, f"/api/notes/{a}/lock")
    assert [o["name"] for o in _options(client, prop)] == ["other"]
    assert MARKERS[0] not in _left(settings)
    body = {"notes": changed, "replaced_with": other, "name": MARKERS[0], "color": "gray"}
    _post(client, f"{url}/restore", body)
    assert _named(client, a, prop)[0] == MARKERS[0]
    assert [o["name"] for o in _options(client, prop)] == ["other"]  # only the locked note has it


@pytest.mark.parametrize("locked", [False, True])
def test_a_note_comes_out_of_the_trash_after_a_downgrade_and_upgrade(
    client: TestClient, settings: Settings, locked: bool
) -> None:
    _lock_on(client)
    prop = _prop(client, "Client", "text")
    note = _note(client)
    assert _set(client, note, prop["id"], "ACME").status_code == 200
    if locked:
        _post(client, f"/api/notes/{note}/lock")
    client.delete(f"/api/notes/{note}").raise_for_status()
    with closing(connect(settings.db_path)) as conn:
        found = migrations.discover(DEFAULT_MIGRATIONS_DIR)
        since = sum(m.version >= 56 for m in found)  # 56 made the properties
        migrations.downgrade(conn, found, since)
        migrations.prepare_database(conn, DEFAULT_MIGRATIONS_DIR, True)
    _post(client, f"/api/notes/trash/{note}/restore")
    assert client.get(f"/api/notes/{note}").status_code == 200
    assert _values(client, note) == {}
    if locked:
        client.delete(f"/api/notes/{note}/lock").raise_for_status()


def _undo(c: TestClient, note: str, prop: str, value: Any, was: Any, choice: Any = None) -> Any:
    body = {"value": value, "was": was, "undo": True, "choice": choice}
    return c.put(f"/api/notes/{note}/properties/{prop}", json=body)


def test_undo_never_stores_a_choice_nobody_can_name(client: TestClient) -> None:
    _lock_on(client)
    status = _prop(client, "Status", "choice", "Open")["id"]
    note = _note(client)
    _post(client, f"/api/notes/{note}/lock")
    assert _undo(client, note, status, "no-such-choice", None).status_code == 422
    assert _values(client, note) == {}


@pytest.mark.parametrize("locked", [False, True])
@pytest.mark.parametrize("to", [None, "other"])
def test_undo_makes_a_made_choice_again_after_a_lock_took_it(
    client: TestClient, settings: Settings, to: str | None, locked: bool
) -> None:
    _lock_on(client)
    prop, (a, _b) = _from_text(client, MARKERS[0], "other")
    word, other = (o["id"] for o in _options(client, prop))
    colour = _options(client, prop)[0]["color"]
    new = other if to else None
    assert _set(client, a, prop, new, word).status_code == 200
    if locked:  # locked only now: its seal never held the word
        _post(client, f"/api/notes/{a}/lock")
    third = _note(client, "third")
    _post(client, f"/api/notes/{third}/lock")  # any lock takes out what no open note has
    assert [o["id"] for o in _options(client, prop)] == [other]
    assert _undo(client, a, prop, word, new).status_code == 422  # without its name: no
    again = {"name": MARKERS[0], "color": colour}
    assert _undo(client, a, prop, word, new, again).status_code == 200
    assert _named(client, a, prop) == (MARKERS[0], colour)
    if locked:
        assert [o["id"] for o in _options(client, prop)] == [other]
        assert MARKERS[0] not in _left(settings)
