"""Export everything as one zip (B-138)."""

from __future__ import annotations

import base64
import csv
import io
import re
import zipfile
from urllib.parse import unquote

import pytest
from fastapi.testclient import TestClient

from ppos.application import export_all, vault
from ppos.application.export_all import (
    EXPORTED,
    INTERNAL,
    NOT_A_BACKUP,
    NOT_IN,
    Table,
    safe_cell,
    to_csv,
)
from ppos.domain.file_names import file_name, fit_path
from ppos.infrastructure.config import REPO_ROOT, Settings
from ppos.infrastructure.db import connect
from ppos.shared.clock import FixedClock

PASSWORD = "correct horse battery staple"
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpN6QAAAABJRU5ErkJggg=="
)


def _zip(client: TestClient, **body: object) -> zipfile.ZipFile:
    res = client.post("/api/export-all", json=body)
    assert res.status_code == 200, res.text
    assert res.headers["cache-control"] == "no-store"
    return zipfile.ZipFile(io.BytesIO(res.content))


def _all_text(z: zipfile.ZipFile) -> str:
    return "\n".join(z.read(n).decode("utf-8", "replace") for n in z.namelist())


def _rows(z: zipfile.ZipFile, name: str, sep: str = ",") -> list[list[str]]:
    raw = z.read(f"tables/{name}.csv")
    assert raw.startswith(b"\xef\xbb\xbf")
    return list(csv.reader(io.StringIO(raw.decode("utf-8-sig"), newline=""), delimiter=sep))


def _post(client: TestClient, path: str, body: object) -> dict[str, object]:
    res = client.post(path, json=body)
    assert res.status_code in (200, 201), res.text
    return dict(res.json())


def test_notes_tables_and_index(client: TestClient) -> None:
    picture = client.post("/api/notes/attachments", content=PNG)
    assert picture.status_code in (200, 201), picture.text
    url = picture.json()["url"]
    _post(client, "/api/notes", {"title": 'Müller <b>"&', "body": f"Grüße ![p]({url})"})
    _post(client, "/api/tasks", {"title": "=HYPERLINK(1)", "description": "- a\n- b"})
    z = _zip(client)
    names = z.namelist()
    note = next(n for n in names if n.startswith("notes/") and n.endswith(".md"))
    text = z.read(note).decode("utf-8")
    # the picture is found from the note's own folder
    link = re.search(r"!\[p\]\(([^)]+)\)", text)
    assert link
    folder = note.rsplit("/", 1)[0].split("/")
    for part in link[1].split("/"):
        folder = folder[:-1] if part == ".." else [*folder, part]
    assert z.read("/".join(folder)) == PNG
    tasks = _rows(z, "tasks")
    assert tasks[1][0] == "'=HYPERLINK(1)"
    for table in ("tasks", "weeks", "meetings", "people", "goals", "reviews"):
        assert f"tables/{table}.csv" in names
    index = z.read("index.html").decode("utf-8")
    assert "<b>" not in index and "Müller &lt;b&gt;" in index
    assert "not a full copy to restore from" in index and "Not in it: passwords," in index
    assert "<script" not in index and "http://" not in index.replace("http-equiv", "")
    for href in re.findall(r'href="([^"]+)"', index):
        assert unquote(href) in names, href


@pytest.mark.parametrize("sep", [",", ";"])
def test_no_cell_is_a_formula_whichever_way_excel_splits(sep: str) -> None:
    other = ";" if sep == "," else ","
    bad = ["=1+1", "+1", "-1", "@x", "\t=1", "\r=1", f"a{other}=cmd", f'a{other}"=cmd', "a\n=b"]
    raw = to_csv(Table("t", ["x", "y"], [[v, v] for v in bad]), sep, {}).decode("utf-8-sig")
    for delimiter in (sep, other, "\t"):
        for row in csv.reader(io.StringIO(raw, newline=""), delimiter=delimiter):
            for cell in row:
                assert not cell.startswith(("=", "+", "-", "@", "\t", "\r")), (delimiter, cell)
    assert safe_cell(-3, sep) == "-3"  # a number stays a number
    assert safe_cell(1.5, ";") == "1,5"


