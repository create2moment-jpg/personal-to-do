"""B-084: automatic encrypted copies in a second place. The restore comes first: with one copy and
the passphrase, an empty data folder must get everything back. All data is made up."""

from __future__ import annotations

import errno
import json
import os
import shutil
import signal
import subprocess
import sys
import tarfile
import textwrap
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient

from ppos import cli
from ppos.bootstrap import Container, build_container
from ppos.infrastructure import backup_copy, backup_crypto
from ppos.infrastructure.backup import (
    BackupError,
    create_backup,
    put_back_previous_copy,
    restore_backup,
)
from ppos.infrastructure.backup_copy import BackupCopier
from ppos.infrastructure.backup_crypto import (
    COPY_BLOCK,
    COPY_HEADER,
    BackupCryptoError,
    create_copy_keys,
    decrypt_file,
    write_copy,
)
from ppos.infrastructure.config import REPO_ROOT, Settings
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError, ValidationError
from ppos_api.main import create_app
from tests import sample_workspace as sample
from tests.conftest import POSIX_MODES
from tests.integration.test_damaged_database import damage

WORDS = "synthetic copy phrase"


class Now:
    def __init__(self) -> None:
        self.at = datetime(2026, 11, 24, 9, 0, tzinfo=timezone.utc)

    def __call__(self) -> datetime:
        self.at += timedelta(milliseconds=1)
        return self.at

    def later(self, **by: float) -> None:
        self.at += timedelta(**by)


@pytest.fixture(autouse=True)
def quick_hashing(monkeypatch: pytest.MonkeyPatch) -> None:
    """The real cost is tested in test_lock_upgrade.py; the settings travel in the file."""
    cheap = {**backup_crypto.BACKUP_KDF, "memory_kib": 1024}
    monkeypatch.setattr(backup_crypto, "BACKUP_KDF", cheap)


@pytest.fixture
def now() -> Now:
    return Now()


@pytest.fixture
def usb(tmp_path: Path) -> Path:
    folder = tmp_path / "usb"
    folder.mkdir()
    return folder


@pytest.fixture
def copier(container: Container, settings: Settings, now: Now) -> BackupCopier:
    return BackupCopier(settings, now=now)


def _copies(folder: Path) -> list[Path]:
    return sorted(folder.glob("ppos-copy-*.enc"))


def _change(copier: BackupCopier, **changes: object) -> None:
    st = copier.status()
    base = {k: st[k] for k in ("enabled", "folder", "keep", "remind_days")}
    copier.change(**{**base, **changes})  # type: ignore[arg-type]


def _client(settings: Settings, clock: FixedClock) -> TestClient:
    app = create_app(settings, clock)
    headers = {"Authorization": f"Bearer {app.state.api_token}"}
    return TestClient(app, base_url="http://127.0.0.1", headers=headers)


def _wait(done: Callable[[], bool]) -> None:
    end = time.monotonic() + 30
    while not done():
        assert time.monotonic() < end, "timed out"
        time.sleep(0.02)


