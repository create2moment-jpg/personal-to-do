"""An address of a stored picture counts however it is written, wherever it would still open."""

from __future__ import annotations

import io
import time
import zipfile

import pytest

from ppos.application import notes as writing
from ppos.application import pictures as moving
from ppos.bootstrap import Container
from ppos.domain.pictures import Picture, names_in, pictures_in
from ppos.shared.errors import LockedError

PW = "correct horse"
SHA = "ab12" * 16
NAME = f"{SHA}.png"
NOTE, BOARD = Picture("note-files", NAME), Picture("boards", NAME)


def png(seed: str) -> bytes:
    return b"\x89PNG\r\n\x1a\n" + seed.encode() * 40


# {n} is the stored name, {s} its hash. Each of these opens the file in a browser or at the server.
SPELLINGS = {
    "escaped dot": "![a](/api/notes/files/{s}\\.png)",
    "twice escaped": "![a](/api/notes/files/{s}\\\\.png)",
    "escaped slashes": "![a](\\/api\\/notes\\/files\\/{n})",
    "named entity": "![a](/api/notes/files/{s}&period;png)",
    "number entity": "![a](/api/notes/files/{s}&#x2E;png)",
    "entity slash": "![a](&sol;api&sol;notes&sol;files&sol;{n})",
    "percent dot": "![a](/api/notes/files/{s}%2Epng)",
    "percent letter": "![a](/api/notes/files/{s}.pn%67)",
    "percent slash": "![a](/api/notes%2Ffiles%2F{n})",
    "percent in the path": "![a](/%61pi/notes/%66iles/{n})",
    "entity percent": "![a](/api/notes/files/{s}&#37;2Epng)",
    "dot segment": "![a](/api/notes/files/./{n})",
    "dots up": "![a](/api/notes/x/%2e%2e/files/{n})",
    "relative": "![a](api/notes/files/{n})",
    "capitals": "![a](/API/Notes/Files/{s}.PNG)",
    "reference": "![a][r]\n\n[r]: /api/notes/files/{s}\\.png",
    "html": '<img src="/api/notes/files/{s}&#46;png">',
    "html backslashes": '<img src="\\api\\notes\\files\\{n}">',
    "html line break": '<img src="/api/notes/fi\nles/{n}">',
    "address": "<http://127.0.0.1:8000/api/notes/files/{s}%2Epng>",
}


def written(how: str, name: str) -> str:
    return SPELLINGS[how].format(n=name, s=name.removesuffix(".png"))


@pytest.mark.parametrize("how", SPELLINGS)
def test_every_spelling_is_recognised(how: str) -> None:
    text = written(how, NAME)
    assert NOTE in pictures_in(text)
    assert NAME in names_in(text)


def test_the_usual_spelling_names_one_folder() -> None:
    assert pictures_in(f"![a](/api/notes/files/{NAME})") == {NOTE}
    assert pictures_in(f"![a](/api/boards/files/{NAME})") == {BOARD}
    assert pictures_in(f"![a](/api/notes/files/{SHA}\\.png)") == {NOTE}
    assert pictures_in(f"attachments/{NAME}, and {NAME} in words") == set()


def locked_away(c: Container, data: bytes, name: str) -> None:
    c.locks.lock()
    with pytest.raises(LockedError):
        c.notes.attachment(name)
    c.locks.unlock(PW)
    assert c.notes.attachment(name)[0] == data


@pytest.mark.parametrize("how", SPELLINGS)
def test_locking_encrypts_it_however_it_is_written(container: Container, how: str) -> None:
    container.locks.setup(PW)
    data = png(how)
    name = container.notes.save_attachment(data)
    note = container.notes.create(title="N", body=written(how, name))
    container.notes.lock(note.id)
    assert container.pictures.still_open(note_id=note.id) == 0
    locked_away(container, data, name)


@pytest.mark.parametrize("how", SPELLINGS)
def test_what_an_open_note_shows_in_any_spelling_stays_open(container: Container, how: str) -> None:
    container.locks.setup(PW)
    data = png(how)
    name = container.notes.save_attachment(data)
    container.notes.create(title="open", body=written(how, name))
    note = container.notes.create(title="N", body=f"![a](/api/notes/files/{name})")
    container.notes.lock(note.id)
    assert container.pictures.still_open(note_id=note.id) == 1
    container.locks.lock()
    assert container.notes.attachment(name)[0] == data


def test_old_versions_and_the_trash_count(container: Container) -> None:
    container.locks.setup(PW)
    data = png("old")
    name = container.notes.save_attachment(data)
    note = container.notes.create(title="N", body=written("percent dot", name))
    container.notes.update(note.id, {"body": "gone"}, force_snapshot=True)
    container.notes.lock(note.id)
    container.notes.delete(note.id)
    locked_away(container, data, name)


def test_a_picture_left_open_by_an_earlier_version_of_the_app_is_encrypted_at_the_next_unlock(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    container.locks.setup(PW)
    with container.uow() as uow:  # the first run of an earlier version was long ago
        uow.audit.record("lock", "lock", "encrypt_pictures", details={"count": 0})
        uow.commit()
    data = png("before")
    name = container.notes.save_attachment(data)
    note = container.notes.create(title="N", body=written("escaped dot", name))
    with monkeypatch.context() as old:  # as an earlier version locked it
        old.setattr(writing, "pictures_in", lambda text: set())
        old.setattr(moving, "pictures_in", lambda text: set())
        container.notes.lock(note.id)
    container.locks.lock()
    assert container.notes.attachment(name)[0] == data
    made: list[int] = []
    container.pictures.backup = lambda: made.append(1)
    container.locks.unlock(PW)
    for _ in range(100):
        if not container.pictures.running:
            break
        time.sleep(0.05)
    container.pictures.everything()
    assert made == [1]  # a backup first, once, as for the first run
    locked_away(container, data, name)


def test_long_texts_are_read_in_linear_time() -> None:
    for unit in (
        "\\",
        "%",
        "&",
        "[",
        "&amp",
        "%2",
        "/api/notes/files/",
        "/" + SHA,
        "<\n\\a%41&#46;",
    ):
        text = "files api " + unit * (400_000 // len(unit))
        began = time.perf_counter()
        pictures_in(text)
        names_in(text)
        assert time.perf_counter() - began < 2.0, unit


def test_an_export_takes_the_file_along_however_its_address_is_written(
    container: Container,
) -> None:
    data = png("export")
    name = container.notes.save_attachment(data)
    far = f"![far](https://example.invalid/api/notes/files/{name})"
    body = written("percent dot", name) + "\n\n" + far
    container.notes.create(title="Out", body=body)
    with zipfile.ZipFile(io.BytesIO(container.vault.export_zip())) as z:
        kept = [n for n in z.namelist() if n.endswith(f"attachments/{name}")]
        text = next(z.read(n).decode() for n in z.namelist() if n.endswith("Out.md"))
    assert kept
    assert f"attachments/{name})" in text and "%2E" not in text
    assert far in text


def test_a_marked_up_original_is_not_removed_while_another_note_shows_it_otherwise(
    container: Container,
) -> None:
    original, marked = png("original"), png("marked")
    name = container.notes.save_attachment(original)
    note = container.notes.create(title="N", body=f"![a](/api/notes/files/{name})")
    container.notes.update(
        note.id,
        {"body": f"![a](/api/notes/files/{container.notes.save_attachment(marked)})"},
        force_snapshot=True,
    )
    container.notes.create(title="Other", body=written("percent letter", name))
    used = container.pictures.remove(Picture("note-files", name), note.id)
    assert "the note “Other”" in used
    assert container.notes.attachment(name)[0] == original
