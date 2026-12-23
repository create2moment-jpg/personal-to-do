"""Files kept with a note (B-154): any file, stored like a picture, never lost and never shown."""

from __future__ import annotations

import hashlib
import io
import tarfile
import zipfile

import pytest
from fastapi.testclient import TestClient

from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container
from ppos.domain.pictures import MAX_FILE_BYTES, pictures_in
from ppos.infrastructure.backup import create_backup
from ppos.infrastructure.config import Settings
from ppos.shared.errors import LockedError, ValidationError

PW = "correct horse"
PDF = b"%PDF-1.4\n" + hashlib.sha256(b"salary").digest() * 3000


def name_of(data: bytes, ext: str = "pdf") -> str:
    return f"{hashlib.sha256(data).hexdigest()}.{ext}"


def link(data: bytes, ext: str = "pdf", words: str = "report.pdf") -> str:
    return f'[{words}](/api/notes/files/{name_of(data, ext)} "96 KB")'


def stored(settings: Settings) -> tuple[set[str], int]:
    found = [p for p in (settings.local_data_dir / "note-files").rglob("*") if p.is_file()]
    return {p.name for p in found if p.suffix != ".enc"}, sum(p.suffix == ".enc" for p in found)


def test_only_a_plain_ending_is_kept_of_the_name(container: Container) -> None:
    save = container.notes.save_file
    assert save("../../Report.PDF", PDF) == name_of(PDF)
    assert save("archive.tar.gz", b"z") == name_of(b"z", "gz")
    for odd in ("noending", "x.part", "x.enc", "x.p d f", "x.", "x.abcdefghijk"):
        assert save(odd, b"q") == name_of(b"q", "bin"), odd
    assert save("fake.png", b"<script>") == name_of(b"<script>", "bin")
    real = b"\x89PNG\r\n\x1a\n" + b"1" * 20
    assert save("real.png", real) == name_of(real, "png")
    with pytest.raises(ValidationError):
        save("empty.txt", b"")
    with pytest.raises(ValidationError):
        save("big.zip", bytes(MAX_FILE_BYTES + 1))


def test_a_file_of_a_locked_note_is_encrypted_from_the_first_byte(container: Container) -> None:
    c, s = container, container.settings
    c.locks.setup(PW)
    n = c.notes.create(title="N", body="x").id
    c.notes.lock(n)
    assert c.notes.save_file("salary.pdf", PDF, n) == name_of(PDF)
    assert stored(s) == (set(), 1)
    assert c.notes.attachment(name_of(PDF)) == (PDF, "application/octet-stream", True)
    c.notes.update(n, {"body": link(PDF)})
    c.locks.lock()
    with pytest.raises(LockedError):
        c.notes.attachment(name_of(PDF))


def test_locking_encrypts_files_and_nothing_is_removed(container: Container) -> None:
    c, s = container, container.settings
    n = c.notes.create(title="N", body="").id
    c.notes.save_file("report.pdf", PDF, n)
    c.notes.update(n, {"body": link(PDF)}, force_snapshot=True)
    c.notes.update(n, {"body": "taken out again"}, force_snapshot=True)  # only a version has it
    c.locks.setup(PW)
    c.notes.lock(n)
    assert stored(s) == (set(), 1)
    c.notes.delete(n)
    c.pictures.everything()
    assert stored(s) == (set(), 1)  # in the trash: kept


def test_an_upload_counts_as_used_before_its_note_is_saved(container: Container) -> None:
    c, s = container, container.settings
    c.locks.setup(PW)
    private = c.notes.create(title="P", body="").id
    c.notes.save_file("report.pdf", PDF, private)
    c.notes.update(private, {"body": link(PDF)})
    c.notes.lock(private)
    assert stored(s) == (set(), 1)
    open_note = c.notes.create(title="O", body="").id
    c.notes.save_file("copy.pdf", PDF, open_note)  # the same content, used openly now
    c.pictures.everything()  # as after an unlock, before the open note is saved
    assert stored(s) == ({name_of(PDF)}, 1)
    c.notes.update(open_note, {"body": link(PDF)})
    c.pictures.everything()
    c.locks.lock()
    assert c.notes.attachment(name_of(PDF))[0] == PDF


def test_an_upload_to_a_new_note_after_a_deleted_one_stays_until_it_is_saved(
    container: Container,
) -> None:
    c, s = container, container.settings
    c.locks.setup(PW)
    gone = c.notes.create(title="G", body="").id
    c.notes.save_file("report.pdf", PDF, gone)
    c.notes.update(gone, {"body": link(PDF)})
    c.notes.lock(gone)
    c.notes.delete(gone)  # only the locked trash has it
    new = c.notes.create(title="New", body="").id
    c.notes.save_file("report.pdf", PDF, new)
    c.pictures.everything()
    assert stored(s) == ({name_of(PDF)}, 1)


def test_locked_right_after_an_upload_the_file_follows_once_saved(container: Container) -> None:
    c, s = container, container.settings
    c.locks.setup(PW)
    n = c.notes.create(title="N", body="").id
    c.notes.save_file("report.pdf", PDF, n)
    c.notes.lock(n)  # the text with the link is not there yet
    c.notes.update(n, {"body": link(PDF)})
    assert stored(s) == (set(), 1)


