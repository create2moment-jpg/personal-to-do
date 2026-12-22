"""A damaged, missing or empty database: no backup made by itself says it is fine, none of the older
ones is deleted for it, and a restore still works. All data is made up."""

from __future__ import annotations

import os
import sqlite3
import tarfile
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ppos.infrastructure.backup import create_backup, list_backups, set_auto_settings
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import connect


def damage(db: Path, how: str) -> None:
    conn = connect(db)
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    size = conn.execute("PRAGMA page_size").fetchone()[0]
    page = conn.execute("SELECT rootpage FROM sqlite_master WHERE name = 'notes'").fetchone()[0]
    conn.close()
    if how == "pages":
        with db.open("r+b") as fh:
            fh.seek((page - 1) * size)
            fh.write(b"\xde" * size)
        return
    for name in ("-wal", "-shm"):
        db.with_name(db.name + name).unlink(missing_ok=True)
    if how == "missing":
        db.unlink()
    else:
        db.write_bytes({"header": b"\xde" * size * 4, "empty": b""}[how])


HOW = ("pages", "header", "missing", "empty")


@pytest.mark.parametrize("how", HOW)
def test_the_daily_backup_of_a_damaged_database_keeps_the_older_ones(
    client: TestClient, settings: Settings, how: str
) -> None:
    client.post("/api/notes", json={"title": "Giraffe"})
    set_auto_settings(settings, True, 2)
    for age in (3, 2):
        made = create_backup(settings, label="auto").path
        then = time.time() - age * 86400
        os.utime(made, (then, then))
    before = [b.name for b in list_backups(settings)]
    damage(settings.db_path, how)
    said = client.get("/api/backup").json()["auto_error"]["message"]
    assert "database on this computer is damaged" in said and "Older backups were kept" in said
    assert client.get("/api/health").json()["backup_problem"] == said  # at the top of every page
    assert [b.name for b in list_backups(settings)] == before
    assert not list(settings.backups_dir.glob("*.partial"))


@pytest.mark.parametrize("how", HOW)
def test_a_restore_works_when_the_database_is_damaged(
    client: TestClient, settings: Settings, how: str
) -> None:
    client.post("/api/notes", json={"title": "Giraffe"})
    good = client.post("/api/backup", json={}).json()["created"]
    damage(settings.db_path, how)
    broken = settings.db_path.read_bytes() if how != "missing" else None
    r = client.post("/api/backup/restore", json={"name": good, "confirm": True})
    assert r.status_code == 200, r.text
    assert [n["title"] for n in client.get("/api/notes").json()] == ["Giraffe"]
    conn = sqlite3.connect(settings.db_path)
    assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    conn.close()
    # the damaged file is still there, byte for byte, for whoever can repair it
    if how in ("pages", "header"):
        with tarfile.open(settings.backups_dir / r.json()["safety_backup"]) as tar:
            fh = tar.extractfile("db/ppos.sqlite3")
            assert fh is not None and broken is not None and fh.read()[4096:] == broken[4096:]
    if how == "header":
        kept = Path(r.json()["previous_data"])
        assert (kept / "db" / "ppos.sqlite3").read_bytes() == broken


def test_a_database_that_cannot_be_read_is_not_put_back(
    client: TestClient, settings: Settings
) -> None:
    client.post("/api/notes", json={"title": "Giraffe"})
    good = client.post("/api/backup", json={}).json()["created"]
    damage(settings.db_path, "header")
    r = client.post("/api/backup/restore", json={"name": good, "confirm": True}).json()
    previous = Path(r["previous_data"])
    url = f"/api/backup/previous/{previous.name}/put-back"
    r = client.post(url, json={"confirm": True})
    assert r.status_code == 400 and "cannot be put back" in r.json()["detail"]
    assert [n["title"] for n in client.get("/api/notes").json()] == ["Giraffe"]
    assert (previous / "db" / "ppos.sqlite3").is_file()
