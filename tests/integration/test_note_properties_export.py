"""Property values in Obsidian export, import and Export everything (B-068)."""

from __future__ import annotations

import io
import zipfile
from typing import Any

from fastapi.testclient import TestClient

PW = "correct horse"


def _post(c: TestClient, path: str, body: Any = None) -> Any:
    r = c.post(path, json=body if body is not None else {})
    assert r.status_code < 300, r.text
    return r.json() if r.content else None


def _set(c: TestClient, note: str, prop: str, value: Any, was: Any = None) -> None:
    r = c.put(f"/api/notes/{note}/properties/{prop}", json={"value": value, "was": was})
    assert r.status_code == 200, r.text


def _values(c: TestClient, note: str) -> dict[str, Any]:
    return dict(c.get(f"/api/notes/{note}/properties").json()["values"])


def _export(c: TestClient) -> dict[str, str]:
    r = c.get("/api/notes/export.zip")
    assert r.status_code == 200, r.text
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        return {n: z.read(n).decode() for n in z.namelist() if n.endswith(".md")}


def _everything(c: TestClient, locked: bool = False) -> dict[str, str]:
    body = {"include_locked": locked, "readable_by_anyone": locked}
    r = c.post("/api/export-all", json=body)
    assert r.status_code == 200, r.text
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        return {
            n: z.read(n).decode("utf-8-sig") for n in z.namelist() if n.endswith((".md", ".csv"))
        }


def _import(c: TestClient, files: dict[str, str], **params: Any) -> dict[str, Any]:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for name, text in files.items():
            z.writestr(name, text)
    r = c.post("/api/notes/import", params=params, content=out.getvalue())
    assert r.status_code == 200, r.text
    return dict(r.json())


def _setup(c: TestClient) -> tuple[dict[str, str], str]:
    made: dict[str, str] = {}
    options = [{"name": "Not started"}, {"name": "Done: yes"}]
    for name, type_ in (
        ("Status", "choice"),
        ("Owner", "person"),
        ("Due", "date"),
        ("Ticket number", "text"),
        ("Effort", "number"),
        ("Signed off", "yesno"),
    ):
        body = {"name": name, "type": type_, "options": options if type_ == "choice" else []}
        prop = _post(c, "/api/notes/properties", body)
        made[name] = prop["id"]
        if type_ == "choice":
            made["done"] = prop["options"][1]["id"]
    person = _post(c, "/api/people-overview", {"name": "Asha Rao"})["id"]
    note = _post(c, "/api/notes", {"title": "Data quality check", "body": "Checks"})["id"]
    for name, value in (
        ("Status", made["done"]),
        ("Owner", person),
        ("Due", "2027-01-08"),
        ("Ticket number", "007"),
        ("Effort", 2.5),
        ("Signed off", False),
    ):
        _set(c, note, made[name], value)
    return made, str(note)


def test_values_are_front_matter_and_come_back(client: TestClient) -> None:
    _made, note = _setup(client)
    had = _values(client, note)
    files = _export(client)
    text = next(t for t in files.values() if "Checks" in t)
    for line in (
        'Status: "Done: yes"',
        'Owner: "Asha Rao"',
        "Due: 2027-01-08",
        'Ticket number: "007"',
        "Effort: 2.5",
        "Signed off: false",
    ):
        assert f"\n{line}\n" in text, text

    # into the same data: nothing changes
    report = _import(client, files)
    assert report["created"] == report["updated"] == report["kept_local"] == []
    assert _values(client, note) == had

    # a note that is gone comes back with its values, and no line of them in its text
    client.delete(f"/api/notes/{note}").raise_for_status()
    client.delete(f"/api/notes/trash/{note}").raise_for_status()
    assert len(_import(client, files)["created"]) == 1
    back = client.get("/api/notes", params={"q": "Data quality check"}).json()[0]["id"]
    assert _values(client, back) == had
    assert client.get(f"/api/notes/{back}").json()["body"].strip() == "Checks"


def test_import_fills_what_is_empty_and_replaces_only_when_asked(client: TestClient) -> None:
    made, note = _setup(client)
    files = _export(client)
    _set(client, note, made["Due"], "2027-03-01", "2027-01-08")
    _set(client, note, made["Effort"], None, 2.5)
    before = client.get(f"/api/notes/{note}").json()

    report = _import(client, files, dry_run=True)
    assert _values(client, note)[made["Due"]] == "2027-03-01"
    assert made["Effort"] not in _values(client, note)
    report = _import(client, files)
    assert report["kept_local"] == ["Data quality check (Due)"]
    assert report["updated"] == ["Data quality check"]
    assert _values(client, note)[made["Due"]] == "2027-03-01"
    assert _values(client, note)[made["Effort"]] == 2.5
    assert client.get(f"/api/notes/{note}").json()["rev"] == before["rev"]
    _import(client, files, newer="overwrite")
    assert _values(client, note)[made["Due"]] == "2027-01-08"


def test_front_matter_that_is_not_a_value_stays_in_the_text(client: TestClient) -> None:
    made, _note = _setup(client)
    body = "---\nDue: soon, I hope\nReviewer: Bo\nStatus: nope\n---\n\nText"
    files = {"Other.md": body}
    created = _import(client, files)["created"]
    assert created == ["Other"]
    ident = client.get("/api/notes", params={"q": "Other"}).json()[0]["id"]
    assert _values(client, ident) == {}
    stored = client.get(f"/api/notes/{ident}").json()["body"]
    for line in ("Due: soon, I hope", "Reviewer: Bo", "Status: nope"):
        assert line in stored

    # a key the note has in its own front matter is not written a second time
    r = client.patch(f"/api/notes/{ident}", json={"body": body, "base_rev": 1})
    assert r.status_code < 500
    _set(client, ident, made["Due"], "2027-02-02")
    text = next(t for n, t in _export(client).items() if "Other" in n)
    assert text.count("Due:") == 1 and "Due: soon, I hope" in text
    _import(client, _export(client))
    assert _values(client, ident) == {made["Due"]: "2027-02-02"}
    assert "Due: soon, I hope" in client.get(f"/api/notes/{ident}").json()["body"]


def test_a_locked_note_is_written_only_when_asked_and_open(client: TestClient) -> None:
    _made, note = _setup(client)
    _post(client, "/api/lock/setup", {"password": PW})
    _post(client, f"/api/notes/{note}/lock")
    assert not any("Owner:" in t for t in _export(client).values())
    assert not any("Owner:" in t for t in _everything(client).values())
    mine = [t for t in _everything(client, locked=True).values() if 'Owner: "Asha Rao"' in t]
    assert len(mine) == 1
    _post(client, "/api/lock/lock")
    assert not any("Owner:" in t for t in _everything(client).values())


def test_export_everything_has_a_column_per_property(client: TestClient) -> None:
    _setup(client)
    files = _everything(client)
    table = next(t for n, t in files.items() if "note prop" in n.lower() and n.endswith(".csv"))
    assert '"Note","Status","Owner","Due","Ticket number","Effort","Signed off"' in table
    assert '"Data quality check","Done: yes","Asha Rao","2027-01-08","007","2.5","no"' in table
