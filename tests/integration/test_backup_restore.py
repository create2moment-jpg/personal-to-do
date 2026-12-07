import json
import tarfile
from pathlib import Path

import pytest

from ppos.bootstrap import Container
from ppos.infrastructure.backup import BackupError, create_backup, export_json, restore_backup
from ppos.infrastructure.config import Settings
from tests.conftest import latest_schema_version


def test_backup_restore_roundtrip(container: Container, settings: Settings, tmp_path: Path) -> None:
    task = container.tasks.create("keep me")
    (settings.local_data_dir / "documents" / "doc.txt").write_text("original")
    info = create_backup(settings)
    assert info.schema_version == latest_schema_version()

    container.tasks.delete(task.id)
    aside = restore_backup(settings, info.path, force=True)
    assert aside is not None and (aside / "db" / "ppos.sqlite3").exists()  # never deleted
    assert container.tasks.get(task.id).title == "keep me"
    assert (settings.local_data_dir / "documents" / "doc.txt").read_text(
        encoding="utf-8"
    ) == "original"
    assert info.path.exists()  # historical backups kept with live data


def test_restore_refuses_to_overwrite_without_force(
    container: Container, settings: Settings
) -> None:
    info = create_backup(settings)
    with pytest.raises(BackupError):
        restore_backup(settings, info.path)


def test_restore_into_empty_dir(container: Container, settings: Settings, tmp_path: Path) -> None:
    container.tasks.create("portable")
    info = create_backup(settings, dest_dir=tmp_path / "out")
    other = Settings(local_data_dir=tmp_path / "fresh")
    assert restore_backup(other, info.path) is None
    from ppos.bootstrap import build_container

    restored = build_container(other)
    assert [
        t.title
        for t in restored.tasks.find(
            __import__("ppos.application.ports", fromlist=["TaskQuery"]).TaskQuery()
        )
    ] == ["portable"]


def test_corrupt_backup_is_rejected(
    container: Container, settings: Settings, tmp_path: Path
) -> None:
    info = create_backup(settings)
    bad = tmp_path / "bad.tar.gz"
    with tarfile.open(info.path) as src, tarfile.open(bad, "w:gz") as dst:
        for m in src.getmembers():
            data = src.extractfile(m)
            if m.name == "manifest.json" and data:
                manifest = json.loads(data.read())
                manifest["files"]["db/ppos.sqlite3"] = "0" * 64
                raw = json.dumps(manifest).encode()
                m.size = len(raw)
                import io

                dst.addfile(m, io.BytesIO(raw))
            else:
                dst.addfile(m, data)
    with pytest.raises(BackupError, match="checksum"):
        restore_backup(Settings(local_data_dir=tmp_path / "x"), bad)


def test_path_traversal_member_rejected(settings: Settings, tmp_path: Path) -> None:
    evil = tmp_path / "evil.tar.gz"
    payload = tmp_path / "p.txt"
    payload.write_text("x")
    with tarfile.open(evil, "w:gz") as tar:
        tar.add(payload, arcname="../escape.txt")
    with pytest.raises(BackupError, match="unsafe"):
        restore_backup(settings, evil)


def test_export_contains_tables(container: Container, settings: Settings) -> None:
    container.tasks.create("exported")
    data = json.loads(export_json(settings).read_text(encoding="utf-8"))
    assert data["tables"]["tasks"][0]["title"] == "exported"


def test_export_includes_every_feature(container: Container, settings: Settings) -> None:
    from ppos.demo import seed_demo

    seed_demo(container)
    data = json.loads(export_json(settings).read_text(encoding="utf-8"))
    assert data["format"] == 2 and data["schema_version"] >= 12
    tables = data["tables"]
    for name in ("goals", "skills", "skill_ratings", "reviews", "meetings", "meeting_series",
                 "career_expectations", "evidence_links", "facts", "documents", "book_nodes",
                 "sprints", "weekly_plans", "people", "topics"):  # fmt: skip
        assert name in tables, name
    assert tables["goals"] and tables["skills"] and tables["facts"]
    assert "embeddings" not in tables and not any(t.startswith("search_index") for t in tables)
    assert "embeddings" in data["excluded"]


def test_backups_carry_no_credentials_and_a_restore_keeps_the_live_ones(
    container: Container, settings: Settings
) -> None:
    """m3: a restore must not bring revoked browsers back, and no backup holds the API token."""
    from ppos.infrastructure.pairing import Devices

    cfg = settings.local_data_dir / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "api_token").write_text("OLD-TOKEN", encoding="utf-8")
    devices = Devices(settings)
    old_key, old_bind = devices.register_bound(label="Firefox on Linux")
    (cfg / "other.json").write_text("{}", encoding="utf-8")  # other private settings still go along
    info = create_backup(settings)
    with tarfile.open(info.path) as tar:
        names = tar.getnames()
    assert "config/other.json" in names
    assert not [n for n in names if n in ("config/api_token", "config/devices.json")]
    with tarfile.open(info.path) as tar:  # bind secrets live in devices.json: nowhere in a backup
        assert not any(
            old_bind.encode() in (tar.extractfile(m).read() if m.isfile() else b"")  # type: ignore[union-attr]
            for m in tar.getmembers()
        )

    # the browser is revoked and the token changed after the backup; restoring must keep both so
    for row in devices.entries():
        devices.revoke(row["id"])
    (cfg / "api_token").write_text("NEW-TOKEN", encoding="utf-8")
    restore_backup(settings, info.path, force=True)
    assert (cfg / "api_token").read_text(encoding="utf-8") == "NEW-TOKEN"
    assert not Devices(settings).check(old_key)


def test_restoring_an_older_backup_that_carries_credentials_drops_them(
    container: Container, settings: Settings, tmp_path: Path
) -> None:
    """Backups made by earlier versions held the token and the device list."""
    import hashlib
    import io

    cfg = settings.local_data_dir / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    info = create_backup(settings)
    old = tmp_path / "old.tar.gz"
    with tarfile.open(info.path) as src, tarfile.open(old, "w:gz") as dst:
        manifest = json.loads(src.extractfile("manifest.json").read())  # type: ignore[union-attr]
        extra = {"config/api_token": b"LEAKED-TOKEN", "config/devices.json": b'[{"hash": "x"}]'}
        manifest["files"].update({k: hashlib.sha256(v).hexdigest() for k, v in extra.items()})
        data = json.dumps(manifest).encode()
        ti = tarfile.TarInfo("manifest.json")
        ti.size = len(data)
        dst.addfile(ti, io.BytesIO(data))
        for m in src.getmembers():
            if m.name != "manifest.json" and m.isfile():
                dst.addfile(m, src.extractfile(m))
        for name, blob in extra.items():
            ti = tarfile.TarInfo(name)
            ti.size = len(blob)
            dst.addfile(ti, io.BytesIO(blob))
    restore_backup(settings, old, force=True)
    assert not (cfg / "devices.json").exists() or "x" not in (cfg / "devices.json").read_text()
    assert not (cfg / "api_token").exists() or (cfg / "api_token").read_text() != "LEAKED-TOKEN"
