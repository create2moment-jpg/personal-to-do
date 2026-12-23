"""A line for a note from quick capture (B-127)."""

from fastapi.testclient import TestClient

PASSWORD = "office secret 42"


def add(client: TestClient, text: str, **extra: object) -> dict:
    r = client.post("/api/note-lines", json={"text": text, **extra})
    assert r.status_code == 201, r.text
    return r.json()


def plan(client: TestClient, text: str, **extra: object) -> dict:
    r = client.post("/api/note-lines/plan", json={"text": text, **extra})
    assert r.status_code == 200, r.text
    return r.json()


def note(client: TestClient, title: str, body: str = "") -> dict:
    return client.post("/api/notes", json={"title": title, "body": body}).json()


def body_of(client: TestClient, note_id: str) -> str:
    return client.get(f"/api/notes/{note_id}").json()["body"]


def test_log_goes_to_the_journal_of_the_day(client: TestClient) -> None:
    before = client.get("/api/notes/titles").json()
    seen = plan(client, "log: rang the bank")
    assert (seen["status"], seen["new_note"], seen["new_heading"], seen["heading"]) == (
        "ready",
        True,
        True,
        "Log",
    )
    assert client.get("/api/notes/titles").json() == before  # a preview writes nothing

    first = add(client, "log: rang the bank")
    journal = first["note"]
    assert journal["kind"] == "journal"
    assert journal["body"].startswith("## Log\n\n- ")
    assert journal["body"].endswith(" rang the bank")

    second = add(client, "log: wrote back")
    assert second["note"]["id"] == journal["id"]
    lines = second["note"]["body"].splitlines()[-2:]
    assert lines[0].endswith("rang the bank") and lines[1].endswith("wrote back")
    third = add(client, "log: earlier", first=True)
    assert third["note"]["body"].splitlines()[2].endswith("earlier")


def test_to_a_note_and_a_heading(client: TestClient) -> None:
    n = note(client, "Project: Alpha", "## Decisions\n\n- one\n\n## Open\n\ntext\n")
    seen = plan(client, ">project: alpha #decisions: two")
    assert (seen["status"], seen["title"], seen["heading"], seen["headings"]) == (
        "ready",
        "Project: Alpha",
        "Decisions",
        ["Decisions", "Open"],
    )
    add(client, ">project: alpha #decisions: two")
    assert body_of(client, n["id"]) == "## Decisions\n\n- one\n- two\n\n## Open\n\ntext\n"
    # the heading picked from the list, found again when the headings above it changed
    add(client, ">Project: Alpha: three", under=0, under_text="Open")
    assert body_of(client, n["id"]).endswith("text\n\n- three\n")


def test_a_missing_note_or_heading_is_offered_not_made(client: TestClient) -> None:
    n = note(client, "Calls", "hello")
    seen = plan(client, ">Shopping: milk")
    assert seen["status"] == "no_note"
    assert client.post("/api/note-lines", json={"text": ">Shopping: milk"}).status_code == 422
    made = add(client, ">Shopping #Food: milk", create_note=True)
    assert made["note"]["title"] == "Shopping"
    assert made["note"]["body"] == "## Food\n\n- milk"

    assert plan(client, ">Calls #Later: ring")["status"] == "no_heading"
    r = client.post("/api/note-lines", json={"text": ">Calls #Later: ring"})
    assert r.status_code == 422
    assert body_of(client, n["id"]) == "hello"
    add(client, ">Calls #Later: ring", create_heading=True)
    assert body_of(client, n["id"]) == "hello\n\n## Later\n\n- ring"


def test_suggestions_recent_and_two_notes_with_one_title(client: TestClient) -> None:
    a = note(client, "Phone calls", "old")
    b = note(client, "Phone calls", "new")
    assert [s["title"] for s in plan(client, ">phone")["suggestions"]] == ["Phone calls"] * 2
    seen = plan(client, ">Phone calls: x")
    assert seen["note_id"] in (a["id"], b["id"]) and len(seen["suggestions"]) == 2
    add(client, ">Phone calls: x", note_id=a["id"])
    assert body_of(client, a["id"]) == "old\n\n- x"
    recent = plan(client, ">", recent=[a["id"], "gone"])["recent"]
    assert [r["id"] for r in recent] == [a["id"]]


def test_undo_takes_exactly_that_line_out(client: TestClient) -> None:
    n = note(client, "Calls", "- a\n\nend\n")
    added = add(client, ">Calls: mine")
    undo = {
        "note_id": n["id"],
        "rev": added["note"]["rev"],
        "before": added["before"],
        "line": added["line"],
    }
    assert client.post("/api/note-lines/undo", json=undo).json()["body"] == "- a\n\nend\n"

    added = add(client, ">Calls: mine")
    later = client.patch(
        f"/api/notes/{n['id']}", json={"body": added["note"]["body"] + "\ntyped later\n"}
    ).json()
    undo.update(rev=added["note"]["rev"], before=added["before"], line=added["line"])
    body = client.post("/api/note-lines/undo", json=undo).json()["body"]
    assert "mine" not in body and "typed later" in body and later["rev"] > added["note"]["rev"]
    assert client.post("/api/note-lines/undo", json=undo).status_code == 409


def test_a_closed_locked_note_is_never_offered_or_written(client: TestClient) -> None:
    n = note(client, "Salary", "secret")
    assert client.post("/api/lock/setup", json={"password": PASSWORD}).status_code < 300
    assert client.post(f"/api/notes/{n['id']}/lock").status_code == 200
    # open: offered and written, but not remembered
    assert plan(client, ">Sal")["suggestions"][0]["locked"] is True
    assert plan(client, ">", recent=[n["id"]])["recent"] == []
    add(client, ">Salary: raise")
    assert client.post("/api/lock/lock").status_code < 300
    assert plan(client, ">Sal")["suggestions"] == []
    seen = plan(client, ">Salary: more")
    assert (seen["status"], seen["headings"]) == ("locked", [])
    assert client.post("/api/note-lines", json={"text": ">Salary: more"}).status_code == 423
