"""Earlier versions of a board (B-158): when one is kept, the lock, pictures, trash, export."""

from __future__ import annotations

import base64
import json
import logging
import sqlite3
import time
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.cli import main
from ppos.domain.board_versions import unpack_items, what_changed
from ppos.domain.pictures import on_board
from ppos.infrastructure import migrations as mig
from ppos.infrastructure.backup import create_backup, export_json, restore_backup
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from ppos.infrastructure.sqlite_board_versions import SqliteBoardVersionRepository as Stored
from ppos.shared.clock import FixedClock
from ppos.shared.errors import LockedError, NotFoundError, ValidationError
from tests.integration.test_leftovers import left, readable, words
from tests.integration.test_lock_pictures import PW, board_with, files, finish, name_of, png, trace


def sticky(n: int, text: str | None = None, **more: Any) -> dict[str, Any]:
    text = f"Note {n}" if text is None else text
    return {"id": f"s{n}", "kind": "sticky", "x": n, "y": 0, "w": 9, "h": 9, "text": text} | more


def board(c: Container, n: int = 3) -> str:
    b = c.boards.create("Plan")
    c.boards.apply_changes(b.id, [sticky(i) for i in range(n)], [])
    return b.id


def reasons(c: Container, board_id: str) -> list[str]:
    return [v.reason for v in c.boards.versions.all(board_id)]


def texts(c: Container, board_id: str, number: int) -> list[str]:
    return [i["text"] for i in c.boards.versions.get(board_id, number).items]


# ------------------------------------------------------------------------- when one is kept
def test_ordinary_saves_keep_nothing_and_a_pause_keeps_one(
    container: Container, clock: FixedClock
) -> None:
    c, b = container, board(container)
    for i in range(20):
        clock.advance(minutes=1)
        c.boards.apply_changes(b, [{"id": "s0", "text": f"typing {i}"}], [])
    assert reasons(c, b) == []
    clock.advance(minutes=31)
    c.boards.apply_changes(b, [{"id": "s1", "text": "after lunch"}], [])
    c.boards.apply_changes(b, [], ["s2"])
    (v,) = c.boards.versions.all(b)
    assert (v.reason, v.items, v.name, v.changes) == ("pause", 3, "", "")
    assert texts(c, b, v.number) == ["typing 19", "Note 1", "Note 2"]  # as it was before


def test_deletions_after_a_pause_keep_one_version_not_one_each(
    container: Container, clock: FixedClock
) -> None:
    c, b = container, board(container, 12)
    clock.advance(hours=1)
    for i in range(3):  # nothing on the board gets a newer date by this
        c.boards.apply_changes(b, [], [f"s{i}"])
        clock.advance(minutes=2)
    assert reasons(c, b) == ["pause"]


def test_long_work_without_a_pause_keeps_one_now_and_then(
    container: Container, clock: FixedClock
) -> None:
    c, b = container, board(container)
    for i in range(30):  # five hours
        clock.advance(minutes=10)
        c.boards.apply_changes(b, [{"id": "s0", "text": f"{i}"}], [])
    assert reasons(c, b) == ["work", "work"]


def test_a_look_around_or_a_new_title_is_no_change(container: Container, clock: FixedClock) -> None:
    c, b = container, board(container)
    clock.advance(hours=1)
    c.boards.update(b, {"viewport": {"x": 1, "y": 2, "zoom": 1}})
    c.boards.update(b, {"title": "Other"})
    assert reasons(c, b) == []
    c.boards.apply_changes(b, [{"id": "s0", "text": "now"}], [])
    assert reasons(c, b) == ["pause"]  # looking at it first did not hide the pause


def test_large_deletions(container: Container, clock: FixedClock) -> None:
    c, b = container, board(container, 100)
    c.boards.apply_changes(b, [], ["s0", "s1", "s2", "s3"])
    assert reasons(c, b) == []
    c.boards.apply_changes(b, [], [f"s{i}" for i in range(4, 40)])
    c.boards.apply_changes(b, [], [f"s{i}" for i in range(40, 80)])  # its second request
    (v,) = c.boards.versions.all(b)
    assert (v.reason, v.items) == ("delete", 96)
    clock.advance(minutes=5)
    c.boards.apply_changes(b, [], [f"s{i}" for i in range(80, 90)])  # half of what is left
    assert reasons(c, b) == ["delete", "delete"]


