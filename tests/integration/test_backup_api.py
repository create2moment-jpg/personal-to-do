"""Back up from Settings: same archives as the CLI, listed, downloadable, daily automatic."""

from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from ppos.infrastructure.backup import (
    auto_backup_if_due,
    list_backups,
    read_manifest,
    set_auto_settings,
)
from ppos.infrastructure.config import REPO_ROOT, Settings, is_inside


def test_back_up_now_list_download_and_encrypt(client: TestClient, settings: Settings) -> None:
    client.post("/api/notes", json={"title": "Keep me", "body": "important", "kind": "general"})
    st = client.get("/api/backup").json()
    assert st["last"] is None and st["count"] == 0 and "ppos restore" in st["restore_command"]
    made = client.post("/api/backup", json={}).json()
    assert made["count"] == 1 and made["last"]["encrypted"] is False
    assert made["created"].endswith("-app.tar.gz")
    assert not is_inside(settings.backups_dir, REPO_ROOT)  # never inside the repository
    data = client.get(f"/api/backup/download/{made['created']}")
    assert data.status_code == 200 and data.content[:2] == b"\x1f\x8b"
    assert read_manifest(settings.backups_dir / made["created"])["format"] == 1

    assert client.post("/api/backup", json={"passphrase": "short"}).status_code == 400
    enc = client.post("/api/backup", json={"passphrase": "a long enough passphrase"}).json()
    assert enc["last"]["encrypted"] is True and enc["created"].endswith(".enc")
    assert next(b.name for b in list_backups(settings)) == enc["created"]


def test_download_refuses_anything_but_listed_backups(client: TestClient) -> None:
    for name in ("../../etc/passwd", "ppos.sqlite3", "ppos-x.tar.gz", "..%2Fx"):
        assert client.get(f"/api/backup/download/{name}").status_code in (404, 422)


def test_automatic_daily_backup_with_retention(settings: Settings, client: TestClient) -> None:
    client.get("/api/backup")  # creates the data dir
    now = datetime(2026, 12, 6, 9, tzinfo=timezone.utc)
    assert auto_backup_if_due(settings, now) is None  # off by default
    out = client.put("/api/backup/auto", json={"enabled": True, "keep": 2}).json()
    assert out["auto"] == {"enabled": True, "keep": 2} and out["count"] == 1  # first one at once
    assert auto_backup_if_due(settings) is None  # not again within a day
    manual = client.post("/api/backup", json={}).json()["created"]
    import os

    for i, b in enumerate(list_backups(settings)):  # age the automatic ones
        if b.automatic:
            t = (now - timedelta(days=3 + i)).timestamp()
            os.utime(settings.backups_dir / b.name, (t, t))
    set_auto_settings(settings, True, 2)
    for _ in range(3):
        info = auto_backup_if_due(settings, datetime.now(timezone.utc) + timedelta(days=2))
        assert info is not None
        t = (datetime.now(timezone.utc) - timedelta(days=5)).timestamp()
        os.utime(info.path, (t, t))
    names = [b for b in list_backups(settings)]
    assert sum(b.automatic for b in names) == 2 and manual in [b.name for b in names]
