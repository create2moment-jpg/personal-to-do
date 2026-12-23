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

from ppos.application.export_all import Table, safe_cell, to_csv
from ppos.infrastructure.config import Settings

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
    assert "Passwords are never in this export" in index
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