def test_what_a_save_is_for(client: TestClient) -> None:
    b = client.post("/api/boards", json={"title": "T"}).json()["id"]

    def save(keep: str | None, *upserts: dict[str, Any], deletes: tuple[str, ...] = ()) -> int:
        body = {"upserts": upserts, "deletes": deletes} | ({"keep": keep} if keep else {})
        return client.post(f"/api/boards/{b}/changes", json=body).status_code

    assert save("tidy", sticky(1)) == 200  # an empty board is nothing to keep
    assert client.get(f"/api/boards/{b}/versions").json() == []
    assert save(None, *(sticky(i) for i in range(2, 30))) == 200
    assert save("tidy", {"id": "s1", "x": 50}) == 200
    assert save("draw", sticky(40)) == 200
    assert save("restore", {"id": "s1", "x": 60}) == 200
    assert save(None, deletes=tuple(f"s{i}" for i in range(2, 29))) == 200  # the rest of the same
    assert save("nonsense", sticky(41)) == 422
    got = client.get(f"/api/boards/{b}/versions").json()
    assert [(v["number"], v["reason"]) for v in got] == [(3, "restore"), (2, "draw"), (1, "tidy")]
    assert got[1]["changes"] == "Moved 1 item" and "content" not in got[0]
    assert got[0]["changes"] == "Added 1 sticky note (“Note 40”)"


def test_a_refused_save_keeps_nothing(client: TestClient) -> None:
    b = client.post("/api/boards", json={"title": "T"}).json()["id"]
    client.post(f"/api/boards/{b}/changes", json={"upserts": [sticky(1)]})
    stale = {"id": "s1", "text": "x", "base": "2020-01-01T00:00:00+00:00", "base_values": {}}
    r = client.post(f"/api/boards/{b}/changes", json={"upserts": [stale], "keep": "tidy"})
    assert r.status_code == 409
    assert client.get(f"/api/boards/{b}/versions").json() == []


# --------------------------------------------------------------- when one cannot be written
def failing(monkeypatch: pytest.MonkeyPatch, exc: Exception, whole: bool = False) -> None:
    """A version is written, then the write fails (``whole``: SQLite takes everything back)."""
    put = Stored.put

    def broken(self: Stored, *args: Any) -> None:
        put(self, *args)
        if whole:
            self._c.execute("ROLLBACK")
        raise exc

    monkeypatch.setattr(Stored, "put", broken)