def test_a_cell_too_long_for_excel_is_kept_whole_beside_the_table() -> None:
    long: dict[str, str] = {}
    value = "x" * 40_000 + "=1"
    raw = to_csv(Table("tasks", ["Notes"], [[value]]), ",", long)
    assert len(raw) < 33_000 and list(long.values()) == [value]


def test_locked_things_are_left_out_unless_asked_with_the_lock_open(
    client: TestClient, settings: Settings
) -> None:
    client.post("/api/lock/setup", json={"password": PASSWORD}).raise_for_status()
    note = _post(client, "/api/notes", {"title": "Diary", "body": "very secret words"})
    client.post(f"/api/notes/{note['id']}/lock").raise_for_status()
    board = _post(client, "/api/boards", {"title": "Plans"})
    client.post(f"/api/boards/{board['id']}/lock").raise_for_status()

    def check_out(z: zipfile.ZipFile) -> None:
        assert "very secret words" not in _all_text(z)
        index = z.read("index.html").decode("utf-8")
        left = index.split("Left out: locked")[1]
        assert "Note: Diary" in left and "Board: Plans" in left

    check_out(_zip(client))  # open lock, not asked
    client.post("/api/lock/lock")
    check_out(_zip(client))  # closed lock
    assert client.post("/api/export-all", json={"include_locked": True}).status_code == 422
    asked = {"include_locked": True, "readable_by_anyone": True}
    assert client.post("/api/export-all", json=asked).status_code == 423
    client.post("/api/lock/unlock", json={"password": PASSWORD}).raise_for_status()
    z = _zip(client, **asked)
    assert "very secret words" in _all_text(z)
    assert "readable by anyone" in z.read("index.html").decode("utf-8")
    # a picture drawn before the board was locked is refused, not packed
    drawn = [{"id": board["id"], "name": "Plans", "files": ["png"]}]
    assert client.post("/api/export-all", json={"boards": drawn}).status_code == 422
    # nothing was left on the disk
    for path in settings.local_data_dir.rglob("*"):
        if path.is_file():
            data = path.read_bytes()
            assert b"very secret words" not in data, path
            assert not data.startswith(b"PK\x03\x04"), path


def test_boards_are_listed_with_what_the_page_drew(client: TestClient) -> None:
    a = _post(client, "/api/boards", {"title": "Map/1"})
    _post(client, "/api/boards", {"title": "Map 1"})
    listed = client.get("/api/export-all/boards").json()
    assert [b["name"] for b in listed] == ["Map 1", "Map 1 (2)"]
    drawn = [{"id": a["id"], "name": "Map 1", "files": ["pdf", "png"]}]
    index = _zip(client, boards=drawn).read("index.html").decode("utf-8")
    assert 'href="boards/Map%201.pdf"' in index and "no picture was made" in index
    for name in ("../x", "a/b", "a\\b", ".hidden"):
        bad = [{"id": a["id"], "name": name, "files": ["png"]}]
        assert client.post("/api/export-all", json={"boards": bad}).status_code == 422


def test_the_password_vault_is_never_read(client: TestClient, settings: Settings) -> None:
    (settings.local_data_dir / "vault").mkdir(exist_ok=True)
    (settings.local_data_dir / "vault" / "secrets.age").write_bytes(b"VAULT-MARKER")
    assert "VAULT-MARKER" not in _all_text(_zip(client))


def test_every_table_is_exported_named_as_missing_or_internal(
    settings: Settings, client: TestClient
) -> None:
    conn = connect(settings.db_path)
    try:
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    finally:
        conn.close()
    named = {t for _, group in NOT_IN for t in group}
    lists = [EXPORTED, named, set(INTERNAL)]
    assert sum(map(len, lists)) == len(set().union(*lists)), "a table stands in two lists"
    # a new table: export it, name it in NOT_IN, or give INTERNAL a reason
    assert tables == set().union(*lists)
    # what is said to be exported is at least read by the code that exports it
    source = "".join(
        (REPO_ROOT / "packages/ppos" / p).read_text()
        for p in ("infrastructure/export_rows.py", "application/export_all.py")
    )
    by_service = {"notes", "note_areas", "note_home_names", "boards", "board_items", "documents"}
    by_service |= {"note_properties", "note_property_values", "note_property_seals"}
    for table in EXPORTED - by_service:
        assert re.search(rf"(FROM|JOIN) {table}\b", source), table


