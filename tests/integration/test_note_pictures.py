"""Pictures in notes (B-151): a locked note's picture is never written in the open."""

from __future__ import annotations

import base64
import io
import zipfile
from typing import Any

from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.domain.notes import preview
from ppos.infrastructure.config import Settings

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGMwSJgARAwQCgAeDgSBHTXVHgAAAABJRU5ErkJggg=="
)


def test_a_width_is_not_among_the_words_of_a_preview() -> None:
    url = f"/api/notes/files/{'a' * 64}.png"
    assert preview(f"Look ![Plan|400]({url}) and ![|90]({url})") == "Look Plan and"
    assert preview(f"![a|b]({url})") == "a|b"


def test_a_picture_uploaded_for_a_locked_note_is_only_stored_encrypted(
    client: TestClient, settings: Settings
) -> None:
    client.post("/api/lock/setup", json={"password": "correct horse"})
    note = client.post("/api/notes", json={"title": "S", "body": "x", "locked": True}).json()

    def upload() -> Any:
        return client.post(f"/api/notes/attachments?note_id={note['id']}", content=PNG)

    url = upload().json()["url"]
    folder = settings.local_data_dir / "note-files"
    assert [p.suffix for p in folder.rglob("*") if p.is_file()] == [".enc"]
    assert client.get(url).content == PNG
    client.post("/api/lock/lock")
    assert client.get(url).status_code == 423
    assert upload().status_code == 423  # closed: nothing is written, the page keeps the picture
    assert [p.suffix for p in folder.rglob("*") if p.is_file()] == [".enc"]
    assert (
        client.post("/api/notes/attachments?note_id=nothing-here", content=PNG).status_code == 404
    )


def test_the_export_takes_a_picture_that_has_a_title(container: Container) -> None:
    name = container.notes.save_attachment(PNG)
    container.notes.create(title="Titled", body=f'![Plan|90](/api/notes/files/{name} "Plan")')
    data = container.vault.export_zip()
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        text = next(z.read(n).decode() for n in z.namelist() if n.endswith("Titled.md"))
        assert f'![Plan|90](attachments/{name} "Plan")' in text
        assert any(n.endswith(f"attachments/{name}") for n in z.namelist())
