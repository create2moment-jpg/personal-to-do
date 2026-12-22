"""Cycle 8, work and AI: backups and restores with foreign entries, unreadable folders, the app's own
``restore-epoch``, calendar attendees with full names, and writing-help false alarms."""

# ruff: noqa: E501

import hashlib
import io
import json
import os
import tarfile
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from ppos.application.assistant import rewrite_changes
from ppos.bootstrap import Container
from ppos.infrastructure import backup as backup_mod
from ppos.infrastructure.backup import (
    BackupError,
    create_backup,
    foreign_entries,
    restore_into_running_app,
)
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import close_connections


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(local_data_dir=tmp_path / "data", web_dist_dir=tmp_path / "no-web")


def _seed(settings: Settings) -> None:
    from ppos_api.main import create_app

    create_app(settings)  # creates the folders and the database
    (settings.local_data_dir / "notes").mkdir(exist_ok=True)
    (settings.local_data_dir / "notes" / "a.md").write_text("alpha", encoding="utf-8")


def test_restore_epoch_is_part_of_personal_os(settings: Settings) -> None:
    _seed(settings)
    (settings.local_data_dir / "restore-epoch").write_text("3", encoding="utf-8")
    (settings.local_data_dir / ".Trash-0").mkdir()
    assert foreign_entries(settings.local_data_dir) == [".Trash-0"]
    names = create_backup(settings, label="t").path
    with tarfile.open(names) as tar:
        assert not [n for n in tar.getnames() if n.startswith((".Trash", "restore-epoch"))]
    close_connections(settings.db_path)


