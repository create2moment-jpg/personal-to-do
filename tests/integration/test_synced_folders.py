"""B-139: a OneDrive folder as a place for copies, and a warning when the data lies in a synced
folder. No OneDrive was used: its folders, settings and file marks are imitated here."""

from __future__ import annotations

import errno
import json
import os
import re
import shutil
import tarfile
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from types import SimpleNamespace

import pytest

from ppos import cli
from ppos.bootstrap import Container
from ppos.infrastructure import backup_copy, synced_folders, this_computer
from ppos.infrastructure.backup import create_backup, restore_backup
from ppos.infrastructure.backup_copy import BackupCopier
from ppos.infrastructure.backup_crypto import BackupCryptoError
from ppos.infrastructure.config import Settings
from ppos.infrastructure.synced_folders import (
    look,
    online_only,
    synced_backups,
    synced_data,
)
from ppos.infrastructure.this_computer import computer_tag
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
    usb,
)

__all__ = ["copier", "now", "quick_hashing", "usb"]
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


def find_onedrive() -> list[synced_folders.Found]:
    return look(Settings())[0]


def service_of(path: Path) -> str | None:
    found = synced_folders.service_of(path)
    return found.name if found else None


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
        ("onedrive-notes-old", None),
    ],
)
def test_the_usual_names_are_known(home: Path, folder: str, service: str | None) -> None:
    assert service_of(home / folder / "Data") == service


def test_a_name_alone_is_no_proof(home: Path) -> None:
    data = home / "My Drive" / "Data"
    only_name = synced_data(Settings(local_data_dir=data))
    assert only_name and "may lie" in only_name.title and "only the name" in only_name.message
    line = f"gdrive: {str(home / 'My Drive').replace(' ', chr(92) + '040')} fuse.rclone rw"
    synced_folders.MOUNTS.write_text(line + " 0 0\n", encoding="utf-8")
    sure = synced_data(Settings(local_data_dir=data))
    assert sure and "lies in" in sure.title and "seems to lie" in sure.message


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
    assert risk["title"] == "Your daily backups may lie in a synced folder"
    assert "not encrypted" in risk["message"] and "PPOS_BACKUP_DIR" in risk["steps"][0]
    monkeypatch.setenv("PPOS_BACKUP_DIR", str(cloud))
    data = str(settings.local_data_dir)
    assert cli.main(["--data-dir", data, "doctor"]) == 0
    assert "WARNING:        The folder for your backups" in capsys.readouterr().out
    report = tmp_path / "report.txt"
    assert cli.main(["--data-dir", data, "doctor", "--report", "--out", str(report)]) == 0
    text = report.read_text(encoding="utf-8")
    assert "WARNING: Your daily backups may lie in a synced folder (OneDrive)" in text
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
    before = _fill(copier, cloud, now, 6)
    away = {p.stat().st_ino for p in before[:2]}
    _away(monkeypatch, lambda st: st.st_ino in away)
    _change(copier, keep=3, confirm_delete=True)
    opened = _opened(monkeypatch)
    copier.run_now()
    left = _copies(cloud)
    assert left[:2] == before[:2] and left[2:5] == before[3:]  # one of the four here was too many
    assert not {p.name for p in before[:2]} & set(opened)
    st = copier.status()
    assert st["copies"] == 4 and "2 files there are only online" in st["warning"]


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
    copier: BackupCopier, cloud: Path, tmp_path: Path, now: Now
) -> None:
    first = _fill(copier, cloud, now, 4)[0]
    twin = first.with_name(first.name.replace(".tar.gz.enc", ".tar.gz-LAPTOP.enc"))
    twin.write_bytes(first.read_bytes())
    _change(copier, keep=3, confirm_delete=True)
    copier.run_now()
    assert not first.exists() and twin.exists()
    assert "1 file there looks like a second version" in copier.status()["warning"]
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