def test_over_the_api_a_file_is_only_ever_saved_never_shown(client: TestClient) -> None:
    html = b"<!doctype html><script>alert(1)</script>"
    r = client.post("/api/notes/attachments", params={"filename": "page.html"}, content=html)
    assert r.status_code == 200, r.text
    got = client.get(r.json()["url"])
    assert got.content == html
    assert got.headers["content-type"] == "application/octet-stream"
    assert got.headers["content-disposition"] == "attachment"
    assert got.headers["x-content-type-options"] == "nosniff"
    assert got.headers["content-security-policy"] == "sandbox"
    again = client.get(r.json()["url"], headers={"If-None-Match": got.headers["etag"]})
    assert again.status_code == 304
    for bad in ("..%2f..%2fdb", "a" * 64 + ".ab%20c", "a" * 64 + ".pdf"):
        assert client.get(f"/api/notes/files/{bad}").status_code == 404
    # without a name it is a picture, as before
    assert client.post("/api/notes/attachments", content=html).status_code == 422


def test_export_import_and_backup_carry_files(container: Container) -> None:
    c, s = container, container.settings
    c.notes.save_file("report.pdf", PDF)
    c.notes.create(title="N", body=link(PDF, words="Q3 [final] report.pdf"))
    assert pictures_in(link(PDF))
    export = c.vault.export_zip()
    z = zipfile.ZipFile(io.BytesIO(export))
    assert z.read(f"attachments/{name_of(PDF)}") == PDF
    text = z.read(next(n for n in z.namelist() if n.endswith("N.md"))).decode()
    assert f'[Q3 [final] report.pdf](attachments/{name_of(PDF)} "96 KB")' in text

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as vault:
        vault.writestr("Other.md", "See [the [old] plan](files/plan.docx) and ![[sheet.xlsx]]")
        vault.writestr("files/plan.docx", b"plan")
        vault.writestr("files/sheet.xlsx", b"sheet")
        vault.writestr("files/unused.bin", b"nobody links it")
    done = c.vault.import_files("v.zip", buf.getvalue())
    assert (done.attachments_imported, done.attachments_skipped) == (2, 1)
    body = next(x for x in c.notes.find(NoteQuery(limit=10)) if x.title == "Other").body
    assert f"[the [old] plan](/api/notes/files/{name_of(b'plan', 'docx')})" in body
    assert f"[sheet.xlsx](/api/notes/files/{name_of(b'sheet', 'xlsx')})" in body

    with tarfile.open(create_backup(s).path) as tar:
        assert f"note-files/{name_of(PDF)[:2]}/{name_of(PDF)}" in tar.getnames()


def test_a_large_export_comes_back(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    big = [bytes([i]) * (30 * 1024 * 1024) for i in (1, 2)]  # over what one import took before
    links = []
    for i, data in enumerate(big):
        r = client.post("/api/notes/attachments", params={"filename": f"{i}.bin"}, content=data)
        assert r.status_code == 200, r.text
        links.append(f"[{i}.bin]({r.json()['url']})")
    client.post("/api/notes", json={"title": "Big", "body": "\n\n".join(links)})
    export = io.BytesIO(client.get("/api/notes/export.zip").content)
    out = io.BytesIO()  # stored, so that the zip itself is large too
    with zipfile.ZipFile(export) as src, zipfile.ZipFile(out, "w") as dst:
        for info in src.infolist():
            dst.writestr(info.filename, src.read(info))
    assert len(out.getvalue()) > 50 * 1024 * 1024
    r = client.post("/api/notes/import", params={"filename": "v.zip"}, content=out.getvalue())
    assert r.status_code == 200, r.text
    assert (r.json()["attachments_imported"], r.json()["errors"]) == (2, [])
    from ppos_api.routes import notes

    monkeypatch.setattr(notes, "MAX_IMPORT", 100)
    r = client.post("/api/notes/import", params={"filename": "v.zip"}, content=out.getvalue())
    assert r.status_code == 422 and "2 GB at most" in r.text


def test_a_name_is_found_by_search_but_not_in_a_locked_note(client: TestClient) -> None:
    def found(q: str) -> list[str]:
        return [h["title"] for h in client.get("/api/search", params={"q": q}).json()]

    r = client.post("/api/notes/attachments", params={"filename": "x.pdf"}, content=PDF)
    body = f'[Quarterly ledger.pdf]({r.json()["url"]} "96 KB")'
    note = client.post("/api/notes", json={"title": "Papers", "body": body}).json()["id"]
    assert found("ledger") == ["Papers"]
    assert found("quarterly ledger.pdf") == ["Papers"]
    hit = client.get("/api/search", params={"q": "ledger"}).json()[0]
    assert hit["snippet"] == "Quarterly [ledger].pdf"  # the words and the match, no address
    client.post("/api/lock/setup", json={"password": PW})
    client.post(f"/api/notes/{note}/lock")
    assert found("ledger") == []


def test_files_are_never_read_for_words(container: Container) -> None:
    c = container
    c.notes.save_file("report.pdf", PDF)
    c.notes.create(title="N", body=link(PDF))
    with c.uow.read() as uow:
        assert uow.picture_text.owners() == {}