def test_settings_says_what_is_not_in_it() -> None:
    page = (REPO_ROOT / "apps/web/src/components/ExportAll.tsx").read_text()
    assert NOT_A_BACKUP in page
    for words, _ in NOT_IN:
        assert words in page, words


def test_stars_templates_and_folders_of_boards_are_a_table(client: TestClient) -> None:
    project = _post(client, "/api/projects", {"name": "Launch"})
    board = _post(client, "/api/boards", {"title": "Harbour"})
    shape = _post(client, f"/api/boards/{board['id']}/copy", {"template": True})
    client.patch(
        f"/api/boards/{board['id']}/home", json={"starred": True, "project_id": project["id"]}
    ).raise_for_status()
    rows = {r[0]: r[1:4] for r in _rows(_zip(client), "boards")[1:]}
    assert rows["Harbour"] == ["yes", "", "Launch"]
    assert rows[str(shape["title"])][1] == "yes"


def test_connections_and_histories_are_tables(client: TestClient) -> None:
    first = _post(client, "/api/tasks", {"title": "Order parts"})
    second = _post(client, "/api/tasks", {"title": "Build it"})
    client.put(f"/api/tasks/{second['id']}/dependencies/{first['id']}").raise_for_status()
    z = _zip(client)
    assert _rows(z, "task dependencies")[1] == ["Build it", "Order parts"]
    for name in ("links", "meeting notes", "meeting series", "goal ties", "skill ratings"):
        assert f"tables/{name}.csv" in z.namelist()


def test_a_missing_picture_does_not_stop_the_export_while_locked(
    client: TestClient, settings: Settings
) -> None:
    client.post("/api/lock/setup", json={"password": PASSWORD}).raise_for_status()
    hidden = client.post("/api/notes/attachments", content=PNG).json()
    note = _post(client, "/api/notes", {"title": "Diary", "body": f"![a]({hidden['url']})"})
    client.post(f"/api/notes/{note['id']}/lock").raise_for_status()
    gone = "f" * 64 + ".png"
    _post(client, "/api/notes", {"title": "Broken", "body": f"![b](/api/notes/files/{gone})"})
    client.post("/api/lock/lock")
    z = _zip(client)
    assert f"Picture or file of a note: {gone} (missing or locked)" in z.read("index.html").decode()
    assert hidden["name"] not in " ".join(z.namelist())


def test_names_unpack_everywhere() -> None:
    assert file_name("con") == "_con" and file_name("Nul.tar") == "_Nul.tar"
    assert file_name("Console") == "Console"
    assert file_name("a\u202egnp.exe\x00\x7f") == "agnp.exe"
    assert file_name("\u200f\u2066") == "Untitled"
    for title in ("ü" * 300, "\U0001f600" * 120, "漢" * 200):
        assert len(f"{file_name(title)} (99999).html".encode()) <= 255
    deep = "/".join(["A rather long folder name of the person " * 2] * 12)
    assert len(fit_path(deep, 6)) <= 174
    assert fit_path("Areas/Career/Feedback", 6) == "Areas/Career/Feedback"


def test_long_titles_and_reserved_names_in_the_zip(client: TestClient) -> None:
    _post(client, "/api/notes", {"title": "ü" * 250, "body": "x"})
    _post(client, "/api/notes", {"title": "AUX", "body": "x"})
    _post(client, "/api/notes", {"title": "aux", "body": "x"})
    names = _zip(client).namelist()
    assert "notes/Inbox/_AUX.md" in names and "notes/Inbox/_aux (2).md" in names
    assert all(len(part.encode()) <= 255 for n in names for part in n.split("/"))