def test_on_onedriver_the_limit_does_nothing_and_the_page_says_so(
    copier: BackupCopier, tmp_path: Path, now: Now, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = _mount(tmp_path, "onedriver", "drive", "fuse.onedriver")
    before = _fill(copier, folder, now, 4)
    _change(copier, keep=3, confirm_delete=True)
    opened = _opened(monkeypatch)
    copier.run_now()
    assert _copies(folder)[:4] == before and not {p.name for p in before} & set(opened)
    st = copier.status()
    assert st["copies"] == 5 and "Your limit does nothing here" in st["warning"]


# ------------------------------------------------------------------ what a limit deletes there
def _fill(copier: BackupCopier, folder: Path, now: Now, n: int) -> list[Path]:
    copier.set_up(str(folder), WORDS)
    for _ in range(n):
        copier.run_now()
        now.later(days=1)
    assert len(_copies(folder)) == n, copier.status()
    return _copies(folder)


def _opened(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    names: list[str] = []
    real = Path.open

    def spy(self: Path, *args: object, **kw: object) -> object:
        names.append(self.name)
        return real(self, *args, **kw)  # type: ignore[call-overload]

    monkeypatch.setattr(Path, "open", spy)
    return names


def _set_stored_limit(settings: Settings, keep: int) -> None:
    """As an earlier version, or a folder that was no synced one then, left it."""
    path = settings.local_data_dir / "config" / "backup-copy.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data.pop("check")
    data["keep"] = keep
    path.write_text(json.dumps({**data, "check": backup_copy._check_sum(data)}), encoding="utf-8")


def test_in_a_synced_folder_three_copies_stay_and_none_goes_in_the_run_that_wrote(
    copier: BackupCopier, cloud: Path, settings: Settings, now: Now, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = _fill(copier, cloud, now, 5)
    with pytest.raises(ValidationError, match="at least 3"):
        _change(copier, keep=1, confirm_delete=True)
    _set_stored_limit(settings, 1)
    st = copier.status()
    assert st["keep"] == 1 and st["keep_min"] == 3 and "counts as 3 here" in st["keep_note"]
    _change(copier, remind_days=5)  # other settings can be changed all the same
    seen: dict[str, list[Path]] = {}
    monkeypatch.setattr(
        backup_copy, "_checkpoint", lambda step: seen.update({step: _copies(cloud)})
    )
    copier.run_now()
    assert seen["archive"] == before[2:]  # what goes is gone before a new one is written
    assert _copies(cloud)[:3] == before[2:] and len(_copies(cloud)) == 4
    copier.run_now()
    assert _copies(cloud)[:2] == before[3:] and len(_copies(cloud)) == 4


@pytest.mark.parametrize("harm", ["changed", "gone"])
def test_nothing_goes_when_the_newest_is_not_what_was_written(
    copier: BackupCopier, cloud: Path, now: Now, harm: str
) -> None:
    before = _fill(copier, cloud, now, 5)
    _change(copier, keep=3, confirm_delete=True)
    if harm == "changed":
        blob = bytearray(before[-1].read_bytes())
        blob[-1] ^= 1
        before[-1].write_bytes(blob)
    else:
        before.pop().unlink()
    copier.run_now()
    assert set(before) <= set(_copies(cloud))
    assert "no older one was deleted" in copier.status()["warning"]
    copier.run_now()  # the one written now is whole: it goes on
    assert len(_copies(cloud)) == 4 and before[0] not in _copies(cloud)


def test_two_computers_on_one_folder_do_not_count_or_delete_each_others_copies(
    copier: BackupCopier, cloud: Path, now: Now, settings: Settings, tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:  # fmt: skip
    mine = _fill(copier, cloud, now, 4)
    _change(copier, keep=3, confirm_delete=True)
    copied = tmp_path / "copied by hand"
    shutil.copytree(settings.local_data_dir, copied)
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "the other computer"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "the other computer"))
    other = BackupCopier(Settings(local_data_dir=copied), now=now)
    for _ in range(6):
        other.run_now()
        now.later(days=1)
    assert _copies(cloud)[:4] == mine and len(_copies(cloud)) == 4 + 4
    st = other.status()
    assert (
        st["copies"] == 4
        and "4 files there are from another computer, or from this one before its id was lost"
        in (st["warning"])
    )


def test_the_id_of_the_computer_is_in_no_backup_and_differs_when_the_home_was_copied(
    settings: Settings, container: Container, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    monkeypatch.setattr(this_computer, "SYSTEM_ID", _file(tmp_path / "machine-id", "one"))
    tag = computer_tag(b"s" * 16)
    assert tag and tag == computer_tag(b"s" * 16) != computer_tag(b"t" * 16)
    (stored,) = (p for p in (tmp_path / "state").rglob("*") if p.is_file())
    assert not stored.is_relative_to(settings.local_data_dir)
    with tarfile.open(create_backup(settings, label="manual").path) as tar:
        assert not [n for n in tar.getnames() if "computer-id" in n]
    _file(tmp_path / "machine-id", "two")
    assert computer_tag(b"s" * 16) != tag
    for damaged in ("", "damaged", "\0" * 32):
        stored.write_text(damaged, encoding="ascii")
        assert computer_tag(b"s" * 16) is None and stored.read_text(encoding="ascii") == damaged
        assert "was lost or is damaged" in this_computer.why_no_id()
        assert str(stored) in this_computer.why_no_id()


def test_the_id_is_whole_or_not_there(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "state"))
    path = this_computer.id_file()
    with monkeypatch.context() as m:
        m.setattr(os, "fsync", lambda _fd: (_ for _ in ()).throw(OSError(28, "full")))
        assert computer_tag(b"s" * 16) is None and list(path.parent.iterdir()) == []
        assert "cannot be read or written" in this_computer.why_no_id()
    with monkeypatch.context() as m:  # a disk without hard links
        m.setattr(os, "link", lambda *_: (_ for _ in ()).throw(OSError(1, "no links")))
        first = computer_tag(b"s" * 16)
    assert first and first == computer_tag(b"s" * 16) and list(path.parent.iterdir()) == [path]
    path.unlink()
    real = os.link

    def second_wins(src: Path, dst: Path) -> None:  # another start made one a moment before
        dst.write_text("a" * 32, encoding="ascii")
        real(src, dst)

    monkeypatch.setattr(os, "link", second_wins)
    assert computer_tag(b"s" * 16) and path.read_text(encoding="ascii") == "a" * 32
    assert list(path.parent.iterdir()) == [path]


def _without_marks(folder: Path) -> list[Path]:
    """The copies there get names as an earlier version gave them."""
    return [p.rename(p.with_name(re.sub(r"Z-[0-9a-f]{8}-", "Z-", p.name))) for p in _copies(folder)]


def test_in_a_plain_folder_copies_without_a_mark_count_as_before(
    copier: BackupCopier, usb: Path, now: Now
) -> None:
    _fill(copier, usb, now, 3)
    old = _without_marks(usb)
    foreign = usb / old[0].name.replace("Z-", "Z-00000000-")
    foreign.write_bytes(old[0].read_bytes())  # our id inside, another computer's mark
    for _ in range(3):
        copier.run_now()
        now.later(days=1)
    others = usb / "ppos-copy-20200101T000000000000Z-00000000.tar.gz.enc"
    others.write_bytes(b"PPOSENC3" + b"o" * 200)  # an old name, another set-up's id inside
    assert len(_copies(usb)) == 3 + 3 + 2 and copier.status()["copies"] == 6
    assert "earlier version" not in (copier.status()["warning"] or "")
    _change(copier, keep=1, confirm_delete=True)
    copier.run_now()
    left = {p.name for p in _copies(usb)}
    last = copier.status()["last"]["name"]
    assert left == {last, foreign.name, others.name} and copier.status()["copies"] == 1


def test_a_plain_folder_that_is_found_to_be_synced_and_the_other_way_round(
    copier: BackupCopier, usb: Path, now: Now, home: Path
) -> None:
    _fill(copier, usb, now, 3)
    old = _without_marks(usb)
    _change(copier, keep=4)
    copier.run_now()
    now.later(days=1)
    assert copier.status()["copies"] == 4 and set(old) < set(_copies(usb))
    settings_file = _file(home / ".config" / "onedrive" / "config", f'sync_dir = "{usb}"\n')
    _change(copier, keep=3, confirm_delete=True)
    for _ in range(5):
        copier.run_now()
        now.later(days=1)
    st = copier.status()
    assert set(old) < set(_copies(usb)) and st["copies"] == 4 and len(_copies(usb)) == 3 + 4
    assert "3 files there are from an earlier version" in st["warning"]
    settings_file.unlink()
    before = _copies(usb)
    copier.run_now()  # not synced any more, or only not seen now: nothing goes yet
    now.later(days=1)
    assert set(before) < set(_copies(usb))
    copier.run_now()
    assert len(_copies(usb)) == 3 and not set(old) & set(_copies(usb))


def test_another_computer_with_the_same_id_is_named(
    copier: BackupCopier, cloud: Path, now: Now, settings: Settings, tmp_path: Path
) -> None:
    _fill(copier, cloud, now, 4)
    _change(copier, keep=3, confirm_delete=True)
    copier.run_now()
    now.later(days=1)
    clone = tmp_path / "clone"
    shutil.copytree(settings.local_data_dir, clone)
    other = BackupCopier(Settings(local_data_dir=clone), now=now)
    other.run_now()
    now.later(days=1)
    before = _copies(cloud)
    copier.run_now()
    assert set(before) < set(_copies(cloud))
    warning = copier.status()["warning"]
    assert "Another computer with the same id" in warning
    assert str(this_computer.id_file()) in warning


def test_copies_of_an_earlier_version_and_without_an_id_are_never_deleted(
    copier: BackupCopier, cloud: Path, now: Now, monkeypatch: pytest.MonkeyPatch
) -> None:
    with monkeypatch.context() as m:
        m.setattr(backup_copy, "computer_tag", lambda _set: None)
        old = _fill(copier, cloud, now, 5)
        _change(copier, keep=3)
        m.setattr(backup_copy, "why_no_id", lambda: "No id.")
        copier.run_now()
        assert "No id. Until then no copy here is counted" in copier.status()["warning"]
    old = _copies(cloud)
    for _ in range(5):
        copier.run_now()
        now.later(days=1)
    assert _copies(cloud)[:6] == old and len(_copies(cloud)) == 6 + 4
    st = copier.status()
    assert st["copies"] == 4 and st["warning"].count("from an earlier version") == 1


@pytest.mark.parametrize("synced", [True, False])
def test_only_own_whole_named_copies_go(
    copier: BackupCopier, cloud: Path, usb: Path, now: Now, synced: bool
) -> None:
    folder = cloud if synced else usb
    before = _fill(copier, folder, now, 4)
    tag = before[0].name.split("-")[3]
    name = "ppos-copy-2020010{}T000000000000Z-{}-00000000.tar.gz.enc"
    (folder / name.format(1, tag)).write_bytes(b"PPOSENC3" + b"o" * 200)  # another set-up's
    (folder / name.format(2, tag)).write_bytes(b"not a copy at all")
    (folder / name.format(3, "0" * 8)).write_bytes(before[0].read_bytes())
    (folder / "holiday.jpg").write_bytes(b"picture")
    (folder / f"{before[0].stem} (conflicted copy).enc").write_bytes(b"x")
    (folder / name.format(4, tag)).symlink_to(before[0])
    others = {p for p in folder.iterdir() if p not in before}
    _change(copier, keep=3, confirm_delete=True)
    for _ in range(3):
        copier.run_now()
        now.later(days=1)
    assert all(p.is_symlink() or p.exists() for p in others)
    own = [p for p in _copies(folder) if p not in others]
    assert len(own) == (4 if synced else 3) and not set(before[:3]) & set(own)


def test_content_that_changed_under_a_remembered_name_is_looked_at_again(
    copier: BackupCopier, cloud: Path, now: Now
) -> None:
    before = _fill(copier, cloud, now, 4)
    _change(copier, keep=4, confirm_delete=True)
    copier.run_now()  # all are known now
    st = before[0].stat()
    before[0].write_bytes(b"x" * st.st_size)
    os.utime(before[0], ns=(st.st_atime_ns, st.st_mtime_ns))  # nothing to notice from outside
    copier.run_now()
    assert before[0].exists()


def test_a_clock_set_back_deletes_nothing_by_mistake(
    copier: BackupCopier, cloud: Path, now: Now
) -> None:
    now.later(days=1000)
    future = _fill(copier, cloud, now, 2)
    now.later(days=-1010)
    _change(copier, keep=3)
    for _ in range(6):
        copier.run_now()
        now.later(days=1)
    left = _copies(cloud)
    assert left[-2:] == future and len(left) == 2 + 4


def test_older_copies_are_not_read_without_a_limit_and_once_with_one(
    copier: BackupCopier, tmp_path: Path, now: Now, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = _fill(copier, _mount(tmp_path, "onedrive:", "cloud"), now, 3)
    names = {p.name for p in before}
    opened = _opened(monkeypatch)
    copier.run_now()
    assert not names & set(opened) and copier.status()["copies"] == 4
    _change(copier, keep=30)
    for _ in range(3):
        copier.run_now()
    assert [opened.count(n) for n in names] == [1, 1, 1]


def test_an_unfinished_file_has_a_name_the_programs_leave_out(
    copier: BackupCopier, cloud: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    copier.set_up(str(cloud), WORDS)

    names: list[str] = []

    def stop(step: str) -> None:
        if step == "written":
            names.extend(p.name for p in cloud.iterdir() if "ppos-copy" in p.name)

    monkeypatch.setattr(backup_copy, "_checkpoint", stop)
    monkeypatch.setattr(Path, "unlink", lambda *_, **__: (_ for _ in ()).throw(OSError()))
    monkeypatch.setattr(backup_copy, "copy_is_good", lambda *_: False)
    copier.run_now()  # what is left cannot be removed now
    assert re.fullmatch(r"~ppos-copy-.*\.enc\.tmp", names[0]) and (cloud / names[0]).exists()
    monkeypatch.undo()
    BackupCopier(copier._settings).run_now()
    assert not (cloud / names[0]).exists() and len(_copies(cloud)) == 1


# ------------------------------------------------------------------ places that hang
@pytest.fixture
def hung(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Callable[[Path], None]]:
    """Every question about these folders waits, as on a mount whose program died."""
    folders: list[Path] = []
    release = threading.Event()
    real = Path.is_dir

    def is_dir(self: Path) -> bool:
        if any(f == self or f in self.parents for f in folders):
            release.wait(60)
        return real(self)

    monkeypatch.setattr(Path, "is_dir", is_dir)
    yield folders.append
    release.set()


def _waiting() -> int:
    return sum(t.name == "ppos-synced-folder" for t in threading.enumerate())


def test_five_hung_mounts_cost_the_page_one_wait_once(
    settings: Settings, clock: FixedClock, tmp_path: Path, hung: Callable[[Path], None], cloud: Path
) -> None:
    for n in range(5):
        hung(_mount(tmp_path, f"onedrive{n}:", f"hung{n}"))
    before = _waiting()
    with _client(settings, clock) as client:
        begin = time.monotonic()
        first = client.get("/api/backup/synced-folders").json()
        assert time.monotonic() - begin < 4
        begin = time.monotonic()
        for _ in range(3):
            assert client.get("/api/backup/synced-folders").json() == first
        assert time.monotonic() - begin < 1
    assert [f["path"] for f in first["onedrive"]] == [str(cloud)]
    assert _waiting() == before + 5


def test_a_hung_folder_of_a_program_does_not_stop_copies_to_another_place(
    copier: BackupCopier, home: Path, tmp_path: Path, usb: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    drive = _mount(tmp_path, "onedrive:", "drive")
    _file(home / ".config" / "onedrive" / "config", f'sync_dir = "{drive}"\n')
    asked: list[Path] = []
    monkeypatch.setattr(synced_folders, "is_inside", lambda _path, root: asked.append(root))
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    assert len(_copies(usb)) == 1 and drive not in asked


def test_a_copy_to_a_folder_that_hangs_ends_with_a_clear_message(
    copier: BackupCopier, cloud: Path, hung: Callable[[Path], None], monkeypatch: pytest.MonkeyPatch
) -> None:
    copier.set_up(str(cloud), WORDS)
    monkeypatch.setattr(backup_copy, "PROBE", 0.2)
    before = _waiting()
    hung(cloud)
    for _ in range(3):
        begin = time.monotonic()
        copier.run_now()
        assert time.monotonic() - begin < 5
        assert "The folder does not answer" in copier.status()["problem"]
    assert _waiting() == before + 1


# ------------------------------------------------------------------ restoring what is not whole
@pytest.mark.parametrize("content", [b"", b"\0" * 40, b"\0" * 100_000])
def test_an_empty_file_is_said_plainly(
    settings: Settings, clock: FixedClock, container: Container, tmp_path: Path, content: bytes,
    capsys: pytest.CaptureFixture[str],
) -> None:  # fmt: skip
    file = tmp_path / "ppos-copy.tar.gz.enc"
    file.write_bytes(content)
    with _client(settings, clock) as client:
        r = client.post(
            "/api/backup/restore-upload", content=content, headers={"X-Confirm-Restore": "yes"}
        )
    assert r.status_code == 400 and "not fully downloaded yet" in r.json()["detail"]
    assert cli.main(["--data-dir", str(tmp_path / "x"), "restore", str(file)]) == 1
    err = capsys.readouterr().err
    assert "not fully downloaded yet" in err and "gzip" not in err


@pytest.mark.parametrize("left", [30, 150, 5000, -1])
def test_a_copy_that_is_cut_off_is_said_plainly(
    copier: BackupCopier, cloud: Path, now: Now, tmp_path: Path, left: int
) -> None:
    file = tmp_path / "cut.enc"
    whole = _fill(copier, cloud, now, 1)[0].read_bytes()
    file.write_bytes(whole[:left])
    with pytest.raises(BackupCryptoError, match="not fully downloaded yet"):
        restore_backup(Settings(local_data_dir=tmp_path / "x"), file, passphrase=WORDS)
    file.write_bytes(whole[:5000] + b"\0" * (len(whole) - 5000))
    with pytest.raises(BackupCryptoError, match="wrong passphrase, or the file is damaged"):
        restore_backup(Settings(local_data_dir=tmp_path / "x"), file, passphrase=WORDS)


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
