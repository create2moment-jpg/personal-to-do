"""Words in pictures (B-129): only when asked for, found by search, gone with a lock."""

from __future__ import annotations

import pytest

from ppos.bootstrap import Container
from ppos.domain.pictures import Picture
from ppos.infrastructure.ocr import ocr_image
from ppos.shared.errors import ValidationError
from tests.integration.test_leftovers import left, readable, words

PNG = b"\x89PNG\r\n\x1a\n"


def reader(container: Container) -> None:
    """In place of Tesseract: a test picture's words are the bytes after its signature."""
    container.picture_text._read = lambda data: data[len(PNG) :].decode()
    container.picture_text.available = lambda: True


def note_with(c: Container, text: str) -> tuple[str, Picture]:
    name = c.notes.save_attachment(PNG + text.encode())
    note = c.notes.create(title="With a picture", body=f"![x](/api/notes/files/{name})")
    return note.id, Picture("note-files", name)


def test_nothing_is_read_until_asked_for_and_then_search_finds_it(container: Container) -> None:
    reader(container)
    note, _ = note_with(container, "Quarterly zebra forecast")
    assert not container.picture_text.step()
    assert container.picture_text.find("zebra") == []
    container.settings_service.update({"picture_text": True})
    assert container.picture_text.step()
    assert not container.picture_text.step()  # never twice
    [hit] = container.picture_text.find("zebr quarterly")
    assert (hit.entity_type, hit.entity_id) == ("note", note)
    assert "[zebr]a forecast" in hit.snippet
    assert container.picture_text.find("zebra -forecast") == []
    assert container.picture_text.find("zebra tag:x") == []
    assert not container.search("zebra")  # not in the index the assistant reads


def test_one_picture_by_hand_on_a_board_too(container: Container) -> None:
    reader(container)
    board = container.boards.create(title="B").id
    name = container.boards.save_image(board, PNG + b"walrus")
    with pytest.raises(ValidationError):  # on no board yet
        container.picture_text.read(Picture("boards", name))
    container.boards.apply_changes(
        board, [{"id": "i1", "kind": "image", "text": name, "x": 0, "y": 0, "w": 9, "h": 9}], []
    )
    assert container.picture_text.read(Picture("boards", name)) == 1
    assert [h.entity_id for h in container.picture_text.find("walrus")] == [board]


@pytest.mark.parametrize("what", ["note", "board"])
def test_locking_leaves_no_byte_of_the_words(container: Container, what: str) -> None:
    reader(container)
    secret = words("pictured", 40)
    said = " ".join(secret)
    if what == "note":
        owner, picture = note_with(container, said)
    else:
        owner = container.boards.create(title="B").id
        name = container.boards.save_image(owner, PNG + said.encode())
        item = {"id": "i1", "kind": "image", "text": name, "x": 0, "y": 0, "w": 9, "h": 9}
        container.boards.apply_changes(owner, [item], [])
        picture = Picture("boards", name)
    container.picture_text.read(picture)
    conn_holds = left(container.settings, secret)
    assert conn_holds and readable(container.settings, secret)
    container.locks.setup("correct horse")
    (container.notes if what == "note" else container.boards).lock(owner)
    assert left(container.settings, secret) == set()
    assert container.picture_text.find(secret[0]) == []
    with pytest.raises(ValidationError):
        container.picture_text.read(picture)


def test_words_go_when_the_note_goes_or_the_switch_is_off(container: Container) -> None:
    reader(container)
    note, picture = note_with(container, "otter")
    container.picture_text.read(picture)
    container.notes.delete(note)
    assert container.picture_text.find("otter") == []
    container.picture_text.step()
    assert container.picture_text.status()[2:] == (0, 0)
    _, picture = note_with(container, "badger")
    container.picture_text.read(picture)
    container.settings_service.update({"picture_text": False})  # any caller, not only the route
    assert container.picture_text.find("badger") == []


def test_without_tesseract_it_says_so(container: Container) -> None:
    container.picture_text.available = lambda: False
    _, picture = note_with(container, "x")
    container.settings_service.update({"picture_text": True})
    assert not container.picture_text.step()
    with pytest.raises(ValidationError, match="Tesseract"):
        container.picture_text.read(picture)
    with pytest.raises(ValidationError):
        ocr_image(b"x", "no such language")
