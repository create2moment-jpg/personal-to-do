"""B-139: a OneDrive folder as a place for copies, and a warning when the data lies in a synced
folder. No OneDrive was used: its folders, settings and file marks are imitated here."""

from __future__ import annotations

import errno
import json
import os
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace

import pytest

from ppos import cli
from ppos.bootstrap import Container
from ppos.infrastructure import backup_copy, synced_folders
from ppos.infrastructure.backup import create_backup, restore_backup
from ppos.infrastructure.backup_copy import BackupCopier
from ppos.infrastructure.config import Settings
from ppos.infrastructure.synced_folders import (
    find_onedrive,
    online_only,
    service_of,
    synced_backups,
    synced_data,
)
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ValidationError
from tests.integration.test_backup_copy import (
    WORDS,
    Now,
    _change,
    _client,
    _copies,
    _wait,
    copier,
    now,
    quick_hashing,
)

__all__ = ["copier", "now", "quick_hashing"]
RECALLED = 0x0040_0000


@pytest.fixture(autouse=True)
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """An empty home on a Linux computer without mounts."""
    folder = tmp_path / "home"
    folder.mkdir()
    monkeypatch.setattr(Path, "home", lambda: folder)
    monkeypatch.setenv("HOME", str(folder))
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setattr(synced_folders, "SYSTEM", "Linux")
    monkeypatch.setattr(synced_folders, "MOUNTS", tmp_path / "mounts")
    monkeypatch.setattr(synced_folders, "SYSTEM_CONFIG", tmp_path / "none")
    return folder


def _file(path: Path, text: str = "") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _mount(tmp_path: Path, source: str, name: str, kind: str = "fuse.rclone") -> Path:
    folder = tmp_path / name
    folder.mkdir()
    with (tmp_path / "mounts").open("a", encoding="utf-8") as fh:
        fh.write(f"{source} {str(folder).replace(' ', chr(92) + '040')} {kind} rw 0 0\n")
    return folder


# ------------------------------------------------------------------ finding OneDrive
def test_nothing_is_found_on_a_computer_without_onedrive() -> None:
    assert find_onedrive() == []


def test_the_folders_of_the_linux_client_are_found_whatever_they_are_called(home: Path) -> None:
    config = home / ".config"
    _file(config / "onedrive" / "refresh_token")  # no settings: its standard folder
    _file(
        config / "onedrive-work" / "config",
        '# sync_dir = "~/wrong"\nsync_dir = "~/Work files"\nskip_size = "50"\n'
        'download_only = "true"\n',
    )
    _file(config / "onedrive-work" / "sync_list", "Reports")
    _file(config / "onedrive-gone" / "config", 'sync_dir = "~/not there"')
    _file(config / "onedriver" / "config.yml")  # another program: nothing of this client in it
    for name in ("OneDrive", "Work files", "OneDrive - Example Ltd"):
        (home / name).mkdir()
    found = {f.path.name: f for f in find_onedrive()}
    assert list(found) == ["OneDrive", "Work files", "OneDrive - Example Ltd"]
    note = found["Work files"].note
    assert "download only" in note and "50 MB" in note and "sync_list" in note
    assert found["OneDrive"].note == ""
    assert found["OneDrive"].suggested == home / "OneDrive" / "Personal OS copies"
    assert service_of(home / "Work files" / "deep" / "er") == "OneDrive"
    assert service_of(home / "Work files 2") is None


