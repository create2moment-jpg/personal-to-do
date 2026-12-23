"""A line for a note from quick capture (B-127)."""

from concurrent.futures import ThreadPoolExecutor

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


def undo_of(added: dict) -> dict:
    keys = ("before", "line", "at", "above", "count", "made_note", "made_heading")
    return {
        "note_id": added["note"]["id"],
        "rev": added["note"]["rev"],
        **{k: added[k] for k in keys},
    }


def undo(client: TestClient, added: dict):
    return client.post("/api/note-lines/undo", json=undo_of(added))


def edit(client: TestClient, note_id: str, body: str) -> None:
    assert client.patch(f"/api/notes/{note_id}", json={"body": body}).status_code == 200


def test_undo_takes_exactly_that_line_out(client: TestClient) -> None:
    n = note(client, "Calls", "- a\n\nend\n")
    added = add(client, ">Calls: mine")
    assert undo(client, added).json()["note"]["body"] == "- a\n\nend\n"

    added = add(client, ">Calls: mine")
    edit(client, n["id"], added["note"]["body"] + "\ntyped later\n")
    body = undo(client, added).json()["note"]["body"]
    assert "mine" not in body and "typed later" in body
    assert undo(client, added).status_code == 409


def test_undo_never_takes_another_line_with_the_same_words(client: TestClient) -> None:
    n = note(client, "Calls", "## A\n\n- ping\n\n## B\n\ntext\n")
    added = add(client, ">Calls #B: ping")
    # typed above since: the older twin now stands where the new line was, so it cannot be told
    edit(client, n["id"], "a long line typed above it\n\n" + added["note"]["body"])
    r = undo(client, added)
    assert r.status_code == 409 and body_of(client, n["id"]).count("- ping") == 2
    # typed below: the place is still certain, and it is the new one that goes
    edit(client, n["id"], added["note"]["body"] + "\nmore\n")
    body = undo(client, added).json()["note"]["body"]
    assert body.count("- ping") == 1 and body.startswith("## A\n\n- ping")
    # the new one deleted by hand: the twin stays
    added = add(client, ">Calls #B: ping")
    edit(client, n["id"], "## A\n\n- ping\n\n## B\n\ntext\n")
    assert undo(client, added).status_code == 409


def test_undo_of_a_made_note_removes_it_when_nothing_else_is_in_it(client: TestClient) -> None:
    added = add(client, ">Shopping #Food: milk", create_note=True)
    assert undo(client, added).json() == {"note": None}
    assert client.get(f"/api/notes/{added['note']['id']}").status_code == 404

    added = add(client, ">Errands: milk", create_note=True)
    edit(client, added["note"]["id"], added["note"]["body"] + "\nkeep me\n")
    assert "keep me" in undo(client, added).json()["note"]["body"]

    first = add(client, "log: one")
    assert undo(client, first).json() == {"note": None}


def test_a_line_sent_again_with_its_key_is_written_once(client: TestClient) -> None:
    n = note(client, "Calls", "old")
    first = add(client, ">Calls: ring Ana", key="k1")
    again = add(client, ">Calls: ring Ana", key="k1")
    assert (again["repeated"], again["before"], again["line"]) == (True, None, "- ring Ana")
    assert body_of(client, n["id"]).count("ring Ana") == 1
    assert (again["at"], again["above"]) == (first["at"], first["above"])
    assert undo(client, again).json()["note"]["body"] == "old"
    later = add(client, ">Calls: ring Ana", key="k1")
    # written since: said to be added, with nothing to undo it by
    assert (later["repeated"], later["line"], later["title"]) == (True, "", "Calls")
    # deleted since: still known, and not written again
    assert add(client, ">Calls: ring Ana", key="k1")["repeated"] is True
    assert body_of(client, n["id"]) == "old"
    r = client.post("/api/note-lines", json={"text": ">Calls: other", "key": "k1"})
    assert r.status_code == 409
    # a log line is known too, with the time it was given
    logged = add(client, "log: x", key="k2")
    assert add(client, "log: x", key="k2")["line"] == logged["line"]
    client.delete(f"/api/notes/{logged['note']['id']}")
    r = client.post("/api/note-lines", json={"text": "log: x", "key": "k2"})
    assert r.status_code == 410


def test_only_what_the_preview_showed_is_written(client: TestClient) -> None:
    n = note(client, "Calls", "old")
    seen = plan(client, ">Calls #Later: x", create_heading=True)
    keys = ("note_id", "new_note", "heading", "new_heading", "first")
    shown = {k: seen[k] for k in keys}
    edit(client, n["id"], "old\n\n## Later\n")  # the heading is there now
    ask = {"text": ">Calls #Later: x", "create_heading": True, "shown": shown}
    r = client.post("/api/note-lines", json=ask)
    assert r.status_code == 409 and "- x" not in body_of(client, n["id"])
    # another note of the same title, changed last since the preview
    seen = plan(client, ">Calls: y")
    other = note(client, "Calls", "second")
    shown = {k: seen[k] for k in keys} | {"note_id": other["id"] + "x"}
    r = client.post("/api/note-lines", json={"text": ">Calls: y", "shown": shown})
    assert r.status_code == 409