def test_one_export_at_a_time_and_a_size_it_can_hold(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = client.app.state.workspace.container.export_all  # type: ignore[attr-defined]
    with service._busy:
        for res in (client.get("/api/export-all/boards"), client.post("/api/export-all", json={})):
            assert res.status_code == 409 and "already being made" in res.json()["detail"]
    _zip(client)  # free again
    _post(client, "/api/notes", {"title": "Words", "body": "x" * 100})
    monkeypatch.setattr(export_all, "MAX_BYTES", 50)
    for res in (client.get("/api/export-all/boards"), client.post("/api/export-all", json={})):
        assert res.status_code == 422 and "too large" in res.json()["detail"]


def test_more_notes_than_one_export_holds_is_said(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    for n in range(3):
        _post(client, "/api/notes", {"title": f"N{n}"})
    monkeypatch.setattr(vault, "MAX_EXPORTED", 2)
    index = _zip(client).read("index.html").decode()
    assert "1 notes are not in this export" in index


def test_a_tied_task_of_a_locked_note_reads_as_in_the_app(client: TestClient) -> None:
    client.post("/api/lock/setup", json={"password": PASSWORD}).raise_for_status()
    task = _post(client, "/api/tasks", {"title": "Send figures"})
    body = f"hidden words\n\n- [ ] Send the other words [task](#/task/{task['id']})"
    note = _post(client, "/api/notes", {"title": "Diary", "body": body})
    client.post(f"/api/notes/{note['id']}/lock").raise_for_status()
    client.post("/api/lock/lock")
    shown = client.get(f"/api/tasks/{task['id']}").json()
    z = _zip(client)
    row = dict(zip(*_rows(z, "tasks")[:2], strict=True))
    assert row["Title"] == shown["title"] == "Send figures"
    assert row["Description"] == shown["description"] and row["Notes"] == shown["notes"]
    assert "hidden words" not in _all_text(z) and "other words" not in _all_text(z)


def test_the_box_of_a_meeting_stays_out_when_its_note_is_locked_even_in_the_trash(
    client: TestClient, clock: FixedClock
) -> None:
    client.post("/api/lock/setup", json={"password": PASSWORD}).raise_for_status()
    start = clock.now().isoformat()
    meeting = _post(client, "/api/meetings", {"title": "Talk", "start_at": start, "minutes": 60})
    client.patch(f"/api/meetings/{meeting['id']}", json={"note": "box words"}).raise_for_status()
    made = client.post(f"/api/meetings/{meeting['id']}/note", json={})
    assert made.status_code < 300, made.text
    note_id = made.json()["note_id"] if "note_id" in made.json() else made.json()["id"]
    client.post(f"/api/notes/{note_id}/lock").raise_for_status()
    assert "box words" not in _all_text(_zip(client))
    client.delete(f"/api/notes/{note_id}").raise_for_status()
    assert "box words" not in _all_text(_zip(client))


def test_own_lines_of_a_preparation_are_in_it_but_not_those_of_a_locked_meeting(
    client: TestClient,
) -> None:
    client.post("/api/lock/setup", json={"password": PASSWORD}).raise_for_status()
    made = {}
    for title in ("Open talk", "Shut talk", "Binned talk"):
        body = {"title": title, "start_at": "2026-03-02T10:00:00+00:00", "minutes": 30}
        made[title] = _post(client, "/api/meetings", {**body, "people": ["Ana Lee"]})["id"]
        lines = {"key": f"meeting:{made[title]}", "text": f"words of {title}"}
        client.put("/api/prepare/lines", json=lines).raise_for_status()
    person = _post(client, "/api/people-overview", {"name": "Bo Kim"})["id"]
    lines = {"key": f"person:{person}", "text": "words for Bo"}
    client.put("/api/prepare/lines", json=lines).raise_for_status()
    for title in ("Shut talk", "Binned talk"):
        note = _post(client, f"/api/meetings/{made[title]}/note", {})["note_id"]
        client.post(f"/api/notes/{note}/lock").raise_for_status()
        if title == "Binned talk":
            client.delete(f"/api/notes/{note}").raise_for_status()
    for include in (False, True):
        z = _zip(client, include_locked=include, readable_by_anyone=include)
        rows = _rows(z, "own lines")
        assert rows[0] == ["Meeting", "Person", "Day", "Lines"]
        assert [(r[0], r[1], r[3]) for r in rows[1:]] == [
            ("Open talk", "", "words of Open talk"),
            ("", "Bo Kim", "words for Bo"),
        ]
        assert rows[1][2].startswith("2026-03-02")
        everything = _all_text(z)
        assert "words of Shut talk" not in everything
        assert "words of Binned talk" not in everything