# ------------------------------------------------------------------ the way back
def test_one_copy_and_the_passphrase_bring_everything_back_on_a_new_computer(
    container: Container,
    settings: Settings,
    copier: BackupCopier,
    usb: Path,
    clock: FixedClock,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recovery = sample.fill(container)
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    (copy,) = _copies(usb)
    # only this one file goes to the new computer; nothing of the old one is left
    carried = tmp_path / "carried.enc"
    shutil.copy(copy, carried)
    shutil.rmtree(settings.local_data_dir)
    shutil.rmtree(usb)
    words = tmp_path / "words.txt"
    words.write_text(WORDS + "\n")

    fresh = tmp_path / "new-computer"
    monkeypatch.setenv("PPOS_LOCAL_DATA_DIR", str(fresh))
    assert cli.main(["restore", str(carried), "--passphrase-file", str(words)]) == 0
    c = build_container(Settings(local_data_dir=fresh, web_dist_dir=tmp_path / "x"), clock)
    sample.check(c)
    c.locks.lock()
    c.locks.unlock(recovery_key=recovery)
    sample.check_locked(c)
    # the set-up belongs to the old computer: the new one does not write to its folder by itself
    new = Settings(local_data_dir=fresh)
    assert BackupCopier(new).status()["configured"] is False


def test_restoring_a_copy_in_the_browser_with_a_passphrase_in_any_language(
    container: Container,
    copier: BackupCopier,
    usb: Path,
    clock: FixedClock,
    tmp_path: Path,
) -> None:
    words = "zażółć gęślą jaźń ☕"
    sample.fill(container)
    copier.set_up(str(usb), words)
    copier.run_now()
    data = _copies(usb)[0].read_bytes()
    new = Settings(local_data_dir=tmp_path / "new", web_dist_dir=tmp_path / "x")
    with _client(new, clock) as client:
        url, yes = "/api/backup/restore-upload", {"X-Confirm-Restore": "yes"}
        r = client.post(
            url, content=data, headers={**yes, "X-Backup-Passphrase-Encoded": "wrong%20words"}
        )
        assert r.status_code == 400 and "wrong passphrase" in r.json()["detail"]
        r = client.post(
            url, content=data, headers={**yes, "X-Backup-Passphrase-Encoded": quote(words)}
        )
        assert r.status_code == 200, r.text
        sample.check(client.app.state.container)  # type: ignore[attr-defined]


def test_a_restore_on_the_same_computer_keeps_the_set_up(
    container: Container, settings: Settings, copier: BackupCopier, usb: Path, clock: FixedClock
) -> None:
    sample.fill(container)
    before = create_backup(settings)  # from before the copies were set up
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    state = copier.status()
    aside = restore_backup(settings, before.path, force=True)
    assert copier.status() == state and state["last"]
    assert aside is not None
    (aside / "config" / "backup-copy.json").unlink()  # as if it was from before the set-up
    put_back_previous_copy(settings, aside.name)
    assert copier.status() == state
    copier.run_now()
    assert len(_copies(usb)) == 2


def test_the_set_up_is_in_no_backup_and_nothing_stored_can_open_a_copy(
    container: Container, settings: Settings, copier: BackupCopier, usb: Path, tmp_path: Path
) -> None:
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    stored = (settings.local_data_dir / "config" / "backup-copy.json").read_bytes()
    assert WORDS.encode() not in stored
    if POSIX_MODES:
        path = settings.local_data_dir / "config" / "backup-copy.json"
        assert path.stat().st_mode & 0o777 == 0o600
    # what is stored has the public key and the origin secret; the private key needs the words
    config = copier._config()
    assert config is not None
    for guess in (config.keys.public.hex(), config.keys.origin.hex(), "x" * 20):
        with pytest.raises(BackupCryptoError, match="wrong passphrase"):
            decrypt_file(_copies(usb)[0], tmp_path / "out", guess)
    assert copier.passphrase_opens(WORDS) and not copier.passphrase_opens("other words here")

    with tarfile.open(create_backup(settings).path) as tar:
        names = tar.getnames()
    assert not [n for n in names if "backup-copy" in n]


# ------------------------------------------------------------------ forged and damaged files
def test_a_copy_forged_with_the_public_key_does_not_open(
    copier: BackupCopier, usb: Path, tmp_path: Path
) -> None:
    from dataclasses import replace

    copier.set_up(str(usb), WORDS)
    config = copier._config()
    assert config is not None
    (tmp_path / "evil").write_bytes(b"something else")
    forged = tmp_path / "forged.enc"
    with forged.open("wb") as fh:  # knows everything in the folder and the public key
        write_copy(tmp_path / "evil", fh, replace(config.keys, origin=b"\0" * 32))
    with pytest.raises(BackupCryptoError, match="altered"):
        decrypt_file(forged, tmp_path / "out", WORDS)


def test_a_changed_copy_gives_an_error_wherever_it_was_changed(tmp_path: Path) -> None:
    keys = create_copy_keys(WORDS, b"i" * 16)
    (tmp_path / "a").write_bytes(b"data" * 400_000)  # two chunks
    with (tmp_path / "e").open("wb") as fh:
        write_copy(tmp_path / "a", fh, keys)
    decrypt_file(tmp_path / "e", tmp_path / "o", WORDS)
    assert (tmp_path / "o").read_bytes() == (tmp_path / "a").read_bytes()
    good = (tmp_path / "e").read_bytes()
    bad = []
    spots = (9, 25, 40, 44, 48, 60, COPY_BLOCK - 1, COPY_BLOCK + 3, COPY_HEADER - 1)
    for at in (*spots, COPY_HEADER, COPY_HEADER + 99, len(good) - 1):
        blob = bytearray(good)
        blob[at] ^= 0x80
        bad.append(bytes(blob))
    bad += [good[:n] for n in (8, 43, 44, COPY_BLOCK, COPY_HEADER, len(good) - 1)]
    bad.append(good[:COPY_BLOCK] + b"\0" * 32 + good[COPY_BLOCK + 32 :])  # a point of low order
    for blob in bad:
        (tmp_path / "bad").write_bytes(blob)
        with pytest.raises(BackupCryptoError):
            decrypt_file(tmp_path / "bad", tmp_path / "o", WORDS)


# ------------------------------------------------------------------ off, set-up, folders
def test_nothing_happens_until_it_is_set_up(
    copier: BackupCopier, settings: Settings, usb: Path
) -> None:
    copier.tick()
    st = copier.status()
    assert (st["configured"], st["enabled"], st["running"], st["reminder"]) == (
        False, False, False, None,
    )  # fmt: skip
    assert not list((settings.local_data_dir / "config").glob("backup-copy*"))
    with pytest.raises(ValidationError):
        copier.start()


def test_folders_that_are_no_second_place_are_refused(
    copier: BackupCopier, settings: Settings, usb: Path, tmp_path: Path
) -> None:
    link = tmp_path / "link"
    link.symlink_to(settings.local_data_dir)
    (tmp_path / "file").write_text("x")
    inside = settings.local_data_dir / "documents"
    for bad in ("", "relative/path", "a\0b", str(tmp_path / "missing"), str(tmp_path / "file"),
                str(settings.local_data_dir), str(inside), str(link), str(settings.backups_dir),
                str(REPO_ROOT / "docs")):  # fmt: skip
        with pytest.raises(ValidationError):
            copier.set_up(bad, WORDS)
    with pytest.raises(BackupCryptoError, match="at least 12"):
        copier.set_up(str(usb), "short")
    assert copier.status()["configured"] is False and not list(usb.iterdir())


def test_a_folder_that_never_answers_does_not_hold_up_the_request(
    copier: BackupCopier, usb: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = threading.Event()
    monkeypatch.setattr(backup_copy, "FOLDER_TIMEOUT", 0.05)
    monkeypatch.setattr(copier, "_check_folder", lambda *_: release.wait(20))
    with pytest.raises(ValidationError, match="does not answer"):
        copier.set_up(str(usb), WORDS)
    release.set()


def test_a_missing_disk_is_noticed_and_nothing_is_written_to_the_empty_mount_point(
    copier: BackupCopier, usb: Path, now: Now, tmp_path: Path
) -> None:
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    made = copier.status()["last"]
    unplugged = tmp_path / "elsewhere"
    usb.rename(unplugged)
    now.later(days=2)
    copier.run_now()
    st = copier.status()
    assert "not there" in st["problem"] and st["last"] == made and st["reminder"] is None
    usb.mkdir()  # the mount point exists, the disk is not in it
    copier.run_now()
    assert "note" in copier.status()["problem"] and not list(usb.iterdir())
    now.later(days=6)
    reminder = copier.status()["reminder"]
    assert "8 days old" in reminder and "not connected" in reminder

    usb.rmdir()
    unplugged.rename(usb)  # plugged in again
    copier._next_try = None
    copier.tick()
    _wait(lambda: not copier.status()["running"])
    st = copier.status()
    assert len(_copies(usb)) == 2 and st["problem"] is None and st["reminder"] is None


def test_the_reminder_counts_from_the_set_up_and_is_silent_when_switched_off(
    copier: BackupCopier, usb: Path, now: Now
) -> None:
    copier.set_up(str(usb), WORDS)
    shutil.rmtree(usb)
    copier.run_now()
    now.later(days=6)
    assert copier.status()["reminder"] is None
    now.later(days=2)
    assert "still no copy" in copier.status()["reminder"]
    _change(copier, remind_days=30)
    assert copier.status()["reminder"] is None
    now.later(days=30)
    assert copier.status()["reminder"]
    _change(copier, enabled=False)
    assert copier.status()["reminder"] is None
    copier.tick()
    assert not copier.status()["running"]
    _change(copier, enabled=True)  # starts counting again
    assert copier.status()["reminder"] is None


def test_a_copy_is_due_once_a_day_and_after_a_wrong_clock(
    copier: BackupCopier, usb: Path, now: Now
) -> None:
    copier.set_up(str(usb), WORDS)

    def tick() -> int:
        copier.tick()
        _wait(lambda: not copier.status()["running"])
        return len(_copies(usb))

    assert tick() == 1 and tick() == 1
    now.later(hours=23)
    assert tick() == 1
    now.later(hours=2)
    assert tick() == 2
    now.later(days=-400)  # the last copy is now "from the future"
    assert tick() == 3 and tick() == 3


def test_a_new_folder_or_passphrase_makes_a_new_copy_at_once(
    copier: BackupCopier, usb: Path, tmp_path: Path
) -> None:
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    other = tmp_path / "other"
    other.mkdir()
    _change(copier, folder=str(other))
    st = copier.status()
    assert st["last"] is None and st["copies"] == 0
    copier.run_now()
    assert len(_copies(other)) == 1 and len(_copies(usb)) == 1
    copier.set_up(str(usb), "another synthetic phrase")
    st = copier.status()
    assert st["last"] is None and st["copies"] == 0  # the folder was changed: not looked at yet
    copier.run_now()
    old, new = _copies(usb)
    decrypt_file(old, tmp_path / "o", WORDS)  # each opens with the words it was made with
    decrypt_file(new, tmp_path / "o", "another synthetic phrase")
    with pytest.raises(BackupCryptoError):
        decrypt_file(new, tmp_path / "o", WORDS)
    assert copier.status()["copies"] == 2


def test_a_new_passphrase_does_not_hide_the_older_copies(
    copier: BackupCopier, usb: Path, now: Now
) -> None:
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    copier.set_up(str(usb), "another synthetic phrase")
    now.later(days=8)
    st = copier.status()
    assert st["last"] is None and st["copies"] == 1
    assert "no copy with the new passphrase" in st["reminder"]


def test_damaged_settings_are_said_and_never_read_as_off(
    copier: BackupCopier, settings: Settings, usb: Path
) -> None:
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    path = settings.local_data_dir / "config" / "backup-copy.json"
    good = path.read_text()
    data = json.loads(good)
    for bad in ("", "{", "[]", "5", '"x"', json.dumps({**data, "keep": 1}),
                json.dumps({**data, "public": data["origin"]}), json.dumps({**data, "block": "?"}),
                json.dumps({k: v for k, v in data.items() if k != "check"})):  # fmt: skip
        path.write_text(bad)
        st = copier.status()
        assert st["damaged"] and "Set it up again" in st["reminder"], bad
        copier.tick()
        copier.run_now()
        assert len(_copies(usb)) == 1
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    assert not copier.status()["damaged"] and len(_copies(usb)) == 2
    (settings.local_data_dir / "config" / "backup-copy-state.json").write_text("[broken")
    assert copier.status()["last"] is None  # then simply another copy is made
    copier.run_now()
    assert copier.status()["last"]


# ------------------------------------------------------------------ limits: only own old copies
def test_every_copy_is_kept_by_default_and_a_limit_deletes_only_own_old_ones(
    copier: BackupCopier, usb: Path, now: Now, tmp_path: Path, settings: Settings
) -> None:
    copier.set_up(str(usb), WORDS)
    for _ in range(4):
        copier.run_now()
        now.later(days=1)
    st = copier.status()
    assert st["copies"] == 4 and st["keep"] is None
    assert st["used"] == sum(p.stat().st_size for p in _copies(usb))
    first = _copies(usb)[0]
    # other things in the folder, some of them looking very much like ours
    others = {
        "holiday.jpg": b"picture",
        "ppos-copy-notes.txt": b"mine",
        "ppos-copy-20200101T000000000000Z-00000000.tar.gz.enc": b"not a copy at all",
        "ppos-copy-20200102T000000000000Z-00000000.tar.gz.enc": b"PPOSENC3" + b"o" * 200,
        first.name.replace(".tar", " keep.tar"): first.read_bytes(),
        "ppos-20200101T000000000000Z-manual.tar.gz.enc": first.read_bytes(),
    }
    for name, data in others.items():
        (usb / name).write_bytes(data)
    link = usb / "ppos-copy-20200103T000000000000Z-00000000.tar.gz.enc"
    link.symlink_to(first)

    with pytest.raises(ConflictError, match="3 oldest copies"):
        _change(copier, keep=2)
    assert copier.status()["keep"] is None
    _change(copier, keep=2, confirm_delete=True)
    assert len(_copies(usb)) == 4 + 3 + 1  # nothing goes before a newer copy is safe
    own = [p for p in _copies(usb) if p.name not in others and not p.is_symlink()]
    copier.run_now()
    left = [p for p in _copies(usb) if p.name not in others and not p.is_symlink()]
    assert len(left) == 2 and left[0] == own[-1] and copier.status()["copies"] == 2
    assert all((usb / name).read_bytes() == data for name, data in others.items())
    assert link.is_symlink()


def test_a_failed_copy_never_deletes_an_older_one(
    copier: BackupCopier, usb: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    _change(copier, keep=1, confirm_delete=True)
    before = _copies(usb)
    monkeypatch.setattr(backup_copy, "copy_is_good", lambda *_: False)
    copier.run_now()
    assert _copies(usb) == before and "read back" in copier.status()["problem"]
    monkeypatch.undo()
    copier.run_now()
    assert len(_copies(usb)) == 1 and _copies(usb) != before


@pytest.mark.parametrize("how", ["pages", "header", "missing", "empty"])
def test_a_damaged_database_is_not_copied_and_older_copies_stay(
    copier: BackupCopier, usb: Path, now: Now, settings: Settings, how: str
) -> None:
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    _change(copier, keep=1, confirm_delete=True)
    before, last = _copies(usb), copier.status()["last"]
    damage(settings.db_path, how)
    for _ in range(3):
        now.later(days=3)
        copier.run_now()
    st = copier.status()
    said = "The database on this computer is damaged, so no copy was made. Older copies were kept."
    assert st["problem"] == said and st["last"] == last and _copies(usb) == before
    assert "9 days old" in st["reminder"] and said in st["reminder"]


def test_copies_dated_in_the_future_do_not_fill_the_limit(
    copier: BackupCopier, usb: Path, now: Now
) -> None:
    copier.set_up(str(usb), WORDS)
    _change(copier, keep=2, confirm_delete=True)
    now.later(days=1000)  # a wrong clock
    copier.run_now()
    copier.run_now()
    future = _copies(usb)
    now.later(days=-1000)
    for _ in range(4):
        copier.run_now()
        now.later(days=1)
    left = _copies(usb)
    assert left[-2:] == future and len(left) == 4  # the two newest real ones, not only one
    now.later(days=1000)  # once their day has come they count like every other copy
    copier.run_now()
    assert len(_copies(usb)) == 2


def test_a_failure_while_the_clock_was_wrong_does_not_stop_the_copies(
    copier: BackupCopier, usb: Path, now: Now, tmp_path: Path
) -> None:
    copier.set_up(str(usb), WORDS)
    away = usb.rename(tmp_path / "away")
    now.later(days=1000)
    copier.run_now()
    away.rename(usb)
    now.later(days=-1000)
    copier.tick()
    _wait(lambda: not copier.status()["running"])
    assert len(_copies(usb)) == 1
    usb.rename(away)
    now.later(days=2)
    copier.run_now()
    away.rename(usb)
    copier.tick()  # a normal pause is still kept
    assert not copier.status()["running"] and len(_copies(usb)) == 1


# ------------------------------------------------------------------ things that go wrong
def test_a_change_during_a_set_up_leaves_no_keys_in_a_backup(
    copier: BackupCopier, usb: Path, settings: Settings
) -> None:
    copier.set_up(str(usb), WORDS)
    copier.run_now()
    config = settings.local_data_dir / "config"
    for name in ("backup-copy.json", "backup-copy-state.json"):  # killed just before the rename
        shutil.copy(config / name, config / f"{name}.tmp")
    with tarfile.open(create_backup(settings).path) as tar:
        assert not [n for n in tar.getnames() if "backup-copy" in n]


def test_a_restore_while_the_state_is_saved_does_not_fail_the_copy(
    settings: Settings, container: Container, usb: Path, now: Now
) -> None:
    busy = False

    @contextmanager
    def hold() -> Iterator[None]:
        if busy:
            raise ConflictError("a restore is running")
        yield

    copier = BackupCopier(settings, hold, now)
    copier.set_up(str(usb), WORDS)
    busy = True
    copier._save_state({"problem": "x"})  # said in the log only; the next run writes it again
    busy = False
    copier.run_now()
    assert copier.status()["last"]


def test_only_one_step_that_takes_very_long_is_called_out(
    copier: BackupCopier, usb: Path, now: Now, monkeypatch: pytest.MonkeyPatch
) -> None:
    copier.set_up(str(usb), WORDS)
    said: list[object] = []

    def slowly(step: str) -> None:
        now.later(minutes=20 if step in ("archive", "created", "written") else 0)
        said.append(copier.status()["problem"])
        if step == "created":
            now.later(minutes=20)
            said.append(copier.status()["problem"])

    monkeypatch.setattr(backup_copy, "_checkpoint", slowly)
    copier.start()
    _wait(lambda: not copier.status()["running"])
    assert len(said) == 7 and [bool(x) for x in said].count(True) == 1
    assert "One step of the copy" in str(said[2])


def test_a_command_beside_the_running_app_leaves_its_unfinished_work_alone(
    container: Container, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PPOS_LOCAL_DATA_DIR", str(settings.local_data_dir))
    root = settings.local_data_dir
    scratch = root.parent / f".{root.name}.tmp-copy-1"
    scratch.mkdir()
    partial = settings.backups_dir / "ppos-20261124T090000000000Z-app.tar.gz.partial"
    partial.write_bytes(b"half")
    journal = root.parent / f".{root.name}.restore-journal.json"
    server = root / "config" / "server.json"

    def there() -> bool:
        assert cli.main(["migrate", "status"]) == 0
        return scratch.exists() and partial.exists()

    listen = "import socket; s = socket.create_server(('127.0.0.1', 0)); "
    app = subprocess.Popen(
        [sys.executable, "-c", listen + "print(s.getsockname()[1], flush=True); input()"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    )
    assert app.stdout is not None
    at = {"host": "0.0.0.0", "port": int(app.stdout.readline()), "pid": app.pid}
    try:
        server.write_text(json.dumps(at))
        assert there()
        # in the middle of a restore the data folder (and server.json in it) is not in its place
        server.unlink()
        moves = {"version": 2, "phase": "staged", "root": str(root), "new": str(scratch),
                 "aside": str(root.parent / "aside"), "pid": app.pid}  # fmt: skip
        journal.write_text(json.dumps(moves))
        assert there() and journal.exists()
        server.write_text(json.dumps(at))
        create_app(settings)  # a second server on the same data
        assert scratch.exists() and partial.exists() and journal.exists()
        # after a crash, another program can have the number of the process: its port is silent
        journal.unlink()
        server.write_text(json.dumps({**at, "port": 1}))
        assert not there()
        scratch.mkdir()
        journal.write_text(json.dumps(moves))
    finally:
        app.communicate(b"\n")
    assert not there() and not journal.exists() and not partial.exists()  # after a crash: cleaned


@pytest.fixture
def at_step(monkeypatch: pytest.MonkeyPatch) -> Iterator[Callable[[str, Exception], None]]:
    def arrange(step: str, error: Exception) -> None:
        def fail(at: str) -> None:
            if at == step:
                raise error

        monkeypatch.setattr(backup_copy, "_checkpoint", fail)

    yield arrange


@pytest.mark.parametrize("step", ["created", "written", "verified"])
@pytest.mark.parametrize(
    ("code", "said"),
    [
        (errno.ENOSPC, "not enough space"),
        (errno.EIO, "stopped answering"),
        (errno.EROFS, "not allowed"),
        (errno.EFBIG, "too big"),
    ],
)
def test_a_target_that_fails_midway_leaves_nothing_behind(
    copier: BackupCopier,
    usb: Path,
    at_step: Callable[[str, Exception], None],
    step: str,
    code: int,
    said: str,
) -> None:
    copier.set_up(str(usb), WORDS)
    at_step(step, OSError(code, os.strerror(code)))
    copier.run_now()
    st = copier.status()
    assert said in st["problem"] and st["last"] is None
    assert [p.suffix for p in usb.iterdir()] == [".txt"]


def test_a_full_target_is_said_before_anything_is_written(
    copier: BackupCopier, usb: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    copier.set_up(str(usb), WORDS)
    usage = shutil.disk_usage(usb)
    monkeypatch.setattr(shutil, "disk_usage", lambda _: type(usage)(100, 99, 1))
    copier.run_now()
    said = copier.status()["problem"]
    assert "not enough space" in said and len(list(usb.iterdir())) == 1
    # a limit only works after the next good copy, so it cannot help here
    assert "how many copies to keep" not in said and "Delete old copies in the folder" in said


def test_damage_on_the_way_to_the_disk_is_found_when_the_copy_is_read_back(
    copier: BackupCopier, usb: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    copier.set_up(str(usb), WORDS)

    def damage(step: str) -> None:
        if step == "written":
            (partial,) = usb.glob("*.partial")
            blob = bytearray(partial.read_bytes())
            blob[len(blob) // 2] ^= 1
            partial.write_bytes(blob)

    monkeypatch.setattr(backup_copy, "_checkpoint", damage)
    copier.run_now()
    assert "read back" in copier.status()["problem"] and not _copies(usb)
    assert not list(usb.glob("*.partial"))


def test_an_existing_file_is_never_replaced(
    copier: BackupCopier, usb: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    a, b = tmp_path / "a", tmp_path / "b"
    for links in (True, False):
        a.write_text("new")
        b.write_text("precious")
        if not links:

            def no_links(*_: object) -> None:
                raise OSError(errno.EPERM, "no hard links here (FAT)")

            monkeypatch.setattr(os, "link", no_links)
        with pytest.raises(BackupError, match="already there"):
            backup_copy._publish(a, b)
        assert b.read_text() == "precious" and a.exists()
    copier.set_up(str(usb), WORDS)
    copier.run_now()  # and without hard links a copy works too
    assert len(_copies(usb)) == 1 and copier.status()["problem"] is None


STEPS = ("archive", "created", "written", "verified", "published", "recorded")


@pytest.mark.skipif(os.name != "posix", reason="kills the process with SIGKILL")
@pytest.mark.parametrize("step", STEPS)
def test_killed_at_any_step_only_whole_copies_have_a_final_name(
    container: Container,
    settings: Settings,
    copier: BackupCopier,
    usb: Path,
    tmp_path: Path,
    step: str,
) -> None:
    copier.set_up(str(usb), WORDS)
    child = textwrap.dedent(
        f"""
        import os, signal
        from ppos.infrastructure import backup_copy
        from ppos.infrastructure.config import Settings
        def stop(step):
            if step == {step!r}:
                os.kill(os.getpid(), signal.SIGKILL)
        backup_copy._checkpoint = stop
        backup_copy.BackupCopier(Settings()).run_now()
        """
    )
    env = {
        **os.environ,
        "PPOS_LOCAL_DATA_DIR": str(settings.local_data_dir),
        "PYTHONPATH": str(REPO_ROOT / "packages"),
    }
    done = subprocess.run([sys.executable, "-c", child], env=env, capture_output=True, timeout=60)
    assert done.returncode == -signal.SIGKILL, done.stderr.decode()
    for copy in _copies(usb):
        decrypt_file(copy, tmp_path / "o", WORDS)
    assert len(_copies(usb)) == (step in ("published", "recorded"))
    assert bool(copier.status()["last"]) is (step == "recorded")
    copier.run_now()
    assert not list(usb.glob("*.partial"))  # the crash's unfinished file is gone
    assert copier.status()["problem"] is None
    for copy in _copies(usb):
        decrypt_file(copy, tmp_path / "o", WORDS)


@pytest.mark.skipif(os.name != "posix", reason="process numbers")
@pytest.mark.parametrize("end", ["sys.exit(0)", "os.kill(os.getpid(), signal.SIGKILL)"])
def test_a_restart_during_a_copy_that_hangs_leaves_nothing_readable(
    container: Container, settings: Settings, clock: FixedClock, copier: BackupCopier, usb: Path,
    end: str,
) -> None:  # fmt: skip
    copier.set_up(str(usb), WORDS)
    child = textwrap.dedent(
        f"""
        import os, signal, sys, threading
        from ppos.infrastructure import backup_copy
        from ppos.infrastructure.config import Settings
        hangs = threading.Event()
        def stop(step):
            if step == "created":
                hangs.set()
                threading.Event().wait()
        backup_copy._checkpoint = stop
        backup_copy.BackupCopier(Settings()).start()
        assert hangs.wait(30)
        {end}
        """
    )
    env = {
        **os.environ,
        "PPOS_LOCAL_DATA_DIR": str(settings.local_data_dir),
        "PYTHONPATH": str(REPO_ROOT / "packages"),
    }
    done = subprocess.run([sys.executable, "-c", child], env=env, capture_output=True, timeout=60)
    assert done.returncode in (0, -signal.SIGKILL), done.stderr.decode()

    def readable() -> list[Path]:
        return [
            p
            for d in settings.local_data_dir.parent.glob(f".{settings.local_data_dir.name}.tmp-*")
            for p in d.rglob("*")
            if p.is_file()
        ]

    left = readable()
    assert left  # the unencrypted archive of that run
    with _client(settings, clock) as client:  # the next start
        assert not [p for p in left if p.exists()]
        client.get("/api/backup/copy")  # an open page: the copy starts by itself
        _wait(lambda: bool(_copies(usb)))
        _wait(lambda: not client.get("/api/backup/copy").json()["running"])
    assert not readable()
    assert len(_copies(usb)) == 1 and not list(usb.glob("*.partial"))


# ------------------------------------------------------------------ in the app
def test_the_app_works_while_the_target_hangs(
    settings: Settings, clock: FixedClock, usb: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = threading.Event()

    def hang(step: str) -> None:
        if step == "created":
            release.wait(30)

    monkeypatch.setattr(backup_copy, "_checkpoint", hang)
    with _client(settings, clock) as client:
        r = client.post("/api/backup/copy", json={"folder": str(usb), "passphrase": WORDS})
        assert r.status_code == 201 and r.json()["running"] is True
        assert WORDS not in r.text and "origin" not in r.text
        _wait(lambda: bool(list(usb.glob("*.partial"))))
        begin = time.monotonic()
        assert client.get("/api/health").json()["status"] == "ok"
        assert client.post("/api/notes", json={"title": "still works"}).status_code == 201
        assert client.post("/api/backup/copy/run").status_code == 202
        # and a restore does not have to wait for the folder either
        name = client.post("/api/backup", json={}).json()["created"]
        r = client.post("/api/backup/restore", json={"name": name, "confirm": True})
        assert r.status_code == 200, r.text
        assert time.monotonic() - begin < 15
        release.set()
        _wait(lambda: not client.get("/api/backup/copy").json()["running"])
        st = client.get("/api/backup/copy").json()
        assert st["last"] and st["copies"] == 1 and st["problem"] is None


def test_the_copy_waits_for_a_running_restore(settings: Settings, clock: FixedClock) -> None:
    app = create_app(settings, clock)
    hold = app.state.workspace.copier._hold
    entered = threading.Event()

    def read() -> None:
        with hold():
            entered.set()

    with app.state.maintenance.exclusive():
        thread = threading.Thread(target=read)
        thread.start()
        assert not entered.wait(0.2)
    thread.join(5)
    assert entered.is_set()


def test_copy_api(settings: Settings, clock: FixedClock, usb: Path) -> None:
    with _client(settings, clock) as client:
        url = "/api/backup/copy"
        assert client.get(url).json()["configured"] is False
        assert client.get("/api/health").json()["copy_reminder"] is None
        r = client.post(url, json={"folder": str(usb), "passphrase": "short"})
        assert r.status_code == 400 and "12 characters" in r.json()["detail"]
        r = client.post(url, json={"folder": "/no/such/place", "passphrase": WORDS})
        assert r.status_code == 422 and "does not exist" in r.json()["detail"]
        client.post(url, json={"folder": str(usb), "passphrase": WORDS})
        _wait(lambda: client.get(url).json()["copies"] == 1)
        change = {"enabled": True, "folder": str(usb), "keep": 1, "remind_days": 3}
        assert client.put(url, json=change).status_code == 409
        r = client.put(url, json={**change, "confirm_delete": True})
        assert (r.json()["keep"], r.json()["remind_days"]) == (1, 3)
        assert client.put(url, json={**change, "keep": 0}).status_code == 422
        assert client.post(f"{url}/check", json={"passphrase": WORDS}).json() == {"opens": True}
        assert client.post(f"{url}/check", json={"passphrase": "no"}).json() == {"opens": False}
        r = client.put(url, json={**change, "enabled": False, "keep": None})
        assert r.json()["enabled"] is False and r.json()["last"]
        assert client.post(f"{url}/run").status_code == 422
