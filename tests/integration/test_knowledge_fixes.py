"""Third QA round: revisions on Prompt Book pages, the paged and filtered
notes list, and the vault keeping the person's own front matter."""

import io
import zipfile

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import NoteQuery
from ppos.application.vault import parse_markdown
from ppos.bootstrap import Container
from ppos.domain.book import NodeKind
from ppos.domain.notes import NoteKind
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError


def _zip(files: dict[str, str | bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for k, v in files.items():
            z.writestr(k, v)
    return buf.getvalue()


# ---------------------------------------------------------------- Prompt Book revisions


def test_book_page_save_is_refused_when_it_is_based_on_an_old_revision(
    container: Container,
) -> None:
    b = container.book.create_book("B")
    p = container.book.create_node(b.id, NodeKind.PAGE, "P", body="Base prompt.")
    assert p.rev == 0
    mine = container.book.update_node(p.id, {"body": "Base prompt. tab B"}, base_rev=p.rev)
    assert mine.rev == 1
    with pytest.raises(ConflictError):
        container.book.update_node(p.id, {"body": "Base prompt. tab A"}, base_rev=0)
    assert container.book.node(p.id).body == "Base prompt. tab B"  # nothing was overwritten
    ok = container.book.update_node(p.id, {"body": "Base prompt. tab A"}, base_rev=1)
    assert ok.rev == 2
    # no base revision = an overwrite on purpose (the person chose "overwrite with mine")
    assert container.book.update_node(p.id, {"rating": 4}).rev == 3


def test_book_page_keeps_the_text_an_edit_replaces(container: Container, clock: FixedClock) -> None:
    b = container.book.create_book("B")
    p = container.book.create_node(b.id, NodeKind.PAGE, "P", body="Original.")
    container.book.update_node(p.id, {"body": "Edit one."})
    clock.advance(minutes=5)
    container.book.update_node(p.id, {"body": "Edit two."})
    texts = [v.body for v in container.book.versions(p.id)]
    assert "Original." in texts and "Edit one." in texts  # the replaced text is recoverable


def test_book_api_conflict_is_409(client: TestClient) -> None:
    book = client.post("/api/books", json={"title": "B"}).json()
    page = client.post(
        "/api/book-nodes", json={"book_id": book["id"], "kind": "page", "body": "Base prompt."}
    ).json()
    assert page["rev"] == 0
    a = client.patch(
        f"/api/book-nodes/{page['id']}", json={"body": "Base prompt. B", "base_rev": 0}
    )
    assert a.status_code == 200 and a.json()["rev"] == 1
    stale = client.patch(
        f"/api/book-nodes/{page['id']}", json={"body": "Base prompt. A", "base_rev": 0}
    )
    assert stale.status_code == 409
    assert client.get(f"/api/book-nodes/{page['id']}").json()["body"] == "Base prompt. B"


# ---------------------------------------------------------------- the notes list


def test_notes_list_pages_through_everything_and_filters_on_the_server(client: TestClient) -> None:
    for i in range(130):
        client.post("/api/notes", json={"title": f"Note {i:03d}", "body": ""})
    client.post("/api/notes", json={"title": "Hybrid retrieval", "body": ""})
    first = client.get("/api/notes?limit=100")
    assert first.status_code == 200 and len(first.json()) == 100
    assert first.headers["X-Total-Count"] == "131"
    rest = client.get("/api/notes?limit=100&offset=100")
    assert len(rest.json()) == 31
    seen = {n["id"] for n in first.json()} | {n["id"] for n in rest.json()}
    assert len(seen) == 131  # every note is reachable, none twice
    hit = client.get("/api/notes?q=retrieval")
    assert [n["title"] for n in hit.json()] == ["Hybrid retrieval"]
    assert hit.headers["X-Total-Count"] == "1"
    wild = client.get("/api/notes?q=100%25")  # % and _ in the filter are text, not wildcards
    assert wild.json() == [] and wild.headers["X-Total-Count"] == "0"


# ---------------------------------------------------------------- vault


def _reexport(container: Container) -> dict[str, str]:
    z = zipfile.ZipFile(io.BytesIO(container.vault.export_zip()))
    return {n: z.read(n).decode() for n in z.namelist() if n.endswith(".md")}


def test_reimporting_an_untouched_export_changes_nothing_and_keeps_the_users_date(
    container: Container,
) -> None:
    body = (
        '---\ndate: 2025-03-14\ntags: [daily, journal]\nmood: 7\naliases: ["TFS"]\n---\n'
        "# Friday\n\nText"
    )
    n = container.notes.create(title="RT3 daily", body=body)
    zipped = container.vault.export_zip()
    r = container.vault.import_files("v.zip", zipped, dry_run=True)
    assert r.updated == [] and r.created == [] and "RT3 daily" in r.skipped
    r = container.vault.import_files("v.zip", zipped)
    assert r.updated == []
    assert container.notes.get(n.id).body == body  # nothing was rewritten

    # the user's own `date:` also survives an edit made in the file and imported back
    files = _reexport(container)
    path = next(p for p in files if "RT3 daily" in p)
    assert "date: 2025-03-14" in files[path]
    assert "ppos_keys:" in files[path]
    edited = files[path].replace("Text", "Text edited in Obsidian")
    # the exported file is older than the app's note: make it count as newer by overwriting
    r = container.vault.import_files("x.zip", _zip({path: edited}), newer="overwrite")
    assert r.updated == ["RT3 daily"]
    now = container.notes.get(n.id).body
    assert "date: 2025-03-14" in now and "mood: 7" in now and "Text edited in Obsidian" in now


def test_legacy_exports_without_ppos_keys_still_import_their_own_keys(container: Container) -> None:
    text = (
        '---\ntitle: "Old export"\nkind: idea\ndate: 2024-05-01\nstarred: true\n'
        "created: 2024-05-01T10:00:00+00:00\nupdated: 2024-05-01T10:00:00+00:00\n"
        "ppos_id: abc\n---\nBody"
    )
    r = container.vault.import_files("Old export.md", text.encode())
    assert r.created == ["Old export"]
    n = next(x for x in container.notes.find(NoteQuery()) if x.title == "Old export")
    assert n.kind == NoteKind.IDEA and n.starred and n.body.strip() == "Body"


def test_meta_roundtrip_of_the_keys_list() -> None:
    meta, _ = parse_markdown("---\nppos_keys: [title, kind, created]\n---\nx")
    assert meta["ppos_keys"] == ["title", "kind", "created"]


def test_import_keeps_a_picture_width_and_counts_only_real_pictures(container: Container) -> None:
    png = (
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00"
        b"\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\xff\xff?\x00\x05\xfe\x02\xfe\xa7\x9a\xa0\xa0"
        b"\x00\x00\x00\x00IEND\xaeB`\x82"
    )
    data = _zip(
        {
            "Pic.md": "A ![[photo.png|300]] and ![[fake.png]] and ![[plain.png]]",
            "photo.png": png,
            "fake.png": b"<html>not a picture</html>",
            "plain.png": png + b"\x00",
        }
    )
    dry = container.vault.import_files("v.zip", data, dry_run=True)
    assert (
        dry.attachments_imported == 2 and dry.attachments_skipped == 1
    )  # the fake one is not counted
    real = container.vault.import_files("v.zip", data)
    assert real.attachments_imported == 2
    note = next(n for n in container.notes.find(NoteQuery()) if n.title == "Pic")
    assert "![photo|300](/api/notes/files/" in note.body