def test_a_version_that_cannot_be_written_does_not_stop_the_save(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    b = client.post("/api/boards", json={"title": "T"}).json()["id"]
    url = f"/api/boards/{b}"
    client.post(f"{url}/changes", json={"upserts": [sticky(1, "Secret plan"), sticky(2)]})
    with monkeypatch.context() as m, caplog.at_level(logging.WARNING, "ppos.boards"):
        failing(m, sqlite3.IntegrityError("no: Secret plan"))
        r = client.post(f"{url}/changes", json={"upserts": [{"id": "s1", "x": 7}], "keep": "tidy"})
    assert r.status_code == 200
    assert {i["id"]: i["x"] for i in client.get(url).json()["items"]} == {"s1": 7, "s2": 2}
    assert client.get(f"{url}/versions").json() == []  # nothing half written
    assert "was not kept (IntegrityError)" in caplog.text and "Secret" not in caplog.text
    r = client.post(f"{url}/changes", json={"upserts": [{"id": "s1", "x": 8}], "keep": "tidy"})
    assert [v["number"] for v in client.get(f"{url}/versions").json()] == [1]  # goes on by itself


def test_nor_an_import(container: Container, monkeypatch: pytest.MonkeyPatch) -> None:
    with monkeypatch.context() as m:
        failing(m, sqlite3.IntegrityError("no"))
        b = container.boards.import_board("Miro", [sticky(1) | {"id": ""}], "csv")
    assert reasons(container, b.id) == [] and container.boards.get(b.id)


@pytest.mark.parametrize("whole", [False, True])
def test_on_a_full_disk_nothing_is_changed(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, whole: bool
) -> None:
    b = client.post("/api/boards", json={"title": "T"}).json()["id"]
    url = f"/api/boards/{b}"
    client.post(f"{url}/changes", json={"upserts": [sticky(1)]})
    was = client.get(url).json()
    with monkeypatch.context() as m:
        failing(m, sqlite3.OperationalError("database or disk is full"), whole)
        r = client.post(f"{url}/changes", json={"upserts": [{"id": "s1", "x": 7}], "keep": "tidy"})
    assert r.status_code == 507 and "The disk is full" in r.json()["detail"]
    assert client.get(url).json() == was
    assert client.get(f"{url}/versions").json() == []


def test_no_save_without_its_transaction(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    b = board(container)
    with monkeypatch.context() as m:
        failing(m, sqlite3.OperationalError("disk I/O error"), whole=True)
        with pytest.raises(sqlite3.OperationalError, match="disk I/O"):
            container.boards.save_changes(b, [sticky(9)], [], keep="tidy")
    with container.uow.read() as uow:
        assert len(uow.boards.items(b)) == 3


def test_one_that_was_asked_for_says_that_it_failed(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    c, b = container, board(container)
    with monkeypatch.context() as m:
        failing(m, sqlite3.IntegrityError("no"))
        for ask in (lambda: c.boards.versions.keep(b, "Mine"),
                    lambda: c.boards.versions.keep_before_restore(b)):  # fmt: skip
            with pytest.raises(sqlite3.IntegrityError):
                ask()
    assert reasons(c, b) == []


def test_before_bringing_one_back(client: TestClient) -> None:
    b = client.post("/api/boards", json={"title": "T"}).json()["id"]
    url = f"/api/boards/{b}"
    before = f"{url}/versions/before-restore"
    assert client.post(before).status_code == 204  # empty: nothing to keep
    client.post(f"{url}/changes", json={"upserts": [sticky(1)]})
    assert client.post(before).status_code == client.post(before).status_code == 204
    client.post(f"{url}/changes", json={"upserts": [{"id": "s1", "x": 7}], "keep": "restore"})
    got = client.get(f"{url}/versions").json()
    assert [v["reason"] for v in got] == ["restore"]  # one, not one more with the save
    assert client.post("/api/boards/none/versions/before-restore").status_code == 404


def test_the_downgrade_question_says_what_goes(
    container: Container, settings: Settings, capsys: pytest.CaptureFixture[str]
) -> None:
    b = board(container)
    container.boards.versions.keep(b, "One")
    container.boards.apply_changes(b, [sticky(9)], [])
    container.boards.versions.keep(b, "Two")
    down = ["--data-dir", str(settings.local_data_dir), "migrate", "down", "--steps"]
    assert main([*down, "99"]) == 2
    out = capsys.readouterr().out
    assert "all earlier versions of all boards: 2. The boards stay." in out and "refusing" in out
    assert main([*down, "0"]) == 2
    assert "earlier versions" not in capsys.readouterr().out


def test_an_import_keeps_what_came_in(container: Container) -> None:
    b = container.boards.import_board("Miro", [sticky(1) | {"id": ""}], "csv")
    assert reasons(container, b.id) == ["import"]


def test_groups_from_the_assistant_and_a_mind_map_keep_one(container: Container) -> None:
    c, b = container, board(container, 4)
    c.board_outcomes.group(b, "key-0001", [("A", ["s0", "s1"]), ("B", ["s2", "s3"])])
    assert reasons(c, b) == ["tidy"]
    note = c.notes.create(title="N", body="# One\n## Two\n")
    c.board_outcomes.to_mindmap(b, "key-0002", note.id)
    assert reasons(c, b) == ["draw", "tidy"]


# --------------------------------------------------------------------------- names and looking
def test_by_name(client: TestClient) -> None:
    b = client.post("/api/boards", json={"title": "T"}).json()["id"]
    url = f"/api/boards/{b}/versions"
    assert client.post(url, json={"name": "Empty"}).status_code == 422
    client.post(f"/api/boards/{b}/changes", json={"upserts": [sticky(1)]})
    assert client.post(url, json={"name": "  "}).status_code == 422
    assert client.post(url, json={"name": "x" * 81}).status_code == 422
    v = client.post(url, json={"name": "  Before the\nworkshop "}).json()
    assert (v["name"], v["reason"], v["number"]) == ("Before the workshop", "named", 1)
    client.post(f"/api/boards/{b}/changes", json={"upserts": [sticky(2)], "keep": "tidy"})
    assert len(client.get(url).json()) == 1  # it was kept already, exactly like that
    assert client.patch(f"{url}/1", json={"name": "Workshop"}).json()["name"] == "Workshop"
    assert client.patch(f"{url}/1", json={"name": ""}).json()["name"] == ""
    assert client.patch(f"{url}/9", json={"name": "a"}).status_code == 404
    got = client.get(f"{url}/1").json()
    assert got["items"] == [
        {"id": "s1", "kind": "sticky", "x": 1.0, "y": 0.0, "w": 9.0, "h": 9.0, "z": 0.0}
        | {"text": "Note 1", "color": None, "style": {}, "ref_type": None, "ref_id": None}
        | {"from_id": None, "to_id": None}
    ]
    client.delete(f"/api/boards/{b}")
    assert client.get(url).status_code == 404 and client.get(f"{url}/1").status_code == 404


def test_naming_what_the_app_kept_a_moment_ago_makes_no_second_one(container: Container) -> None:
    c, b = container, board(container)
    c.boards.versions.keep(b, "One")
    again = c.boards.versions.keep(b, "Two")  # it has a name already: both stay
    assert again.number == 2 and [v.name for v in c.boards.versions.all(b)] == ["Two", "One"]
    c.boards.versions.rename(b, 2, "")
    assert c.boards.versions.keep(b, "Three").number == 2


def test_what_changed_in_words() -> None:
    def item(n: int, kind: str = "sticky", text: str = "", **more: Any) -> dict[str, Any]:
        base = {"id": str(n), "kind": kind, "x": 0, "y": 0, "w": 1, "h": 1, "z": 0, "text": text}
        rest = {"color": None, "style": {}, "ref_type": None, "ref_id": None}
        return base | rest | {"from_id": None, "to_id": None} | more

    was = [item(1, text="Plan"), item(2), item(3, "connector"), item(4, "image", "a" * 64)]
    now = [item(1, text="**Plan** <u>B</u>"), item(2, x=5), item(5, "table", "a\tb\nc\td")]
    assert what_changed(was, now) == (
        "Added 1 table (“a b c d”); changed 1 sticky note (“**Plan** B”);"
        " removed 1 arrow and 1 picture; moved 1 item"
    )
    many = [item(i, k) for i, k in enumerate(["sticky"] * 5 + ["text"] * 2 + ["card", "frame"])]
    assert what_changed([], many) == "Added 5 sticky notes, 2 texts and 2 more"
    assert what_changed(was, was) == "Nothing changed"


def test_cards_show_their_tasks_as_they_are_now(container: Container) -> None:
    c, b = container, board(container)
    task = c.tasks.create("Call Anna")
    card = {"id": "c", "kind": "card", "ref_type": "task", "ref_id": task.id, "w": 9, "h": 9}
    c.boards.apply_changes(b, [card], [])
    v = c.boards.versions.keep(b, "With card")
    c.tasks.update(task.id, {"title": "Call Ben"})
    view = c.boards.versions.get(b, v.number)
    assert view.refs[f"task:{task.id}"]["title"] == "Call Ben"


def test_open_as_a_new_board(container: Container) -> None:
    c, b = container, board(container)
    c.boards.versions.keep(b, "Start")
    c.boards.apply_changes(b, [{"id": "s0", "text": "later"}], ["s1", "s2"])
    new = c.boards.versions.open_as_board(b, 1)
    again = c.boards.versions.open_as_board(b, 1)
    assert (new.title, again.title) == ("Plan (earlier version)", "Plan (earlier version 2)")
    view = c.boards.get(new.id)
    assert [(i.id, i.text) for i in view.items] == [(f"s{i}", f"Note {i}") for i in range(3)]
    assert [i.text for i in c.boards.get(b).items] == ["later"]  # untouched
    with c.uow.read() as uow:
        assert new.id in {h.entity_id for h in uow.search.search("Note")}


def test_a_damaged_version_says_so_and_harms_nothing(
    container: Container, clock: FixedClock
) -> None:
    c, b = container, board(container)
    c.boards.versions.keep(b, "One")
    with connect(c.settings.db_path) as conn:
        conn.execute("UPDATE board_versions SET content = x'0102'")
    with pytest.raises(ValidationError):
        c.boards.versions.get(b, 1)
    c.boards.apply_changes(b, [{"id": "s0", "text": "goes on"}], [])
    clock.advance(hours=1)
    c.boards.apply_changes(b, [{"id": "s0", "text": "and on"}], [])
    assert reasons(c, b) == ["pause", "named"]
    c.locks.setup(PW)
    c.boards.lock(b)
    c.boards.remove_lock(b)
    assert texts(c, b, 2)[1:] == ["Note 1", "Note 2"]


# ---------------------------------------------------------------------------------------- lock
def test_locking_seals_the_versions_from_before_and_leaves_no_trace(
    container: Container, clock: FixedClock
) -> None:
    c, s = container, container.settings
    secret, name = words("version", 600), words("name", 4)
    b = c.boards.create("Plan").id
    c.boards.apply_changes(b, [sticky(1, " ".join(secret)), sticky(2, "stays")], [])
    c.boards.versions.keep(b, " ".join(name))
    c.boards.apply_changes(b, [sticky(3, " ".join(secret[:2]))], ["s1"])
    c.boards.versions.keep(b, "Second")  # its words say what was removed
    assert left(s, name) == set(name) and left(s, secret[:1])
    with connect(s.db_path) as conn:
        packed = [bytes(r[0]) for r in conn.execute("SELECT content FROM board_versions")]
    raw = b"".join(p.read_bytes() for p in s.db_path.parent.iterdir())
    assert all(p[40:90] in raw for p in packed)

    c.locks.setup(PW)
    c.boards.lock(b)
    finish()
    raw = b"".join(p.read_bytes() for p in s.db_path.parent.iterdir())
    assert not any(p[i : i + 24] in raw for p in packed for i in range(0, len(p) - 24, 200))
    assert left(s, secret) == left(s, name) == set()

    c.boards.apply_changes(b, [sticky(4, "more")], [])
    c.boards.versions.keep(b, "Third")  # one made while it is locked
    assert [v.name for v in c.boards.versions.all(b)] == ["Third", "Second", " ".join(name)]
    assert texts(c, b, 1) == [" ".join(secret), "stays"]
    c.locks.lock()
    for act in (
        lambda: c.boards.versions.all(b),
        lambda: c.boards.versions.get(b, 1),
        lambda: c.boards.versions.keep(b, "x"),
        lambda: c.boards.versions.rename(b, 1, "x"),
        lambda: c.boards.versions.open_as_board(b, 1),
    ):
        with pytest.raises(LockedError):
            act()

    c.locks.unlock(PW)
    c.boards.remove_lock(b)
    assert left(s, name) == set(name)
    with connect(s.db_path) as conn:
        rows = conn.execute("SELECT sealed, content FROM board_versions ORDER BY number").fetchall()
    assert [r[0] for r in rows] == [0, 0, 0]
    assert unpack_items(rows[0][1])[0]["text"] == " ".join(secret)


def test_a_copy_of_a_locked_board_is_locked_from_the_start(container: Container) -> None:
    c, s = container, container.settings
    secret = words("copy", 300)
    b = c.boards.create("Plan").id
    c.locks.setup(PW)
    c.boards.lock(b)
    c.boards.apply_changes(b, [sticky(1, " ".join(secret))], [])
    c.boards.versions.keep(b, "One")
    new = c.boards.versions.open_as_board(b, 1)
    finish()
    assert new.locked and left(s, secret) == set() and not readable(s, secret)
    assert c.boards.get(new.id).items[0].text == " ".join(secret)
    c.locks.lock()
    with pytest.raises(LockedError):
        c.boards.get(new.id)


# ------------------------------------------------------------------------------------ pictures
def test_a_picture_only_a_version_has_follows_the_lock_and_stays_in_use(
    container: Container,
) -> None:
    c, s = container, container.settings
    b = board_with(c, png(1), png(2))
    c.boards.versions.keep(b, "Both")
    c.boards.apply_changes(b, [], ["i1"])
    with c.uow() as uow:
        assert uow.boards.image_in_use(name_of(png(2)))
        assert on_board(name_of(png(2))) in uow.pictures.used_openly()
    c.locks.setup(PW)
    c.boards.lock(b)
    finish()
    assert trace(s, png(1)) == trace(s, png(2)) == []
    assert files(s, "boards") == (set(), 2)
    names = [i["text"] for i in c.boards.versions.get(b, 1).items]
    assert names == [name_of(png(1)), name_of(png(2))]
    assert c.boards.image(names[1])[0] == png(2)
    c.locks.lock()
    c.locks.unlock(PW)
    finish()  # looks at everything again
    assert files(s, "boards") == (set(), 2)
    c.boards.remove_lock(b)
    finish()
    assert files(s, "boards") == ({name_of(png(1)), name_of(png(2))}, 0)


def test_an_open_version_keeps_a_picture_open_for_a_locked_board(container: Container) -> None:
    c, s = container, container.settings
    public = board_with(c, png(1))
    c.boards.versions.keep(public, "One")
    c.boards.apply_changes(public, [], ["i0"])
    secret = board_with(c, png(1))
    c.locks.setup(PW)
    c.boards.lock(secret)
    finish()
    assert files(s, "boards")[0] == {name_of(png(1))}  # the version could not show it otherwise
    assert c.pictures.still_open(board_id=secret) == 1


# --------------------------------------------------------------------- trash, export, removing
def test_versions_go_with_a_board_that_is_deleted_for_good(container: Container) -> None:
    c, s = container, container.settings
    secret = words("purge", 5)
    b = board_with(c, png(1))
    c.boards.apply_changes(b, [sticky(1, " ".join(secret))], [])
    c.boards.versions.keep(b, " ".join(secret))
    c.boards.apply_changes(b, [], ["i0", "s1"])
    c.boards.delete(b)
    c.boards.restore_deleted(b)
    assert len(c.boards.versions.all(b)) == 1  # the trash keeps them
    c.boards.delete(b)
    shown = [(x.id, x.deleted_at) for x, _ in c.boards.trashed()]
    c.boards.purge_deleted([(i, at) for i, at in shown if at])
    finish()
    with connect(s.db_path) as conn:
        for table in ("board_versions", "board_version_pictures"):
            assert conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0
        marked = [r[0] for r in conn.execute("SELECT name FROM board_image_marks")]
    assert marked == [name_of(png(1))]  # the picture was only in the version by then
    assert left(s, secret) == set()


def test_export_and_backup_have_them(
    container: Container, settings: Settings, tmp_path: Path
) -> None:
    c, b = container, board(container)
    c.boards.versions.keep(b, "One")
    data = json.loads(export_json(settings).read_text(encoding="utf-8"))
    (row,) = data["tables"]["board_versions"]
    assert unpack_items(base64.b64decode(row["content"]["base64"]))[0]["text"] == "Note 0"
    archive = create_backup(settings).path
    other = Settings(local_data_dir=tmp_path / "other", web_dist_dir=tmp_path / "no-web")
    restore_backup(other, archive)
    with connect(other.db_path) as conn:
        assert conn.execute("SELECT name FROM board_versions").fetchall()[0][0] == "One"


def test_removing_is_only_on_request_and_leaves_names(
    container: Container, clock: FixedClock
) -> None:
    c, b = container, board(container, 1)
    for i in range(1, 5):
        clock.advance(days=30)
        c.boards.apply_changes(b, [sticky(i)], [])
    versions = c.boards.versions
    assert [v.items for v in versions.all(b)] == [4, 3, 2, 1]
    versions.rename(b, 2, "Keep me")
    before = clock.now() - timedelta(days=15)
    space = versions.space(before)
    assert (space.count, space.old_count) == (4, 2) and 0 < space.old_bytes < space.bytes
    assert versions.space().old_count == 0
    assert versions.remove_unnamed(before) == 2
    assert [(v.number, v.name) for v in versions.all(b)] == [(4, ""), (2, "Keep me")]
    # said against the version before it, which is another one now
    assert [v.changes for v in versions.all(b)] == [
        "Added 2 sticky notes (“Note 2”, “Note 3”)",
        "",
    ]
    assert versions.remove_unnamed(before) == 0


def test_removing_leaves_locked_boards_alone_while_the_lock_is_closed(
    client: TestClient, container: Container, clock: FixedClock
) -> None:
    c, b = container, board(container)
    c.boards.versions.keep(b, "x")
    c.boards.versions.rename(b, 1, "")
    c.locks.setup(PW)
    c.boards.lock(b)
    clock.advance(days=100)
    c.locks.lock()
    space = c.boards.versions.space(clock.now())
    assert (space.count, space.old_count, space.old_locked) == (1, 0, 1)
    assert c.boards.versions.remove_unnamed(clock.now()) == 0
    c.locks.unlock(PW)
    assert c.boards.versions.remove_unnamed(clock.now()) == 1
    r = client.get("/api/boards/versions", params={"before": clock.now().isoformat()})
    assert r.json() == dict.fromkeys(("count", "bytes", "old_count", "old_bytes", "old_locked"), 0)
    assert client.post("/api/boards/versions/remove", json={}).status_code == 422
    with pytest.raises(NotFoundError):
        c.boards.versions.get(b, 1)


# ----------------------------------------------------------------------- migration, and speed
def test_migration_down_and_up_again(tmp_path: Path) -> None:
    ms = mig.discover(DEFAULT_MIGRATIONS_DIR)
    this = next(m for m in ms if m.name == "board_versions")
    conn = connect(tmp_path / "x.db")
    mig.upgrade(conn, ms)
    now = "2026-11-24T09:00:00+00:00"
    conn.execute(
        "INSERT INTO boards (id, title, created_at, updated_at) VALUES ('b', 'B', ?, ?)", (now, now)
    )
    conn.execute(
        "INSERT INTO board_versions (board_id, number, made_at, reason, items, board_version,"
        " content) VALUES ('b', 1, ?, 'pause', 0, 1, x'00')",
        (now,),
    )
    conn.commit()
    mig.downgrade(conn, ms, steps=len([m for m in ms if m.version >= this.version]))
    assert conn.execute("SELECT title FROM boards").fetchone()[0] == "B"
    assert not conn.execute(
        "SELECT 1 FROM sqlite_master WHERE name LIKE '%board_version%'"
    ).fetchone()
    mig.upgrade(conn, ms)
    assert conn.execute("SELECT count(*) FROM board_versions").fetchone()[0] == 0


def test_a_save_on_a_large_board_asks_for_little_more(
    container: Container, clock: FixedClock
) -> None:
    """2,000 items: deciding costs a small part of a save, whatever the machine."""
    c, b = container, board(container, 2000)
    c.boards.versions.keep(b, "Start")

    def save() -> float:
        t = time.perf_counter()
        clock.advance(seconds=5)
        c.boards.apply_changes(b, [{"id": "s7", "text": str(t)}], [])
        return time.perf_counter() - t

    whole = min(save() for _ in range(5))
    with c.uow.read() as uow:
        there, items = c.boards.open_in(uow, b)
        tries = []
        for _ in range(5):
            t = time.perf_counter()
            c.boards.versions.before_change(uow, there, items)
            tries.append(time.perf_counter() - t)
    assert min(tries) < whole * 0.1
    assert len(c.boards.versions.all(b)) == 1