def test_an_account_without_settings_uses_those_of_the_computer(
    home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    system = _file(tmp_path / "etc", 'sync_dir = "~/Shared place"\n')
    monkeypatch.setattr(synced_folders, "SYSTEM_CONFIG", system)
    (home / "Shared place").mkdir()
    assert find_onedrive() == []  # nobody signed in
    _file(home / ".config" / "onedrive" / "refresh_token")
    assert [f.path.name for f in find_onedrive()] == ["Shared place"]


def test_mounts_are_found_and_one_that_hangs_holds_nothing_up(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    good = _mount(tmp_path, "onedrive:", "my cloud")
    other = _mount(tmp_path, "box:", "box")
    hung = _mount(tmp_path, "onedrive2:", "hung")
    monkeypatch.setattr(synced_folders, "_ANSWER", 0.2)
    real = Path.is_dir
    import threading

    never = threading.Event()

    def is_dir(self: Path) -> bool:
        if self == hung:
            never.wait(20)
        return real(self)

    monkeypatch.setattr(Path, "is_dir", is_dir)
    found = {f.path: f for f in find_onedrive()}
    never.set()
    assert list(found) == [good, other]
    assert "Only if" in found[other].note and "Only if" not in found[good].note
    assert "--vfs-cache-mode writes" in found[good].note
    assert service_of(good / "x") == "OneDrive" and service_of(other / "x") == "rclone"


def test_windows_and_mac_folders(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    mac = home / "Library" / "CloudStorage" / "OneDrive-Example"
    mac.mkdir(parents=True)
    monkeypatch.setattr(synced_folders, "SYSTEM", "Darwin")
    assert [f.path for f in find_onedrive()] == [mac]
    assert service_of(mac / "a") == "OneDrive"
    monkeypatch.setattr(synced_folders, "SYSTEM", "Windows")
    for name in ("OneDrive", "OneDriveConsumer"):
        monkeypatch.setenv(name, str(home / "Cloud"))
    monkeypatch.delenv("OneDriveCommercial", raising=False)
    (home / "Cloud").mkdir()
    assert [f.path for f in find_onedrive()] == [home / "Cloud"]  # named twice, shown once
    assert service_of(home / "Cloud" / "a") == "OneDrive"


# ------------------------------------------------------------------ the data in a synced folder
@pytest.mark.parametrize(
    ("folder", "service"),
    [
        ("OneDrive - Example Ltd", "OneDrive"),
        ("Dropbox", "Dropbox"),
        ("Dropbox (Personal)", "Dropbox"),
        ("Google Drive", "Google Drive"),
        ("Library/Mobile Documents/com~apple~CloudDocs", "iCloud Drive"),
        ("Nextcloud", "Nextcloud"),
        ("Documents", None),
        ("Dropboxes", None),
        ("OneDriver notes", None),
    ],
)
def test_the_usual_names_are_known(home: Path, folder: str, service: str | None) -> None:
    assert service_of(home / folder / "Data") == service


def test_folders_with_other_names_are_known_from_the_programs_settings(home: Path) -> None:
    _file(home / ".dropbox" / "info.json", json.dumps({"personal": {"path": str(home / "db x")}}))
    _file(home / ".config/Nextcloud/nextcloud.cfg", f"0\\Folders\\1\\localPath={home}/cloud/\n")
    assert service_of(home / "db x" / "a") == "Dropbox"
    assert service_of(home / "cloud" / "a") == "Nextcloud"
    _file(home / ".dropbox" / "info.json", "[1, broken")
    assert service_of(home / "db x" / "a") is None


def test_doctor_and_settings_warn_with_the_way_out_and_move_nothing(
    home: Path, clock: FixedClock, capsys: pytest.CaptureFixture[str]
) -> None:
    data = home / "OneDrive" / "Data"
    data.mkdir(parents=True)
    settings = Settings(local_data_dir=data)
    with _client(settings, clock) as client:
        got = client.get("/api/backup/synced-folders").json()
    (risk,) = got["risks"]  # the backups inside it are not named a second time
    assert risk["service"] == "OneDrive" and str(data) in risk["message"]
    assert any(f"PPOS_LOCAL_DATA_DIR={home / 'PersonalProductivityData'}" in s
               for s in risk["steps"])  # fmt: skip
    assert [f["path"] for f in got["onedrive"]] == [str(home / "OneDrive")]
    before = sorted(data.rglob("*"))
    assert cli.main(["--data-dir", str(data), "doctor"]) == 0
    out = capsys.readouterr().out
    assert "WARNING:        Your data folder" in out and "6. Only then delete" in out
    assert sorted(data.rglob("*")) == before


def test_a_vault_sync_folder_that_links_into_a_synced_folder(
    settings: Settings, container: Container, home: Path
) -> None:
    assert synced_data(settings) is None
    (home / "Dropbox" / "v").mkdir(parents=True)
    (settings.local_data_dir / "vault-sync").symlink_to(home / "Dropbox" / "v")
    found = synced_data(settings)
    assert found and found.service == "Dropbox" and "sync of the password vault" in found.message


def test_backups_that_are_not_encrypted_in_a_synced_folder(
    settings: Settings, clock: FixedClock, home: Path, capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:  # fmt: skip
    assert synced_backups(settings) is None
    cloud = home / "OneDrive - Example Ltd" / "ppos"
    cloud.mkdir(parents=True)
    away = settings.model_copy(update={"backup_dir": cloud})
    with _client(away, clock) as client:
        (risk,) = client.get("/api/backup/synced-folders").json()["risks"]
    assert risk["title"] == "Your daily backups lie in a synced folder"
    assert "not encrypted" in risk["message"] and "PPOS_BACKUP_DIR" in risk["steps"][0]
    monkeypatch.setenv("PPOS_BACKUP_DIR", str(cloud))
    data = str(settings.local_data_dir)
    assert cli.main(["--data-dir", data, "doctor"]) == 0
    assert "WARNING:        The folder for your backups" in capsys.readouterr().out
    report = tmp_path / "report.txt"
    assert cli.main(["--data-dir", data, "doctor", "--report", "--out", str(report)]) == 0
    text = report.read_text(encoding="utf-8")
    assert "WARNING: Your daily backups lie in a synced folder (OneDrive)" in text
    assert "OneDrive - …/ppos" in text and "Example" not in text
    # the same with a link inside the data folder
    link = settings.local_data_dir / "backups"
    if link.is_dir():
        link.rmdir()
    link.symlink_to(cloud)
    found = synced_backups(settings)
    assert found and "the link" in found.steps[0]


# ------------------------------------------------------------------ copies in such a folder
@pytest.fixture
def cloud(home: Path) -> Path:
    folder = home / "OneDrive"
    folder.mkdir()
    return folder


def test_the_folder_for_the_copies_is_made_only_when_asked_and_only_the_last_part(
    copier: BackupCopier, cloud: Path
) -> None:
    target = cloud / "Personal OS copies"
    with pytest.raises(ValidationError, match="does not exist"):
        copier.set_up(str(target), WORDS)
    with pytest.raises(ValidationError, match="does not exist"):
        copier.set_up(str(target / "deeper"), WORDS, create=True)
    assert not target.exists()
    copier.set_up(str(target), WORDS, create=True)
    copier.run_now()
    st = copier.status()
    assert (st["service"], st["copies"], st["problem"]) == ("OneDrive", 1, None)
    assert _copies(target)[0].read_bytes()[:7] == b"PPOSENC"


def test_a_folder_that_is_away_is_explained(copier: BackupCopier, cloud: Path) -> None:
    copier.set_up(str(cloud), WORDS)
    copier.run_now()
    cloud.rename(cloud.with_name("away"))
    copier.run_now()
    assert "Is OneDrive running and signed in" in copier.status()["problem"]
    cloud.mkdir()  # what a mount leaves when its program stops
    copier.run_now()
    assert "OneDrive is not running or not signed in" in copier.status()["problem"]
    assert not list(cloud.iterdir())


def _away(monkeypatch: pytest.MonkeyPatch, is_away: Callable[[os.stat_result], bool]) -> None:
    monkeypatch.setattr(backup_copy, "online_only", is_away)


def test_files_that_are_only_online_are_never_opened_counted_or_deleted(
    copier: BackupCopier, cloud: Path, now: Now, monkeypatch: pytest.MonkeyPatch
) -> None:
    copier.set_up(str(cloud), WORDS)
    for _ in range(4):
        copier.run_now()
        now.later(days=1)
    before = _copies(cloud)
    away = {p.stat().st_ino for p in before[:2]}
    _away(monkeypatch, lambda st: st.st_ino in away)
    opened: list[str] = []
    real = Path.open

    def spy(self: Path, *args: object, **kw: object) -> object:
        opened.append(self.name)
        return real(self, *args, **kw)  # type: ignore[call-overload]

    monkeypatch.setattr(Path, "open", spy)
    _change(copier, keep=2, confirm_delete=True)
    copier.run_now()
    left = _copies(cloud)
    assert left[:2] == before[:2] and len(left) == 4  # two online, two within the limit
    assert not {p.name for p in before[:2]} & set(opened)
    st = copier.status()
    assert st["copies"] == 2 and "2 files there are only online" in st["warning"]


def test_a_copy_that_is_taken_away_before_the_check_does_not_count(
    copier: BackupCopier, cloud: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    copier.set_up(str(cloud), WORDS)
    _away(monkeypatch, lambda _st: True)
    copier.run_now()
    st = copier.status()
    assert "kept on this computer" in st["problem"] and st["last"] is None
    assert not list(cloud.glob("ppos-copy-*"))


def test_conflict_copies_are_said_kept_and_can_be_restored(
    copier: BackupCopier, cloud: Path, settings: Settings, tmp_path: Path, now: Now
) -> None:
    copier.set_up(str(cloud), WORDS)
    copier.run_now()
    first = _copies(cloud)[0]
    twin = first.with_name(first.name.replace(".tar.gz.enc", ".tar.gz-LAPTOP.enc"))
    twin.write_bytes(first.read_bytes())
    _change(copier, keep=1, confirm_delete=True)
    now.later(days=1)
    copier.run_now()
    st = copier.status()
    assert not first.exists() and twin.exists() and st["copies"] == 1
    assert "1 file there looks like a second version" in st["warning"]
    fresh = Settings(local_data_dir=tmp_path / "new computer")
    restore_backup(fresh, twin, passphrase=WORDS)
    assert fresh.db_path.is_file()


@pytest.mark.parametrize(
    ("number", "kind", "words"),
    [
        (errno.EACCES, "fuse.rclone", "--vfs-cache-mode writes"),
        (errno.ENOSPC, "fuse.rclone", "your space at OneDrive"),
        (errno.EROFS, "fuse.onedriver", "while the computer is offline"),
    ],
)
def test_what_a_mount_answers_is_explained(
    copier: BackupCopier, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
    number: int, kind: str, words: str,
) -> None:  # fmt: skip
    folder = _mount(tmp_path, "onedrive:", "cloud", kind)
    copier.set_up(str(folder), WORDS)

    def fail(step: str) -> None:
        if step == "created":
            raise OSError(number, os.strerror(number))

    monkeypatch.setattr(backup_copy, "_checkpoint", fail)
    copier.run_now()
    assert words in copier.status()["problem"]


def test_onedriver_files_are_not_opened_to_look_whose_they_are(
    copier: BackupCopier, tmp_path: Path
) -> None:
    folder = _mount(tmp_path, "onedriver", "drive", "fuse.onedriver")
    copier.set_up(str(folder), WORDS)
    copier.run_now()
    copier.run_now()
    st = copier.status()
    assert st["copies"] == 1 and "1 file there is only online" in st["warning"]


def test_the_marks_of_windows_and_mac() -> None:
    assert online_only(SimpleNamespace(st_file_attributes=RECALLED | 0x20))  # type: ignore[arg-type]
    assert online_only(SimpleNamespace(st_flags=0x4000_0000))  # type: ignore[arg-type]
    assert not online_only(SimpleNamespace(st_file_attributes=0x20, st_flags=0))  # type: ignore[arg-type]
    assert not online_only(Path(__file__).stat())


def test_the_terminal_says_that_a_file_has_to_come_down_first(
    container: Container, settings: Settings, tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
) -> None:  # fmt: skip
    archive = create_backup(settings, label="manual").path
    monkeypatch.setattr(cli, "online_only", lambda _st: True)
    assert cli.main(["--data-dir", str(tmp_path / "other"), "restore", str(archive)]) == 0
    assert "downloaded first" in capsys.readouterr().out


def test_copies_in_a_onedrive_folder_through_the_api(
    settings: Settings, clock: FixedClock, cloud: Path
) -> None:
    with _client(settings, clock) as client:
        folder = client.get("/api/backup/synced-folders").json()["onedrive"][0]["suggested"]
        assert not Path(folder).exists()  # looking makes nothing
        assert client.get("/api/backup/copy").json()["configured"] is False  # never by default
        body = {"folder": folder, "passphrase": WORDS, "create": True}
        assert client.post("/api/backup/copy", json=body).status_code == 201
        _wait(lambda: client.get("/api/backup/copy").json()["copies"] == 1)
        assert client.get("/api/backup/copy").json()["service"] == "OneDrive"
