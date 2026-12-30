"""Properties of notes (B-068) through the API: values, conflicts, locks, the trash and Undo."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure.config import Settings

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
    return b"".join(f.read_bytes() for f in files if f.exists())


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
    assert not [m for m in MARKERS if m.encode() in _raw(settings)]
    wanted = {text: MARKERS[0], count: int(MARKERS[1]), due: MARKERS[2]}
    assert _values(client, note) == wanted and _rows(client)[note]["values"] == wanted

    _shut(client)
    said = client.get(f"/api/notes/{note}/properties").json()
    assert said == {"locked": True, "sealed": True, "values": {}}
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
    assert not [m for m in MARKERS if m.encode() in _raw(settings)]  # deleted for good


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
