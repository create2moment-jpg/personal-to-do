"""QA round 2 for notes: stale snapshots, trash, pictures, careful import, front matter."""

from __future__ import annotations

import io
import struct
import zipfile
import zlib

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import NoteQuery
from ppos.application.vault import parse_markdown
from ppos.bootstrap import Container, build_container
from ppos.domain.notes import NoteKind
from ppos.infrastructure.config import Settings
from ppos.infrastructure.jobs import InlineJobRunner
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError, NotFoundError


def _png(extra: bytes = b"") -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        )

    raw = zlib.compress(b"\x00\xff\x00\x00" + extra)
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", raw) + chunk(b"IEND", b"")


def _zip(files: dict[str, str | bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for k, v in files.items():
            z.writestr(k, v)
    return buf.getvalue()


# --- N-2: a bare snapshot checks the revision
def test_bare_snapshot_on_a_stale_revision_is_refused(container: Container) -> None:
    n = container.notes
    note = n.create(title="Doc", body="base")
    n.update(note.id, {"body": "base + other tab"}, base_rev=note.rev)  # the other tab saved
    with pytest.raises(ConflictError):
        n.update(note.id, {}, force_snapshot=True, base_rev=note.rev)  # this tab's Cmd+S
    fresh = n.get(note.id)
    assert (
        n.update(note.id, {}, force_snapshot=True, base_rev=fresh.rev).rev == fresh.rev
    )  # no bump


def test_bare_snapshot_over_http_is_409(client: TestClient) -> None:
    note = client.post("/api/notes", json={"body": "one"}).json()
    client.patch(f"/api/notes/{note['id']}", json={"body": "two", "base_rev": note["rev"]})
    r = client.patch(f"/api/notes/{note['id']}", json={"snapshot": True, "base_rev": note["rev"]})
    assert r.status_code == 409


# --- trash
def test_deleted_note_can_be_restored_with_its_history(
    container: Container, clock: FixedClock
) -> None:
    n = container.notes
    a = n.create(title="Alpha", body="first")
    n.update(a.id, {"body": "second"}, force_snapshot=True)
    b = n.create(title="Beta", body="links to [[Alpha]]")
    assert n.delete(a.id) is True
    assert all(x.id != a.id for x in n.find(NoteQuery()))
    with pytest.raises(NotFoundError):
        n.get(a.id)
    assert [t["title"] for t in n.trashed()] == ["Alpha"]
    back = n.restore_deleted(a.id)
    assert back.id == a.id and back.body == "second"
    assert [v.version for v in n.versions(a.id)] == [2, 1]
    assert n.connections(a.id)["backlinks"][0]["note_id"] == b.id  # the link index came back
    assert n.trashed() == []


def test_deleted_notes_stay_until_the_trash_is_emptied(
    container: Container, clock: FixedClock
) -> None:
    n = container.notes
    a = n.create(title="Old", body="x")
    n.delete(a.id)
    clock.advance(days=400)
    b = n.create(title="Later", body="y")
    n.delete(b.id)  # deleting another note must not sweep the old one away
    assert {t["title"] for t in n.trashed()} == {"Old", "Later"}
    assert n.restore_deleted(a.id).id == a.id
    assert n.empty_trash(container.clock.now().isoformat(), 1)["removed"] == 1  # only on request
    assert n.trashed() == []
    with pytest.raises(NotFoundError):
        n.restore_deleted(b.id)


def test_trashed_note_is_out_of_search(container: Container) -> None:
    n = container.notes
    a = n.create(title="Zebra", body="quokkaword")
    assert container.search("quokkaword")
    n.delete(a.id)
    assert not container.search("quokkaword")
    n.restore_deleted(a.id)
    assert container.search("quokkaword")


def test_empty_note_delete_only_when_still_empty(container: Container) -> None:
    n = container.notes
    empty = n.create(title="", body="")
    filled = n.create(title="", body="")
    n.update(filled.id, {"body": "typed in another tab"})
    assert n.delete(filled.id, only_if_empty=True) is False
    assert n.get(filled.id).body == "typed in another tab"
    assert n.delete(empty.id, only_if_empty=True) is True


def test_trash_over_http(client: TestClient) -> None:
    note = client.post("/api/notes", json={"title": "Gone", "body": "text"}).json()
    assert client.delete(f"/api/notes/{note['id']}").status_code == 204
    assert client.get(f"/api/notes/{note['id']}").status_code == 404
    assert [t["id"] for t in client.get("/api/notes/trash").json()["items"]] == [note["id"]]
    back = client.post(f"/api/notes/trash/{note['id']}/restore").json()
    assert back["body"] == "text" and back["id"] == note["id"]
    client.delete(f"/api/notes/{note['id']}")
    assert client.delete(f"/api/notes/trash/{note['id']}").status_code == 204
    assert client.post(f"/api/notes/trash/{note['id']}/restore").status_code == 404


# --- pictures
def test_pictures_are_stored_and_served(client: TestClient) -> None:
    png = _png()
    r = client.post("/api/notes/attachments", content=png)
    assert r.status_code == 200
    got = client.get(r.json()["url"])
    assert got.content == png and got.headers["content-type"] == "image/png"
    assert client.post("/api/notes/attachments", content=b"not an image").status_code == 422
    assert client.get("/api/notes/files/../../etc/passwd").status_code in (404, 422)


def test_export_and_import_carry_pictures(container: Container) -> None:
    name = container.notes.save_attachment(_png())
    container.notes.create(title="Shots", body=f"look ![shot](/api/notes/files/{name})")
    z = zipfile.ZipFile(io.BytesIO(container.vault.export_zip()))
    assert f"attachments/{name}" in z.namelist()
    text = z.read("Notes/Shots.md").decode()
    assert f"![shot](attachments/{name})" in text
    # an Obsidian vault with an image next to the note, used two ways
    vault = _zip(
        {
            "V/Trip.md": "Photo ![[beach.png]] and ![alt](attachments/beach.png)",
            "V/attachments/beach.png": _png(b"x"),
        }
    )
    r = container.vault.import_files("v.zip", vault)
    assert r.attachments_imported == 1 and r.attachments_skipped == 0
    body = next(x for x in container.notes.find(NoteQuery()) if x.title == "Trip").body
    stored = container.notes.save_attachment(_png(b"x"))
    assert (
        body == f"Photo ![beach](/api/notes/files/{stored}) and ![alt](/api/notes/files/{stored})"
    )


# --- N-9: import never overwrites newer local edits
def test_older_export_does_not_overwrite_newer_edits(
    container: Container, clock: FixedClock
) -> None:
    n, v = container.notes, container.vault
    topic = n.create(title="Topic", body="exported text")
    export = v.export_zip()
    clock.advance(hours=2)
    n.update(topic.id, {"body": "IMPORTANT NEW WORK written after the export"})
    preview = v.import_files("e.zip", export, dry_run=True)
    assert preview.dry_run and preview.kept_local == ["Topic"] and not preview.updated
    assert n.get(topic.id).body.startswith("IMPORTANT")  # a preview writes nothing
    r = v.import_files("e.zip", export)
    assert r.kept_local == ["Topic"] and r.updated == []
    assert n.get(topic.id).body == "IMPORTANT NEW WORK written after the export"
    # as a copy
    c = v.import_files("e.zip", export, newer="copy")
    assert c.created == ["Topic (from vault)"]
    assert n.get(topic.id).body.startswith("IMPORTANT")
    # on purpose
    o = v.import_files("e.zip", export, newer="overwrite")
    assert o.updated == ["Topic"] and n.get(topic.id).body.strip() == "exported text"


def test_file_edited_in_obsidian_after_export_updates_the_note(container: Container) -> None:
    n, v = container.notes, container.vault
    note = n.create(title="Topic", body="exported text")
    z = zipfile.ZipFile(io.BytesIO(v.export_zip()))
    path = "Notes/Topic.md"
    edited = z.read(path).decode().replace("exported text", "edited in Obsidian")
    r = v.import_files("t.md", edited.encode())
    assert r.updated == ["Topic"] and n.get(note.id).body.strip() == "edited in Obsidian"


def test_file_without_a_date_that_differs_is_a_conflict(container: Container) -> None:
    n, v = container.notes, container.vault
    note = n.create(title="Topic", body="mine")
    f = f"---\ntitle: Topic\nppos_id: {note.id}\n---\nTheirs"
    r = v.import_files("t.md", f.encode())
    assert r.conflicts == ["Topic"] and n.get(note.id).body == "mine"


def test_dry_run_over_http(client: TestClient, clock: FixedClock) -> None:
    note = client.post("/api/notes", json={"title": "Plan", "body": "v1"}).json()
    z = client.get("/api/notes/export.zip").content
    clock.advance(hours=1)
    client.patch(f"/api/notes/{note['id']}", json={"body": "v2 typed after"})
    r = client.post("/api/notes/import?filename=a.zip&dry_run=true", content=z).json()
    assert r["dry_run"] is True and r["kept_local"] == ["Plan"] and r["created"] == []
    assert client.get(f"/api/notes/{note['id']}").json()["body"] == "v2 typed after"


# --- N-11: front matter the person wrote survives export
def test_export_merges_into_the_users_front_matter(container: Container) -> None:
    n, v = container.notes, container.vault
    n.create(
        title="FM",
        body=(
            "---\ntags: [a, b]\naliases:\n  - X\ncreated: 2024-01-01\nmood: calm\n---\n"
            "# Heading\n\ntext"
        ),
        tags=["own"],
    )
    z = zipfile.ZipFile(io.BytesIO(v.export_zip()))
    text = z.read("Notes/FM.md").decode()
    assert text.count("---\n") == 2  # exactly one front-matter block
    meta, body = parse_markdown(text)
    assert meta["tags"] == ["own", "a", "b"]
    assert meta["created"] == "2024-01-01"  # theirs, verbatim
    assert str(meta["ppos_created"]).startswith("2026-")  # ours moved aside
    assert meta["mood"] == "calm" and meta["aliases"] == ["X"]
    assert body.strip().startswith("# Heading")
    n.delete(n.find(NoteQuery())[0].id)
    # re-importing into a clean workspace keeps their created: and gets the tags as tags
    fresh = v.import_files("FM.md", text.encode())
    assert fresh.created == ["FM"]
    got = next(x for x in n.find(NoteQuery()) if x.title == "FM" and "a" in x.tags)
    assert "created: 2024-01-01" in got.body and "mood: calm" in got.body
    assert sorted(got.tags) == ["a", "b", "own"]


# --- N-25: starred, note_date, daily notes
def test_starred_and_note_date_and_daily_notes_round_trip(container: Container) -> None:
    n, v = container.notes, container.vault
    from datetime import date

    m = n.create(
        title="Weekly sync", body="agenda", kind=NoteKind.MEETING, note_date=date(2026, 12, 5)
    )
    n.star(m.id, True)
    export = v.export_zip()
    for note in n.find(NoteQuery()):
        n.delete(note.id)
    r = v.import_files("e.zip", export)
    assert r.created == ["Weekly sync"]
    back = n.find(NoteQuery())[0]
    assert back.starred and back.note_date == date(2026, 12, 5) and back.kind == NoteKind.MEETING
    daily = v.import_files("d.zip", _zip({"Daily/2024-05-01.md": "Slept well"}))
    assert daily.created == ["2024-05-01"]
    j = next(x for x in n.find(NoteQuery()) if x.title == "2024-05-01")
    assert j.kind == NoteKind.JOURNAL and j.note_date == date(2024, 5, 1)


# --- N-16: path links to duplicate names
def test_path_links_follow_duplicate_titles(container: Container) -> None:
    n, v = container.notes, container.vault
    vault = _zip(
        {
            "V/Meeting notes.md": "root",
            "V/Projects/Meeting notes.md": "project",
            "V/Index.md": "See [[Projects/Meeting notes]] and [[Meeting notes]].",
        }
    )
    r = v.import_files("v.zip", vault)
    assert "Meeting notes (2)" in r.created
    index = next(x for x in n.find(NoteQuery()) if x.title == "Index")
    assert "[[Meeting notes (2)|Meeting notes]]" in index.body
    assert "[[Meeting notes]]" in index.body


# --- N-13: documents are found among many notes
def test_documents_are_found_when_many_notes_match(settings: Settings, clock: FixedClock) -> None:
    from ppos.application.documents import _MARKS

    container = build_container(settings, clock, jobs=InlineJobRunner())

    for i in range(70):
        container.notes.create(title=f"Note {i}", body="xylophonist xylophonist notes")
    r = container.documents.ingest("ref.txt", b"The xylophonist research paper. " * 5, "other")
    assert r.document.id
    hits = container.documents.search("xylophonist")
    assert hits and hits[0].document_id == r.document.id
    assert _MARKS[0] in hits[0].snippet  # matched words are marked with control characters
    assert any(h.entity_type.value == "chunk" for h in container.search("xylophonist", 20))


# --- N-27: renaming with locked notes around
def test_rename_reports_locked_notes(container: Container) -> None:
    n = container.notes
    container.locks.setup("correct horse battery")
    target = n.create(title="Target", body="x")
    secret = n.create(title="Secret", body="see [[Target]]")
    n.lock(secret.id)
    renamed = n.update(target.id, {"title": "Target 2"})
    assert renamed.links_locked == 1


def test_templates_do_not_make_two_notes_with_one_title(container: Container) -> None:
    n = container.notes
    tpl = n.create(title="Standup", body="x", kind=NoteKind.TEMPLATE)
    first = n.from_template(tpl.id, "Standup today")
    second = n.from_template(tpl.id, "Standup today")
    assert (first.title, second.title) == ("Standup today", "Standup today (2)")
