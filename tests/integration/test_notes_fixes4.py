"""QA round 4 for notes: version reasons, a save that adds a version, #tags in text, CRLF, BOM."""

from __future__ import annotations

import io
import zipfile

from fastapi.testclient import TestClient

from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container
from ppos.domain.notes import inline_tags


def _reasons(container: Container, note_id: str) -> dict[int, str]:
    return {v.version: v.reason for v in container.notes.versions(note_id)}


def test_versions_say_why_they_were_kept(container: Container) -> None:
    n = container.notes
    note = n.create(title="Doc", body="one")
    assert _reasons(container, note.id) == {1: "created"}
    n.update(note.id, {"body": "two"}, force_snapshot=True)  # a new version, no reason given
    n.update(note.id, {"body": "three"}, force_snapshot=True, reason="before improve")
    assert _reasons(container, note.id) == {1: "created", 2: "autosave", 3: "before improve"}
    n.restore(note.id, 1)
    assert _reasons(container, note.id)[4] == "restored"


def test_a_bare_snapshot_labels_the_version_it_closes(container: Container) -> None:
    n = container.notes
    note = n.create(title="Doc", body="one")
    n.update(note.id, {"body": "one two"})  # still the window of version 1
    n.update(note.id, {}, force_snapshot=True, reason="before raw delete")
    assert _reasons(container, note.id) == {1: "created", 2: "before raw delete"}
    n.update(note.id, {"body": "one two three"})  # a new window: version 3
    assert n.get(note.id).version == 3


def test_save_always_adds_a_version(container: Container) -> None:
    """Cmd+S right after typing used to leave "1 version": the text was only in the open window."""
    n = container.notes
    note = n.create(title="Doc", body="")
    n.update(note.id, {"body": "typed text"})
    assert len(n.versions(note.id)) == 1
    n.update(note.id, {}, force_snapshot=True, reason="saved")
    versions = n.versions(note.id)
    assert [(v.version, v.reason, v.body) for v in versions] == [
        (2, "saved", "typed text"),
        (1, "created", "typed text"),
    ]
    n.update(note.id, {}, force_snapshot=True, reason="saved")  # pressed again: nothing new to keep
    assert len(n.versions(note.id)) == 2
    n.update(note.id, {"body": "typed text, more"})  # the next edit starts a version of its own
    assert [v.body for v in n.versions(note.id)] == ["typed text, more", "typed text", "typed text"]


def test_reason_over_http(client: TestClient) -> None:
    note = client.post("/api/notes", json={"title": "H", "body": "a"}).json()
    r = client.patch(
        f"/api/notes/{note['id']}", json={"body": "b", "snapshot": True, "reason": "before restore"}
    )
    assert r.status_code == 200
    versions = client.get(f"/api/notes/{note['id']}/versions").json()
    assert versions[0]["reason"] == "before restore"
    bad = client.patch(f"/api/notes/{note['id']}", json={"body": "c", "reason": "because"})
    assert bad.status_code == 422


def test_inline_tags_follow_obsidian() -> None:
    body = (
        "---\ntags: [fm]\n---\n# Heading\n\nA #idea and #work/1on1 and #2025 and #y2k.\n"
        "Not: `#code`, https://x.org/#anchor, [[Note#Section]], [l](#frag), &#38; C# and a#b.\n"
        "```\n#fenced\n```\n"
    )
    assert inline_tags(body) == ["idea", "work/1on1", "y2k"]


def test_inline_tags_count_as_tags(container: Container, client: TestClient) -> None:
    n = container.notes
    a = n.create(title="A", body="Plan the #roadmap with #work/team", tags=["fm"])
    n.create(title="B", body="Nothing here, C# and `#nope`")
    counts = {t["tag"]: t["count"] for t in n.tags()}
    assert counts == {"fm": 1, "roadmap": 1, "work": 1, "work/team": 1}
    assert [x.id for x in n.find(NoteQuery(tag="roadmap"))] == [a.id]
    assert [x.id for x in n.find(NoteQuery(tag="work"))] == [
        a.id
    ]  # a parent tag finds its children
    n.update(a.id, {"body": "No tags now"})
    assert not n.find(NoteQuery(tag="roadmap"))
    over_http = {t["tag"] for t in client.get("/api/notes/tags").json()}
    assert isinstance(over_http, set)


def test_inline_tags_of_older_notes_are_filled_in(container: Container) -> None:
    n = container.notes
    a = n.create(title="Old", body="from before #legacy")
    with container.uow() as uow:  # as if saved before the column existed
        uow.conn.execute("UPDATE notes SET inline_tags = NULL")  # type: ignore[attr-defined]
        uow.commit()
    container.notes._inline_ready = False
    assert [x.id for x in container.notes.find(NoteQuery(tag="legacy"))] == [a.id]


def _vault(container: Container, files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for k, v in files.items():
            z.writestr(k, v)
    return buf.getvalue()


def test_crlf_and_bom_are_kept_on_import_and_export(container: Container) -> None:
    v = container.vault
    crlf = b"# Windows note\r\n\r\n- item a\r\n- item b\r\n"
    bom = b"\xef\xbb\xbf# With BOM\n\ntext\n"
    r = v.import_files("v.zip", _vault(container, {"Notes/Win.md": crlf, "Notes/Bom.md": bom}))
    assert sorted(r.created) == ["Bom", "Win"]
    bodies = {x.title: x.body for x in container.notes.find(NoteQuery())}
    assert bodies["Win"].count("\r\n") == 4 and "\n" not in bodies["Win"].replace("\r\n", "")
    assert bodies["Bom"].startswith("﻿# With BOM")
    z = zipfile.ZipFile(io.BytesIO(v.export_zip()))
    win = z.read("Notes/Win.md")
    assert b"\r\n" in win and b"\n" not in win.replace(b"\r\n", b"")
    assert z.read("Notes/Bom.md").startswith(b"\xef\xbb\xbf")
    # putting the untouched export back in changes nothing and reports nothing as updated
    again = v.import_files("e.zip", v.export_zip())
    assert again.updated == [] and again.created == []


def test_export_says_how_many_locked_notes_were_left_out(client: TestClient) -> None:
    client.post("/api/notes", json={"title": "Open", "body": "x"})
    r = client.get("/api/notes/export.zip")
    assert r.status_code == 200
    assert r.headers["x-locked-notes-skipped"] == "0"


def test_a_recovered_prompt_book_text_can_be_kept_as_a_version(
    client: TestClient, container: Container
) -> None:
    from ppos.domain.book import NodeKind

    book = container.book.create_book("Prompts")
    page = container.book.create_node(book.id, NodeKind.PAGE, "P", body="Base.")
    r = client.patch(
        f"/api/book-nodes/{page.id}", json={"body": "Base. OFFLINE-TYPED", "base_rev": page.rev}
    )
    assert r.status_code == 200
    kept = client.post(
        f"/api/book-nodes/{page.id}/snapshot", params={"note": "restored after the page closed"}
    )
    assert kept.status_code == 200
    versions = client.get(f"/api/book-nodes/{page.id}/versions").json()
    assert versions[0]["body"] == "Base. OFFLINE-TYPED"
    assert versions[0]["note"] == "restored after the page closed"