def test_what_the_note_would_refuse_is_said_in_the_preview(client: TestClient) -> None:
    note(client, "Code", "```\nnever closed\n")
    seen = plan(client, ">Code: x")
    assert seen["status"] == "blocked" and "never closed" in seen["message"]
    assert client.post("/api/note-lines", json={"text": ">Code: x"}).status_code == 422
    note(client, "Big", "a" * 1_999_000)
    seen = plan(client, ">Big: " + "b" * 2000)
    assert seen["status"] == "blocked" and "2 MB" in seen["message"]
    note(client, "Long", "")
    assert len(add(client, ">Long: " + "c" * 20_000)["note"]["body"]) == 20_002


def test_half_a_title_with_a_colon_is_not_a_new_note(client: TestClient) -> None:
    note(client, "Proj: Alpha")
    seen = plan(client, ">Proj: Al")
    assert (seen["status"], seen["new_note"], seen["line"]) == ("typing", False, "")
    assert [s["title"] for s in seen["suggestions"]] == ["Proj: Alpha"]
    assert plan(client, ">Proj: milk")["status"] == "no_note"


def test_two_first_log_lines_at_once_make_one_journal(client: TestClient) -> None:
    with ThreadPoolExecutor(2) as pool:
        codes = list(
            pool.map(
                lambda t: client.post("/api/note-lines", json={"text": t}).status_code,
                ["log: one", "log: two"],
            )
        )
    assert codes == [201, 201]
    titles = client.get("/api/notes/titles").json()
    journals = [n for n in titles if n["kind"] == "journal"]
    assert len(journals) == 1
    assert {"one", "two"} <= set(body_of(client, journals[0]["id"]).split())


def test_overwrite_with_mine_keeps_the_stored_text_in_history(client: TestClient) -> None:
    n = note(client, "Shared", "start")
    theirs = client.patch(f"/api/notes/{n['id']}", json={"body": "theirs"}).json()
    mine = client.patch(f"/api/notes/{n['id']}", json={"body": "mine", "keep_stored": True}).json()
    assert mine["body"] == "mine" and mine["version"] > theirs["version"]
    versions = client.get(f"/api/notes/{n['id']}/versions").json()
    assert ("theirs", "before overwrite") in [(v["body"], v["reason"]) for v in versions]

    assert client.post("/api/lock/setup", json={"password": PASSWORD}).status_code < 300
    assert client.post(f"/api/notes/{n['id']}/lock").status_code == 200
    client.patch(f"/api/notes/{n['id']}", json={"body": "mine again", "keep_stored": True})
    versions = client.get(f"/api/notes/{n['id']}/versions").json()
    assert ("mine", "before overwrite") in [(v["body"], v["reason"]) for v in versions]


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


def test_a_line_is_put_away_once_and_then_never_written(client: TestClient) -> None:
    target = note(client, "Arrival", "start\n")
    ask = {"key": "arrived-key-1", "text": ">Arrival: once"}

    def put_away(**extra: object) -> str:
        r = client.post("/api/note-lines/put-away", json=ask | extra)
        if r.status_code != 200:
            return str(r.status_code)
        holder.append(r.json()["note_id"])
        return r.json()["state"]

    holder: list[str | None] = []
    assert put_away() == "waiting"
    # the lock is not open (none is set up): nothing is recorded, and the line can still be added
    assert put_away(note_id=target["id"]) == "423"
    assert client.post("/api/note-lines", json=ask).status_code == 201
    assert put_away() == put_away(note_id=target["id"]) == "arrived"
    assert holder[-2:] == [target["id"]] * 2

    client.post("/api/lock/setup", json={"password": "office secret 42"})
    ask = {"key": "arrived-key-2", "text": ">Arrival: kept"}
    assert put_away(note_id=target["id"]) == "kept"
    assert put_away(note_id=target["id"]) == put_away() == "kept"
    assert len(set(holder[-3:])) == 1 and holder[-1] != target["id"]  # the one copy, named
    # the key with other words is refused, and makes no second copy
    other = {"text": ">Arrival: other words"}
    assert put_away(**other) == put_away(note_id=target["id"], **other) == "409"
    late = client.post("/api/note-lines", json=ask)
    assert (late.status_code, late.json()["error"]) == (409, "KeptAsCopyError")
    assert "kept" not in body_of(client, target["id"])
    titles = [n["title"] for n in client.get("/api/notes/titles").json()]
    assert titles.count("Arrival (unsaved copy)") == 1
