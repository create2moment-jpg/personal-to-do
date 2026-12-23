"""Files kept with a note (B-154): any file, stored like a picture, never lost and never shown."""

from __future__ import annotations

import hashlib
import io
import multiprocessing
import os
import signal
import sys
import tarfile
import time
import zipfile
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.application import pictures as moving
from ppos.application import vault as vault_module
from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container, build_container
from ppos.domain.pictures import MAX_FILE_BYTES, pictures_in
from ppos.infrastructure.backup import create_backup
from ppos.infrastructure.config import Settings
from ppos.infrastructure.document_store import sweep_parts
from ppos.shared.errors import LockedError, ValidationError

try:
    import fcntl
except ImportError:
    fcntl = None  # type: ignore[assignment]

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


def _killed_while_writing(data_dir: str, locked: bool) -> None:
    """In a process of its own: die with the bytes written and not yet in place."""
    c = build_container(Settings(local_data_dir=Path(data_dir), log_level="WARNING"))
    note = c.notes.create(title="N", body="x").id
    if locked:
        c.locks.setup(PW)
        c.notes.lock(note)
    os.fsync = lambda fd: os.kill(os.getpid(), signal.SIGKILL)
    c.notes.save_file("report.pdf", PDF, note)


def parts(data_dir: Path) -> list[Path]:
    return sorted(data_dir.rglob("*.part"))


@pytest.mark.skipif(sys.platform == "win32", reason="needs SIGKILL")
@pytest.mark.parametrize("locked", [False, True])
def test_a_killed_upload_leaves_nothing_readable(settings: Settings, locked: bool) -> None:
    build_container(settings)
    child = multiprocessing.get_context("spawn").Process(
        target=_killed_while_writing, args=(str(settings.local_data_dir), locked)
    )
    child.start()
    child.join(60)
    assert child.exitcode == -signal.SIGKILL
    (left,) = parts(settings.local_data_dir)
    assert (PDF in left.read_bytes()) is not locked  # a locked note's is never readable
    keep = [
        settings.local_data_dir / "note-files" / "ab" / "mine.part",
        settings.local_data_dir / "note-files" / f"{'a' * 64}.pdf.part",  # not where we write
        settings.local_data_dir / "documents" / "ab" / f"{'a' * 64}.pdf.part",
    ]
    for path in keep:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")
    board = settings.local_data_dir / "boards" / "ab" / f"{'b' * 64}.png.part"
    board.parent.mkdir(parents=True, exist_ok=True)
    board.write_bytes(b"x")
    assert sweep_parts(settings.local_data_dir) == 2
    assert parts(settings.local_data_dir) == sorted(keep)


@pytest.mark.skipif(sys.platform == "win32", reason="flock")
def test_an_upload_being_written_is_not_swept(container: Container) -> None:
    path = container.settings.local_data_dir / "note-files" / "ab" / f"{'a' * 64}.pdf.part"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("wb") as f:
        fcntl.flock(f.fileno(), fcntl.LOCK_EX)
        assert sweep_parts(container.settings.local_data_dir) == 0
    assert sweep_parts(container.settings.local_data_dir) == 1


def test_after_the_hour_the_file_is_encrypted_without_another_save(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    c, s = container, container.settings
    c.locks.setup(PW)
    private = c.notes.create(title="P", body="").id
    c.notes.lock(private)
    c.notes.save_file("report.pdf", PDF, private)
    c.notes.update(private, {"body": link(PDF)})
    other = c.notes.create(title="O", body="").id
    monkeypatch.setattr(moving, "ARRIVING_FOR", 1.0)
    c.notes.save_file("report.pdf", PDF, other)  # never saved
    assert c.pictures.still_open(note_id=private) == 0  # held for the hour only: not "used"
    c.pictures.everything()
    assert stored(s) == ({name_of(PDF)}, 1)
    deadline = time.monotonic() + 20
    while stored(s) != (set(), 1) and time.monotonic() < deadline:
        time.sleep(0.1)
    assert stored(s) == (set(), 1)


def test_a_body_without_a_length_is_stopped_at_the_limit(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ppos_api.routes import notes

    monkeypatch.setattr(notes, "MAX_FILE_BYTES", 1000)
    sent = []

    def body() -> Iterator[bytes]:
        for _ in range(100):
            sent.append(1)
            yield bytes(600)

    r = client.post("/api/notes/attachments", params={"filename": "a.bin"}, content=body())
    assert r.status_code == 422 and "50 MB" in r.text


def test_import_leaves_code_alone_takes_angle_brackets_and_cleans_names(
    container: Container,
) -> None:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as vault:
        vault.writestr(
            "Other.md",
            "[a b](<files/a b.pdf>) `[x](files/x.pdf)`\n\n```\n![[x.pdf]]\n[x](files/x.pdf)\n```\n"
            "\n[pay\u202efdp.exe](files/x.pdf)",
        )
        vault.writestr("files/a b.pdf", b"ab")
        vault.writestr("files/x.pdf", b"x")
    done = container.vault.import_files("v.zip", buf.getvalue())
    assert done.errors == []
    body = next(iter(container.notes.find(NoteQuery(limit=5)))).body
    assert f"[a b](/api/notes/files/{name_of(b'ab')})" in body
    assert "`[x](files/x.pdf)`" in body and "```\n![[x.pdf]]\n[x](files/x.pdf)\n```" in body
    assert f"[payfdp.exe](/api/notes/files/{name_of(b'x')})" in body


def test_an_export_says_what_the_import_will_not_take(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    client.post("/api/notes", json={"title": "N", "body": "words"})
    assert "x-import-limit" not in client.get("/api/notes/export.zip").headers
    monkeypatch.setattr(vault_module, "MAX_FILE", 3)
    r = client.get("/api/notes/export.zip")
    assert "over 2 MB" in r.headers["x-import-limit"]
    assert b"over 2 MB" in zipfile.ZipFile(io.BytesIO(r.content)).read("README.txt")


def test_export_everything_holds_the_files_of_notes_with_the_locked_rule(
    client: TestClient,
) -> None:
    client.post("/api/lock/setup", json={"password": PW})
    other = b"%PDF secret"
    for data, title in ((PDF, "Open"), (other, "Shut")):
        note = client.post("/api/notes", json={"title": title, "body": ""}).json()["id"]
        url = client.post(
            "/api/notes/attachments", params={"filename": "r.pdf", "note_id": note}, content=data
        ).json()["url"]
        rev = client.get(f"/api/notes/{note}").json()["rev"]
        client.patch(
            f"/api/notes/{note}", json={"body": f"[{title} r.pdf]({url})", "base_rev": rev}
        )
        if title == "Shut":
            client.post(f"/api/notes/{note}/lock")

    def export(include: bool) -> zipfile.ZipFile:
        r = client.post(
            "/api/export-all", json={"include_locked": include, "readable_by_anyone": include}
        )
        assert r.status_code == 200, r.text
        return zipfile.ZipFile(io.BytesIO(r.content))

    z = export(False)
    assert z.read(f"notes/attachments/{name_of(PDF)}") == PDF
    assert f"notes/attachments/{name_of(other)}" not in z.namelist()
    assert ">Open r.pdf</a>" in z.read("index.html").decode()
    z = export(True)
    assert z.read(f"notes/attachments/{name_of(other)}") == other
    assert ">Shut r.pdf</a>" in z.read("index.html").decode()
