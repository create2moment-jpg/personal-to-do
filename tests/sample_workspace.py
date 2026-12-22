"""One made-up workspace with every kind of content a restore has to bring back.

``fill`` writes it, ``check`` proves it is all there (by title, so it also works on the stored
fixture ``tests/fixtures/old-scrypt-backup.enc``, which was made by the code before B-079).
"""

from __future__ import annotations

import base64

from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container
from tests.pdfgen import make_pdf

LOCK_PASSWORD = "synthetic lock words"
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)
PDF = make_pdf([["Sample document about tulips"]], title="Tulips")
SNIPPET = "ssh demo@host.example  # sample\n\tindented é ✓\n"


def fill(c: Container) -> str:
    """Returns the recovery key of the lock."""
    c.settings_service.update({"timezone": "Europe/Vienna", "default_task_minutes": 45})
    c.tasks.create("Water the sample plants")
    picture = c.notes.save_attachment(PNG)
    c.notes.create(
        title="Open sample note", body=f"Plain text\n\n![pic](/api/notes/files/{picture})"
    )
    hidden = c.notes.create(title="Locked sample note", body="first hidden words")
    c.notes.update(hidden.id, {"body": "second hidden words"}, force_snapshot=True)
    recovery = c.locks.setup(LOCK_PASSWORD)
    c.notes.lock(hidden.id)
    board = c.boards.create("Locked sample board")
    image = c.boards.save_image(board.id, PNG)
    c.boards.apply_changes(
        board.id,
        [
            {"id": "s1", "kind": "sticky", "text": "hidden sticky", "x": 0, "y": 0},
            {"id": "i1", "kind": "image", "text": image, "w": 10, "h": 10},
        ],
        [],
    )
    c.boards.lock(board.id)
    c.scratch.create(title="Sample pad", body=SNIPPET)
    c.documents.ingest("tulips.pdf", PDF)
    c.locks.lock()
    return recovery


def check_locked(c: Container) -> None:
    """The content behind the lock (which must be open)."""
    hidden = next(n for n in c.notes.find(NoteQuery()) if n.title == "Locked sample note")
    assert c.notes.get(hidden.id).body == "second hidden words"
    assert "first hidden words" in [v.body for v in c.notes.versions(hidden.id)]
    board = next(b for b, _ in c.boards.all() if b.title == "Locked sample board")
    items = {i.id: i for i in c.boards.get(board.id).items}
    assert items["s1"].text == "hidden sticky"
    assert c.boards.image(items["i1"].text)[0] == PNG


def check(c: Container) -> None:
    ws = c.settings_service.get()
    assert (ws.timezone, ws.default_task_minutes) == ("Europe/Vienna", 45)
    assert c.search("Water the sample plants")
    note = next(n for n in c.notes.find(NoteQuery()) if n.title == "Open sample note")
    name = c.notes.get(note.id).body.split("/files/")[1].rstrip(")")
    assert c.notes.attachment(name)[0] == PNG
    pad = next(p for p in c.scratch.open_pads() if p.title == "Sample pad")
    assert c.scratch.get(pad.id).body == SNIPPET
    (doc,) = c.documents.find()
    assert c.documents.original(doc.id)[1] == PDF
    hidden = next(n for n in c.notes.find(NoteQuery()) if n.title == "Locked sample note")
    assert c.notes.get(hidden.id).sealed and not c.search("hidden words")
    c.locks.unlock(LOCK_PASSWORD)
    check_locked(c)