def test_an_unreadable_subfolder_stops_the_backup_with_its_name(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed(settings)
    deep = settings.local_data_dir / "documents" / "rootdir"
    deep.mkdir(parents=True)
    (deep / "doc.bin").write_bytes(b"x")
    real_walk = os.walk

    def walk(
        top: Any, *a: Any, **kw: Any
    ) -> Any:  # a folder this user may not open (we run as root here)
        onerror = kw.get("onerror")
        for dirpath, dirs, files in real_walk(top, *a, **kw):
            if dirpath == str(settings.local_data_dir / "documents") and onerror:
                onerror(PermissionError(13, "Permission denied", str(deep)))
            yield dirpath, dirs, files

    monkeypatch.setattr(backup_mod.os, "walk", walk)
    with pytest.raises(BackupError, match=r"folder .documents/rootdir.*Permission denied"):
        create_backup(settings, label="t")
    close_connections(settings.db_path)


def _with_foreign(archive: Path, out: Path) -> Path:
    """An archive as an earlier version wrote it on a volume root: with trash and lost+found inside."""
    with tarfile.open(archive) as src:
        members = {m.name: (m, src.extractfile(m).read() if m.isfile() else b"") for m in src}
    manifest = json.loads(members["manifest.json"][1])
    extra = {".Trash-0/info.trashinfo": b"t", "lost+found/x": b"y", "restore-epoch": b"99"}
    for name, data in extra.items():
        manifest["files"][name] = hashlib.sha256(data).hexdigest()
    members["manifest.json"] = (members["manifest.json"][0], json.dumps(manifest).encode())
    with tarfile.open(out, "w:gz") as dst:
        for name, (m, data) in members.items():
            if name == "manifest.json":
                m.size = len(data)
            dst.addfile(m, io.BytesIO(data) if m.isfile() else None)
        for name, data in extra.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            dst.addfile(info, io.BytesIO(data))
    return out


def test_restoring_an_older_backup_skips_foreign_entries_and_says_so(
    settings: Settings, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        backup_mod, "swaps_contents", lambda _s: True
    )  # a volume root: contents swap
    _seed(settings)
    base = create_backup(settings, label="old").path
    old = _with_foreign(base, tmp_path / "old-with-foreign.tar.gz")
    root = settings.local_data_dir
    (root / ".Trash-1000").mkdir()
    (root / "restore-epoch").write_text("2", encoding="utf-8")
    result = restore_into_running_app(settings, old)
    assert not (root / ".Trash-0").exists() and not (root / "lost+found").exists()
    assert (root / ".Trash-1000").is_dir()  # the live foreign entry was not touched
    assert (root / "restore-epoch").read_text(
        encoding="utf-8"
    ) == "3"  # counted up from this install's number (2), not the backup's
    assert (root / "notes" / "a.md").read_text(encoding="utf-8") == "alpha"
    assert set(result["skipped"]) == {".Trash-0", "lost+found"}
    assert "left out" in result["note"]
    close_connections(settings.db_path)


def _event(uid: str, day: str, lines: str) -> str:
    return (
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\nBEGIN:VEVENT\n"
        f"UID:{uid}@t\nSUMMARY:{uid}\nDTSTART:{day}T100000Z\nDTEND:{day}T110000Z\n{lines}"
        "END:VEVENT\nEND:VCALENDAR\n"
    )


def _linked(c: Container, title: str) -> list[str]:
    ms, _ = c.meetings.between(date(2026, 11, 24), date(2026, 12, 31))
    m = next(m for m in ms if m.title == title)
    names = {p.id: p.name for p in c.meetings.people()}
    return sorted(names[i] for i in m.people_ids)


def test_a_full_name_attendee_links_to_the_only_person_with_that_first_name(
    container: Container,
) -> None:
    c = container
    c.people.add("Priya")
    c.people.add("Jonas")
    c.meetings.import_ics(
        "a.ics",
        _event(
            "full",
            "20261203",
            "ATTENDEE;CN=Priya Sharma:mailto:x@corp.example\n"
            "ATTENDEE:mailto:jonas.berg@corp.example\n"
            "ATTENDEE;CN=Priyanka Rao:mailto:pr@corp.example\n",
        ),
    )
    assert _linked(c, "full") == ["Jonas", "Priya"]
    assert {p.name for p in c.meetings.people()} == {"Priya", "Jonas"}  # nobody created


def test_a_shared_first_name_never_links(container: Container) -> None:
    c = container
    c.people.add("Priya")
    c.people.add("Priya Nair")
    c.meetings.import_ics(
        "b.ics", _event("amb", "20261203", "ATTENDEE;CN=Priya Sharma:mailto:x@corp.example\n")
    )
    assert _linked(c, "amb") == []


def test_writing_help_does_not_mistake_ordinary_words_for_weekdays() -> None:
    notes = rewrite_changes(
        "I sat with Marcus on Friday.", "I met with Marcus on Friday.", "clearer"
    )
    assert not [n for n in notes if "weekday" in n]
    notes = rewrite_changes("We meet Tue.", "We meet Wed.", "clearer")
    assert any("weekday" in n for n in notes)
    notes = rewrite_changes("It took about an hour.", "It took roughly an hour.", "clearer")
    assert not [n for n in notes if "how sure" in n]


def test_command_line_restore_raises_the_restore_epoch_too(settings: Settings) -> None:
    """Open browsers compare the epoch to tell "the server went back" from "deleted for good"."""
    from ppos.cli import main

    _seed(settings)
    root = settings.local_data_dir
    archive = create_backup(settings, label="before").path
    (root / "restore-epoch").write_text("4", encoding="utf-8")
    close_connections(settings.db_path)
    code = main(["--data-dir", str(root), "restore", str(archive), "--force"])
    assert code == 0
    assert int((root / "restore-epoch").read_text(encoding="utf-8")) == 5
    close_connections(settings.db_path)


def test_a_running_app_sees_an_epoch_raised_by_the_command_line(settings: Settings) -> None:
    from ppos_api.maintenance import Maintenance

    _seed(settings)
    m = Maintenance(settings.local_data_dir)
    before = m.epoch
    (settings.local_data_dir / "restore-epoch").write_text(str(before + 7), encoding="utf-8")
    assert m.epoch == before + 7
