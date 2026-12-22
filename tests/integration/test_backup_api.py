"""Back up from Settings: same archives as the CLI, listed, downloadable, daily automatic."""

import os
import threading
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from ppos.infrastructure.backup import (
    AutoBackup,
    auto_backup_if_due,
    create_backup,
    list_backups,
    read_manifest,
    set_auto_settings,
)
from ppos.infrastructure.config import REPO_ROOT, Settings, is_inside


def test_back_up_now_list_download_and_encrypt(client: TestClient, settings: Settings) -> None:
    client.put("/api/backup/auto", json={"enabled": False, "keep": 7})  # on by default
    client.post("/api/notes", json={"title": "Keep me", "body": "important", "kind": "general"})
    st = client.get("/api/backup").json()
    assert st["last"] is None and st["count"] == 0 and "restore" in st["restore_command"]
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
    assert auto_backup_if_due(settings) is None  # the look above made today's
    out = client.put("/api/backup/auto", json={"enabled": True, "keep": 2}).json()
    assert out["auto"] == {"enabled": True, "keep": 2} and out["count"] == 1  # first one at once
    assert auto_backup_if_due(settings) is None  # not again within a day
    manual = client.post("/api/backup", json={}).json()["created"]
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


def test_keep_field_never_prunes_without_confirmation(
    client: TestClient, settings: Settings
) -> None:
    import os

    client.put("/api/backup/auto", json={"enabled": False, "keep": 7})  # on by default
    client.get("/api/backup")
    for i in range(5):  # five older automatic backups
        name = f"ppos-2026010{i + 1}T090000000000Z-auto.tar.gz"
        (settings.backups_dir / name).write_bytes(b"x")
        t = (datetime.now(timezone.utc) - timedelta(days=10 - i)).timestamp()
        os.utime(settings.backups_dir / name, (t, t))
    r = client.put("/api/backup/auto", json={"enabled": True, "keep": 1})
    assert r.status_code == 409 and "delete 4 older automatic backups" in r.json()["detail"]
    assert client.get("/api/backup").json()["auto_count"] == 5  # nothing was deleted
    assert client.put("/api/backup/auto", json={"enabled": True, "keep": 0}).status_code == 422
    assert client.put("/api/backup/auto", json={"enabled": True, "keep": 366}).status_code == 422
    ok = client.put("/api/backup/auto", json={"enabled": True, "keep": 10}).json()  # 10 > 5: fine
    assert ok["auto"]["keep"] == 10 and ok["auto_count"] >= 5
    done = client.put("/api/backup/auto", json={"enabled": True, "keep": 2, "confirm_prune": True})
    assert done.json()["auto_count"] == 2
    assert client.put("/api/backup/auto", json={"enabled": True, "keep": 365}).status_code == 200


def test_restore_command_names_the_data_folder(client: TestClient, settings: Settings) -> None:
    cmd = client.get("/api/backup").json()["restore_command"]
    assert f'--data-dir "{settings.local_data_dir}"' in cmd and "--force" in cmd


def test_in_app_restore_replaces_data_after_a_safety_backup(
    client: TestClient, settings: Settings
) -> None:
    keep = client.post("/api/tasks", json={"title": "from the backup"}).json()["id"]
    made = client.post("/api/backup", json={}).json()["created"]
    later = client.post("/api/tasks", json={"title": "made after the backup"}).json()["id"]
    assert (
        client.post("/api/backup/restore", json={"name": made}).status_code == 422
    )  # not confirmed
    r = client.post("/api/backup/restore", json={"name": made, "confirm": True})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["safety_backup"].endswith("-before-restore.tar.gz")
    assert client.get(f"/api/tasks/{keep}").status_code == 200
    assert client.get(f"/api/tasks/{later}").status_code == 404
    # the safety backup holds what was replaced, and still restores it
    again = client.post(
        "/api/backup/restore", json={"name": body["safety_backup"], "confirm": True}
    )
    assert again.status_code == 200 and client.get(f"/api/tasks/{later}").status_code == 200


def test_in_app_restore_from_upload_and_encrypted(client: TestClient, settings: Settings) -> None:
    t = client.post("/api/tasks", json={"title": "keep me"}).json()["id"]
    enc = client.post("/api/backup", json={"passphrase": "a long enough passphrase"}).json()[
        "created"
    ]
    data = (settings.backups_dir / enc).read_bytes()
    client.delete(f"/api/tasks/{t}")
    h = {"X-Confirm-Restore": "yes"}
    bad = client.post(
        "/api/backup/restore-upload",
        content=data,
        headers=h | {"X-Backup-Passphrase": "wrong passphrase!"},
    )
    assert bad.status_code == 400
    junk = client.post("/api/backup/restore-upload", content=b"not a backup", headers=h)
    assert junk.status_code == 400
    assert client.post("/api/backup/restore-upload", content=data).status_code == 422
    ok = client.post(
        "/api/backup/restore-upload",
        content=data,
        headers=h | {"X-Backup-Passphrase": "a long enough passphrase"},
    )
    assert ok.status_code == 200, ok.text
    assert client.get(f"/api/tasks/{t}").status_code == 200


def test_automatic_backups_are_on_by_default(client: TestClient) -> None:
    st = client.get("/api/backup").json()
    assert st["auto"]["enabled"] is True and st["auto"]["keep"] == 7


def test_requests_at_the_same_moment_make_one_automatic_backup(
    settings: Settings, client: TestClient
) -> None:
    """Each extra one would push out an older, healthy backup."""
    client.put("/api/backup/auto", json={"enabled": False, "keep": 3})
    old = []
    for day in range(3):
        info = create_backup(settings, label="auto")
        t = (datetime.now(timezone.utc) - timedelta(days=2 + day)).timestamp()
        os.utime(info.path, (t, t))
        old.append(info.path)
    set_auto_settings(settings, True, 3)
    auto = AutoBackup(settings)
    start = threading.Barrier(6)

    def look() -> None:
        start.wait()
        auto.run_if_due()

    threads = [threading.Thread(target=look) for _ in range(6)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    assert auto.problem is None
    assert [p.exists() for p in old] == [True, True, False]  # only the oldest made room
