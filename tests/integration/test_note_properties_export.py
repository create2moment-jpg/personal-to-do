"""Property values in Obsidian export, import and Export everything (B-068)."""

from __future__ import annotations

import io
import zipfile
from typing import Any

import pytest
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
    assert report["kept_local"] == [] and report["values"] == [
        "Data quality check · Due: kept “2027-03-01”, the file has “2027-01-08”"
    ]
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


def _body(c: TestClient, note: str) -> str:
    return str(c.get(f"/api/notes/{note}").json()["body"])


def _ids(c: TestClient, q: str) -> list[str]:
    return [n["id"] for n in c.get("/api/notes", params={"q": q}).json()]


def _edit(text: str) -> str:
    return text.replace("Due: 2027-01-08", "Due: 2027-05-05").replace("Checks\n", "Checked\n")


def test_a_value_changed_here_is_not_replaced_by_a_stale_file(client: TestClient) -> None:
    made, note = _setup(client)
    name, text = next((n, t) for n, t in _export(client).items() if "Checks" in t)
    _set(client, note, made["Due"], "2027-03-03", "2027-01-08")
    stale = text.replace("Checks\n", "Checked\n")  # only the text was edited in the file
    line = "Data quality check · Due: kept “2027-03-03”, the file has “2027-01-08”"
    assert _import(client, {name: stale}, dry_run=True)["values"] == [line]
    report = _import(client, {name: stale})
    assert report["values"] == [line] and report["updated"] == ["Data quality check"]
    assert _values(client, note)[made["Due"]] == "2027-03-03"
    assert "Checked" in _body(client, note) and "Due" not in _body(client, note)


def test_overwrite_takes_the_file_s_values_and_says_what_was_there(client: TestClient) -> None:
    made, note = _setup(client)
    name, text = next((n, t) for n, t in _export(client).items() if "Checks" in t)
    report = _import(client, {name: _edit(text)}, newer="overwrite")
    assert report["values"] == [
        "Data quality check · Due: was “2027-01-08”, now “2027-05-05” from the file"
    ]
    assert _values(client, note)[made["Due"]] == "2027-05-05"


def test_an_empty_value_is_still_filled_from_a_taken_file(client: TestClient) -> None:
    made, note = _setup(client)
    name, text = next((n, t) for n, t in _export(client).items() if "Checks" in t)
    _set(client, note, made["Due"], None, "2027-01-08")
    report = _import(client, {name: _edit(text)})
    assert report["values"] == []
    assert _values(client, note)[made["Due"]] == "2027-05-05"


def test_a_file_that_is_not_taken_has_its_values_named(client: TestClient, clock: Any) -> None:
    made, note = _setup(client)
    name, text = next((n, t) for n, t in _export(client).items() if "Checks" in t)
    clock.advance(days=1)
    client.patch(
        f"/api/notes/{note}", json={"body": "Changed here", "base_rev": 0}
    ).raise_for_status()
    report = _import(client, {name: _edit(text)})
    assert report["kept_local"] == ["Data quality check"]
    assert report["values"] == [
        "Data quality check · Due: kept “2027-01-08”, the file has “2027-05-05”"
    ]
    assert _values(client, note)[made["Due"]] == "2027-01-08"


def test_the_report_says_nothing_of_a_locked_note_s_values(client: TestClient) -> None:
    _made, note = _setup(client)
    name, text = next((n, t) for n, t in _export(client).items() if "Checks" in t)
    _post(client, "/api/lock/setup", {"password": "office secret 42"})
    _post(client, f"/api/notes/{note}/lock")
    for how in ("keep", "overwrite"):
        report = _import(client, {name: _edit(text)}, dry_run=True, newer=how)
        assert report["values"] == [] and "2027-01-08" not in str(report)
        assert any("locked" in e for e in report["errors"])


@pytest.mark.parametrize("between", ["a property is made", "a value is changed"])
def test_the_same_vault_twice_makes_no_second_note(client: TestClient, between: str) -> None:
    files = {"Plan.md": "---\nDue: 2027-01-08\n---\n\nThe plan"}
    prop = None
    if between == "a value is changed":
        prop = _post(client, "/api/notes/properties", {"name": "Due", "type": "date"})["id"]
    assert _import(client, files)["created"] == ["Plan"]
    note = _ids(client, "Plan")[0]
    if prop:
        _set(client, note, prop, "2027-02-02", "2027-01-08")
    else:
        _post(client, "/api/notes/properties", {"name": "Due", "type": "date"})
    report = _import(client, files)
    assert report["created"] == [] and report["skipped"] == ["Plan"]
    assert len(_ids(client, "Plan")) == 1
    # the file's other value is said; a line still in the note's text is not lost
    assert report["kept_local"] == [] and report["values"] == (
        ["Plan · Due: kept “2027-02-02”, the file has “2027-01-08”"] if prop else []
    )
    unfit = {"Plan.md": "---\nDue: some day\n---\n\nThe plan"}
    report = _import(client, unfit)
    kept = "2027-02-02" if prop else "2027-01-08"
    assert report["created"] == [] and report["values"] == [
        f"Plan · Due: kept “{kept}”, the file has “some day”"
    ]


def test_comments_under_a_key_that_becomes_a_value_stay(client: TestClient) -> None:
    prop = _post(client, "/api/notes/properties", {"name": "Due", "type": "date"})["id"]
    _import(client, {"Plan.md": "---\nDue: 2027-01-08\n# moved twice\n---\n\nThe plan"})
    note = _ids(client, "Plan")[0]
    assert _values(client, note) == {prop: "2027-01-08"}
    assert "# moved twice" in _body(client, note) and "Due:" not in _body(client, note)


@pytest.mark.parametrize(
    "front",
    [
        'title: "first line\nDue: 2027-01-08"',
        "Remark: 'first line\nDue: 2027-01-08'",
        "list: [a,\nDue: 2027-01-08]",
    ],
)
def test_a_value_that_goes_on_at_column_one_stays_as_written(
    client: TestClient, front: str
) -> None:
    _post(client, "/api/notes/properties", {"name": "Due", "type": "date"})
    _import(client, {"Odd.md": f"---\n{front}\n---\n\nText"})
    note = client.get("/api/notes").json()[0]["id"]
    assert _values(client, note) == {}
    assert "Due: 2027-01-08" in _body(client, note)
