"""Homes survive a Markdown vault round trip, into this workspace and into another one (B-073)."""

import io
import unicodedata
import zipfile
from pathlib import Path

import pytest

from ppos.application.ports import NoteQuery
from ppos.bootstrap import Container, build_container
from ppos.domain.note_homes import NoteHome, Placement
from ppos.infrastructure.config import Settings
from ppos.shared.clock import FixedClock


@pytest.fixture
def other(tmp_path: Path, clock: FixedClock) -> Container:
    """A second, empty workspace."""
    return build_container(Settings(local_data_dir=tmp_path / "other"), clock)


def _zip(files: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, text in files.items():
            z.writestr(name, text)
    return buf.getvalue()


def _names(data: bytes) -> set[str]:
    return {n for n in zipfile.ZipFile(io.BytesIO(data)).namelist() if n.endswith(".md")}


def _where(c: Container) -> dict[str, str]:
    notes = c.notes.find(NoteQuery(limit=1000))
    labels = c.note_homes.labels([n.id for n in notes])
    return {n.title: labels[n.id] for n in notes}


def _organised(c: Container) -> None:
    career = c.note_homes.add_area("Career, 2027: next")
    feedback = c.note_homes.add_area("Feedback", career.id)
    project = c.projects.create("Launch / Beta")
    gone = c.projects.create("Old one")
    c.notes.create(title="In", body="i")
    c.notes.create(title="Deep", body="d", home=NoteHome.AREA, area_id=feedback.id)
    c.notes.create(title="Plan", body="p", project_id=project.id)
    c.notes.create(title="Ref", body="r", home=NoteHome.LIBRARY)
    done = c.notes.create(title="Done", body="x", project_id=gone.id)
    c.note_homes.move([(done.id, Placement(NoteHome.ARCHIVE))])


def test_folders_are_the_homes(container: Container) -> None:
    _organised(container)
    container.note_homes.rename_home(NoteHome.LIBRARY, "Reading room")
    assert _names(container.vault.export_zip()) == {
        "Inbox/In.md",
        "Areas/Career, 2027 next/Feedback/Deep.md",
        "Projects/Launch Beta/Plan.md",
        "Reading room/Ref.md",
        "Archive/Done.md",
    }


def test_round_trip_into_another_workspace(container: Container, other: Container) -> None:
    _organised(container)
    container.note_homes.rename_home(NoteHome.AREA, "Topics")
    data = container.vault.export_zip()
    preview = other.vault.import_files("v.zip", data, dry_run=True)
    assert sorted(preview.places) == [
        "Folders › Career, 2027: next",
        "Folders › Career, 2027: next › Feedback",
        "Projects › Launch / Beta",
    ]
    assert _where(other) == {} and other.note_homes.overview().areas == []  # only a preview
    done = other.vault.import_files("v.zip", data)
    assert done.errors == [] and sorted(done.places) == sorted(preview.places)
    assert _where(other) == {
        "In": "Inbox",
        "Deep": "Folders › Career, 2027: next › Feedback",  # the exact names, not the folder's
        "Plan": "Projects › Launch / Beta",
        "Ref": "Library",
        "Done": "Archive",
    }
    again = other.vault.import_files("v.zip", data)  # nothing twice
    assert again.created == [] and again.places == []


def test_same_workspace_uses_the_same_places_even_if_renamed(container: Container) -> None:
    _organised(container)
    data = container.vault.export_zip()
    for n in container.notes.find(NoteQuery(limit=100)):
        container.notes.delete(n.id)
    area = next(a for a in container.note_homes.overview().areas if a.name == "Feedback")
    container.note_homes.update_area(area.id, {"name": "Praise"})
    r = container.vault.import_files("v.zip", data)
    assert r.places == [] and r.errors == []
    assert _where(container)["Deep"].endswith("› Praise")
    back = next(n for n in container.notes.find(NoteQuery(limit=100)) if n.title == "Done")
    assert back.home == NoteHome.ARCHIVE and back.project_id  # it still knows where it came from


def test_import_never_moves_a_note_that_is_here(container: Container) -> None:
    n = container.notes.create(title="Mine", body="one")
    data = container.vault.export_zip()
    text = zipfile.ZipFile(io.BytesIO(data)).read("Inbox/Mine.md").decode()
    container.note_homes.move([(n.id, Placement(NoteHome.LIBRARY))])
    newer = text.replace("one", "two").replace(
        f"updated: {n.updated_at.isoformat()}", "updated: 2999-01-01T00:00:00+00:00"
    )
    r = container.vault.import_files("v.zip", _zip({"Inbox/Mine.md": newer}))
    assert r.updated == ["Mine"]
    now = container.notes.get(n.id)
    assert "two" in now.body and now.home == NoteHome.LIBRARY


def test_a_file_put_into_another_folder_goes_there(container: Container, other: Container) -> None:
    _organised(container)
    z = zipfile.ZipFile(io.BytesIO(container.vault.export_zip()))
    moved = {
        "My vault/Areas/Health/Deep.md": z.read(
            "Areas/Career, 2027 next/Feedback/Deep.md"
        ).decode(),
        "My vault/Reference/Ref.md": z.read("Library/Ref.md").decode(),
        "My vault/Archive/Done.md": z.read("Archive/Done.md").decode(),
    }
    other.vault.import_files("v.zip", _zip(moved))
    assert _where(other) == {"Deep": "Folders › Health", "Ref": "Inbox", "Done": "Archive"}


def test_a_vault_made_elsewhere(container: Container) -> None:
    files = {
        "V/1 - Projects/Kitchen/Plan.md": "a",
        "V/1 - Projects/Loose.md": "b",
        "V/2_Areas/Health/Sleep/Log.md": "c",
        "V/Areas/A/B/C/D/E/Deep.md": "d",
        "V/Resources/Papers/Paper.md": "e",
        "V/Archives/2019/Old.md": "f",
        "V/Cooking/Soup.md": "g",
        "V/Top.md": "h",
    }
    r = container.vault.import_files("v.zip", _zip(files))
    assert r.errors == []
    assert _where(container) == {
        "Plan": "Projects › Kitchen",
        "Loose": "Inbox",
        "Log": "Folders › Health › Sleep",
        "Deep": "Folders › A › B › C › D",  # four levels are the limit
        "Paper": "Library",
        "Old": "Archive",
        "Soup": "Inbox",
        "Top": "Inbox",
    }


def test_accents_written_in_two_parts_find_the_same_folder(container: Container) -> None:
    area = container.note_homes.add_area("Santé")
    project = container.projects.create("Café")
    two = {p: unicodedata.normalize("NFD", p) for p in ("Areas/Santé/a.md", "Projects/Café/b.md")}
    result = container.vault.import_files("v.zip", _zip({p: "x" for p in two.values()}))
    assert result.places == []
    homes = {n.title: (n.area_id, n.project_id) for n in container.notes.find(NoteQuery())}
    assert homes == {"a": (area.id, None), "b": (None, project.id)}


def test_places_with_the_same_file_name_do_not_share_a_folder(
    container: Container, other: Container
) -> None:
    for name in ("Q1/Q2", "Q1:Q2"):
        p = container.projects.create(name)
        container.notes.create(title=f"Note {name[2]}", body=name, project_id=p.id)
    data = container.vault.export_zip()
    folders = {n.rsplit("/", 1)[0] for n in _names(data)}
    assert folders == {"Projects/Q1 Q2", "Projects/Q1 Q2 (2)"}
    other.vault.import_files("v.zip", data)
    assert sorted(_where(other).values()) == ["Projects › Q1/Q2", "Projects › Q1:Q2"]


def test_locked_notes_stay_out(container: Container) -> None:
    container.locks.setup("correct horse")
    n = container.notes.create(title="Secret", body="s", home=NoteHome.LIBRARY)
    container.notes.lock(n.id)
    data, skipped = container.vault.export_zip_counted()
    assert skipped == 1 and _names(data) == set()
