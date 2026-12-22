"""Vault file and service. All entries are made up.

Most tests use a quick stand-in for age (really encrypted, same header); the ones marked "real age"
at the end run the library in its child process and take a few seconds each.
"""

from __future__ import annotations

import hashlib
import logging
import os
import shutil
import subprocess
import sys
import tarfile
import threading
from collections.abc import Iterator
from contextlib import suppress
from pathlib import Path

import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from ppos.application.ports import VaultFile
from ppos.application.secrets_vault import FREE_ATTEMPTS, SecretsVaultService
from ppos.domain import secrets_vault as v
from ppos.infrastructure import age_cipher, age_worker, backup, vault_store
from ppos.infrastructure.age_cipher import AgeCipher, work_factor
from ppos.infrastructure.config import Settings, ensure_data_dir
from ppos.infrastructure.vault_store import VaultStore
from ppos.shared.clock import FixedClock
from ppos.shared.errors import (
    ConflictError,
    LockedError,
    NotFoundError,
    TooManyAttemptsError,
    ValidationError,
)

PASS = "maple-orbit-canyon-violin-tundra-spoon"
OTHER = "ladder-pigment-wharf-cobalt-raisin-dune"
MARK = "MARKER-51d9"
POSIX = os.name == "posix"
HEAD = b"age-encryption.org/v1\n-> scrypt " + b"A" * 22 + b" 18\n" + b"A" * 43 + b"\n--- "
HEAD += b"A" * 43 + b"\n"


class QuickCipher:
    """Real encryption with a cheap key, behind the header of an age file."""

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.gate: threading.Event | None = None  # hold an operation until the test lets it go
        self.entered = threading.Event()

    def _wait(self, op: str) -> None:
        self.calls.append(op)
        self.entered.set()
        if self.gate is not None:
            assert self.gate.wait(10)

    def work_factor(self, blob: bytes) -> int | None:
        return work_factor(blob)

    def encrypt(self, data: bytes, passphrase: bytes, *, verify: bool = False) -> bytes:
        self._wait("verified" if verify else "encrypt")
        nonce = os.urandom(12)
        key = hashlib.sha256(passphrase).digest()
        return HEAD + nonce + AESGCM(key).encrypt(nonce, data, None)

    def decrypt(self, blob: bytes, passphrase: bytes) -> bytes:
        self._wait("decrypt")
        if work_factor(blob) is None:
            raise v.VaultFileError("damaged")
        body = blob[len(HEAD) :]
        with suppress(InvalidTag, ValueError):
            return AESGCM(hashlib.sha256(passphrase).digest()).decrypt(body[:12], body[12:], None)
        raise v.WrongPassphraseError("wrong")


class Time:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


class Rig:
    def __init__(self, root: Path, clock: FixedClock) -> None:
        self.root, self.clock = root, clock
        self.time, self.cipher = Time(), QuickCipher()
        self.vault = self.another()
        self.file = root / "vault" / "vault.age"
        self.kept = root / "vault" / "versions"

    def another(self) -> SecretsVaultService:
        """A second running copy of the app on the same data folder."""
        return SecretsVaultService(
            VaultStore(self.root), self.cipher, self.clock, self.time, watch=False
        )

    def titles(self) -> list[str]:
        return sorted(e.title for e in self.vault.entries())


@pytest.fixture
def rig(tmp_path: Path, clock: FixedClock) -> Rig:
    r = Rig(tmp_path / "data", clock)
    r.vault.create(PASS)
    return r


def login(title: str = "Shop", secret: str = "pw") -> v.Content:
    return v.Content(title=title, username="sam", secret=secret)


def add(vault: SecretsVaultService, entry_id: str, title: str = "Shop") -> None:
    vault.add(entry_id, v.EntryKind.LOGIN, login(title))


# ------------------------------------------------------------------ everyday use
def test_create_change_lock_and_open_again(rig: Rig) -> None:
    rig.vault.add("e1", v.EntryKind.LOGIN, login(secret="old"))
    detail = rig.vault.update("e1", 1, v.Changes(secret="new"))
    assert detail.summary.revision == 2
    rig.vault.lock()
    for call in (rig.vault.entries, lambda: rig.vault.entry("e1"), lambda: add(rig.vault, "e2")):
        with pytest.raises(LockedError):
            call()
    rig.vault.unlock(PASS)
    assert rig.vault.reveal("e1", "secret") == "new"
    assert rig.vault.reveal("e1", "secret", 1) == "old"
    rig.vault.delete("e1", 2)
    assert rig.vault.entries() == [] and len(rig.vault.entries(deleted=True)) == 1
    rig.vault.restore("e1")
    rig.vault.delete("e1", 4)
    rig.vault.delete_forever("e1", 5)
    assert rig.vault.entries(deleted=True) == []


def test_status_tells_only_what_it_should(rig: Rig, tmp_path: Path, clock: FixedClock) -> None:
    empty = Rig(tmp_path / "none", clock).vault.status()
    assert (empty.exists, empty.unlocked, empty.versions_only) == (False, False, False)
    st = rig.vault.status()
    assert (st.exists, st.unlocked, st.seconds_left, st.work_factor) == (True, True, 300, 18)
    rig.vault.lock()
    st = rig.vault.status()
    assert (st.exists, st.unlocked, st.idle_minutes, st.revision) == (True, False, None, None)


def test_an_existing_vault_is_never_replaced_by_a_new_one(rig: Rig) -> None:
    before = rig.file.read_bytes()
    with pytest.raises(ConflictError):
        rig.vault.create(OTHER)
    assert rig.file.read_bytes() == before
    rig.file.unlink()  # lost: the versions are still there
    assert rig.vault.status().versions_only
    with pytest.raises(ConflictError, match="previous versions"):
        rig.vault.create(OTHER)
    with pytest.raises(v.VaultFileError, match="missing"):
        add(rig.vault, "e1")
    with pytest.raises(v.VaultFileError, match="previous version"):
        rig.vault.unlock(PASS)
    rig.vault.open_version(rig.vault.versions()[0].name)
    rig.vault.unlock(PASS)


# ------------------------------------------------------------------- passphrase
def test_wrong_passphrases_are_slowed_down_also_for_the_right_one(rig: Rig) -> None:
    rig.vault.lock()
    for _ in range(FREE_ATTEMPTS):
        with pytest.raises(v.WrongPassphraseError) as caught:
            rig.vault.unlock(OTHER)
        assert OTHER not in str(caught.value) and "damaged" not in str(caught.value)
    tried = len(rig.cipher.calls)
    for text in (OTHER, PASS):
        with pytest.raises(TooManyAttemptsError):
            rig.vault.unlock(text)
    with pytest.raises(TooManyAttemptsError):
        rig.vault.change_passphrase(PASS, OTHER)
    assert len(rig.cipher.calls) == tried  # refused before any work
    rig.time.t += 2.1
    with pytest.raises(v.WrongPassphraseError):
        rig.vault.unlock(OTHER)
    rig.time.t += 2.1
    with pytest.raises(TooManyAttemptsError):  # the wait grew to 4 s
        rig.vault.unlock(PASS)
    rig.time.t += 2
    rig.vault.unlock(PASS)
    with pytest.raises(v.WrongPassphraseError):  # counting starts again
        rig.vault.unlock(OTHER)
    rig.vault.unlock(PASS)


def test_only_one_attempt_runs_at_a_time(rig: Rig) -> None:
    rig.vault.lock()
    rig.cipher.gate = threading.Event()
    rig.cipher.entered.clear()
    first = threading.Thread(target=rig.vault.unlock, args=(PASS,))
    first.start()
    assert rig.cipher.entered.wait(5)
    with pytest.raises(TooManyAttemptsError, match="busy"):
        rig.vault.unlock(PASS)
    rig.cipher.gate.set()
    first.join()
    assert rig.vault.status().unlocked


def test_changing_the_passphrase(rig: Rig) -> None:
    add(rig.vault, "e1")
    with pytest.raises(v.WrongPassphraseError):
        rig.vault.change_passphrase("not the passphrase at all", OTHER)
    with pytest.raises(ValidationError):
        rig.vault.change_passphrase(PASS, "short")
    rig.vault.change_passphrase(PASS, OTHER)
    assert rig.cipher.calls[-1] == "verified"  # opened again before it replaced the file
    add(rig.vault, "e2")
    rig.vault.lock()
    with pytest.raises(v.WrongPassphraseError):
        rig.vault.unlock(PASS)
    rig.vault.unlock(OTHER)
    assert len(rig.vault.entries()) == 2


# -------------------------------------------------------------------- idle lock
def test_idle_lock_counts_use_but_not_status(rig: Rig) -> None:
    rig.vault.set_idle_minutes(1)
    rig.time.t += 59
    rig.vault.entries()
    rig.time.t += 59
    assert rig.vault.status().unlocked
    rig.time.t += 1
    assert not rig.vault.status().unlocked
    with pytest.raises(LockedError):
        rig.vault.entries()
    rig.vault.unlock(PASS)
    assert rig.vault.status().idle_minutes == 1
    with pytest.raises(ValidationError):
        rig.vault.set_idle_minutes(7)


def test_the_data_leaves_memory_without_a_request(
    tmp_path: Path, clock: FixedClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ppos.application import secrets_vault as app

    monkeypatch.setattr(app, "TICK", 0.02)
    now = Time()
    vault = SecretsVaultService(VaultStore(tmp_path / "d"), QuickCipher(), clock, now)
    vault.create(PASS)
    session = vault._session
    assert session is not None and bytes(session.passphrase) == PASS.encode()
    now.t += 301
    for _ in range(200):
        if vault._session is None:
            break
        threading.Event().wait(0.02)
    assert vault._session is None
    assert set(session.passphrase) == {0}


def test_lock_now_during_a_save_or_an_unlock(rig: Rig) -> None:
    rig.cipher.gate = threading.Event()
    rig.cipher.entered.clear()
    saving = threading.Thread(target=add, args=(rig.vault, "e1"))
    saving.start()
    assert rig.cipher.entered.wait(5)
    assert rig.vault.entries() == []  # reading does not wait for the save
    rig.vault.lock()
    rig.cipher.gate.set()
    saving.join()
    assert not rig.vault.status().unlocked  # the save did not bring the data back

    rig.cipher.gate = threading.Event()
    rig.cipher.entered.clear()
    errors: list[Exception] = []

    def unlock() -> None:
        try:
            rig.vault.unlock(PASS)
        except LockedError as exc:
            errors.append(exc)

    opening = threading.Thread(target=unlock)
    opening.start()
    assert rig.cipher.entered.wait(5)
    rig.vault.lock()
    rig.cipher.gate.set()
    opening.join()
    assert len(errors) == 1 and not rig.vault.status().unlocked
    rig.vault.unlock(PASS)
    assert rig.titles() == ["Shop"]  # and what was being saved is there


# ------------------------------------------------------------ concurrent writers
def test_two_windows_add_and_edit_at_once(rig: Rig) -> None:
    add(rig.vault, "shared")
    results: list[str] = []

    def window(n: int) -> None:
        for i in range(5):
            add(rig.vault, f"w{n}i{i}", f"w{n}i{i}")
        try:
            rig.vault.update("shared", 1, v.Changes(secret=f"from {n}"))
            results.append("saved")
        except v.VaultConflictError:
            results.append("conflict")

    threads = [threading.Thread(target=window, args=(n,)) for n in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["conflict"] * 3 + ["saved"]
    rig.vault.lock()
    rig.vault.unlock(PASS)
    assert len(rig.vault.entries()) == 21


def test_two_running_copies_do_not_lose_each_others_entries(rig: Rig) -> None:
    second = rig.another()
    second.unlock(PASS)
    errors: list[Exception] = []

    def work(vault: SecretsVaultService, name: str) -> None:
        try:
            for i in range(8):
                add(vault, f"{name}{i}", f"{name}{i}")
        except Exception as exc:
            errors.append(exc)

    threads = [threading.Thread(target=work, args=a) for a in ((rig.vault, "a"), (second, "b"))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    fresh = rig.another()
    fresh.unlock(PASS)
    assert len(fresh.entries()) == 16


def test_a_passphrase_changed_in_the_other_copy_locks_this_one(rig: Rig) -> None:
    second = rig.another()
    second.unlock(PASS)
    rig.vault.change_passphrase(PASS, OTHER)
    before = rig.file.read_bytes()
    with pytest.raises(LockedError, match="another passphrase"):
        add(second, "e1")
    assert not second.status().unlocked and rig.file.read_bytes() == before


def test_an_older_file_put_in_place_is_never_built_upon_silently(rig: Rig) -> None:
    add(rig.vault, "e1", "first")
    older = rig.file.read_bytes()
    add(rig.vault, "e2", "second")
    newest = rig.file.read_bytes()
    rig.file.write_bytes(older)  # a restored backup, or another branch
    with pytest.raises(LockedError, match="previous versions"):
        add(rig.vault, "e3", "third")
    assert rig.file.read_bytes() == older
    rig.vault.unlock(PASS)
    assert rig.titles() == ["first"]
    names = [x.name for x in rig.vault.versions() if (rig.kept / x.name).read_bytes() == newest]
    rig.vault.open_version(names[0])
    rig.vault.unlock(PASS)
    assert rig.titles() == ["first", "second"]


def test_changing_the_passphrase_does_not_adopt_a_replaced_file(rig: Rig) -> None:
    older = rig.file.read_bytes()
    add(rig.vault, "e1")
    rig.file.write_bytes(older)
    with pytest.raises(LockedError, match="replaced"):
        rig.vault.change_passphrase(PASS, OTHER)
    assert rig.file.read_bytes() == older


@pytest.mark.skipif(not POSIX, reason="flock")
def test_another_process_holding_the_lock_is_waited_for_then_reported(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    code = (
        "import fcntl,sys;f=open(sys.argv[1],'r+');fcntl.flock(f,fcntl.LOCK_EX);"
        "print('held',flush=True);sys.stdin.read()"
    )
    other = subprocess.Popen(
        [sys.executable, "-c", code, str(rig.root / "vault" / ".lock")],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
    )  # fmt: skip
    assert other.stdout is not None and other.stdin is not None
    other.stdout.readline()
    monkeypatch.setattr(vault_store, "LOCK_WAIT", 0.2)
    with pytest.raises(ConflictError, match="another copy"):
        add(rig.vault, "e1")
    other.stdin.close()
    other.wait(10)
    other.stdout.close()
    add(rig.vault, "e1")


# --------------------------------------------------------- crashes and full disks
class Crash(BaseException):
    """Like the power going off: nothing in the code may tidy up after it."""


STEPS = ["written vault-", "version kept", "written vault.age"]


@pytest.mark.parametrize("step", STEPS)
def test_a_crash_leaves_a_complete_old_file(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    add(rig.vault, "e1", "first")
    before = rig.file.read_bytes()

    def crash(at: str) -> None:
        if at.startswith(step):
            raise Crash

    monkeypatch.setattr(vault_store, "_checkpoint", crash)
    with pytest.raises(Crash):
        add(rig.vault, "e2", "second")
    monkeypatch.undo()
    assert rig.file.read_bytes() == before
    after = rig.another()  # started again
    after.unlock(PASS)
    assert [e.title for e in after.entries()] == ["first"]
    if step != STEPS[0]:  # the change that was never confirmed can still be found
        after.open_version(after.versions()[0].name)
        after.unlock(PASS)
        assert len(after.entries()) == 2
    after.add("e3", v.EntryKind.NOTE, v.Content(title="third", notes="n"))
    assert not list((rig.root / "vault").rglob(".tmp-*"))  # tidied by the next save
    assert all(x.intact for x in after.versions())


def test_a_full_disk_changes_nothing(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    add(rig.vault, "e1", "first")
    before = rig.file.read_bytes()

    def full(_fd: int) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(os, "fsync", full)
    with pytest.raises(v.VaultFileError, match="disk space"):
        add(rig.vault, "e2", "second")
    monkeypatch.undo()
    assert rig.file.read_bytes() == before and rig.titles() == ["first"]
    assert not list((rig.root / "vault").rglob(".tmp-*"))
    add(rig.vault, "e2", "second")


# --------------------------------------------------------------- the files on disk
@pytest.mark.skipif(not POSIX, reason="Unix permission bits")
def test_only_the_owner_can_read_the_files(rig: Rig) -> None:
    old = os.umask(0)
    try:
        add(rig.vault, "e1")
    finally:
        os.umask(old)
    folder = rig.root / "vault"
    assert folder.stat().st_mode & 0o777 == rig.kept.stat().st_mode & 0o777 == 0o700
    files = [p for p in folder.rglob("*") if p.is_file()]
    assert len(files) == 4  # the vault, its lock file, two versions
    assert {p.stat().st_mode & 0o777 for p in files} == {0o600}


@pytest.mark.skipif(not POSIX, reason="symbolic links")
def test_a_link_in_place_of_the_file_is_refused(rig: Rig, tmp_path: Path) -> None:
    target = tmp_path / "elsewhere.age"
    rig.file.rename(target)
    rig.file.symlink_to(target)
    with pytest.raises(v.VaultFileError, match="link"):
        add(rig.vault, "e1")


def test_the_store_refuses_anything_that_is_not_encrypted(rig: Rig) -> None:
    store = VaultStore(rig.root)
    file = store.read()
    assert isinstance(file, VaultFile)
    armored = b"-----BEGIN AGE ENCRYPTED FILE-----\n"
    x25519 = b"age-encryption.org/v1\n-> X25519 " + b"A" * 43 + b"\n" + b"A" * 43 + b"\n--- "
    for blob in (b"", b"{}", armored, x25519, HEAD.replace(b" 18", b" 018")):
        with pytest.raises(v.VaultFileError, match="not encrypted"):
            store.write(blob, file.digest)
    with pytest.raises(ConflictError):
        store.write(HEAD + b"x", "0" * 64)
    assert store.read() == file


def test_every_state_is_kept_and_damage_is_seen_without_the_passphrase(rig: Rig) -> None:
    for i in range(5):
        add(rig.vault, f"e{i}")
    versions = rig.vault.versions()
    assert len(versions) == 6 and all(x.intact and x.saved_here for x in versions)
    assert (rig.kept / versions[0].name).read_bytes() == rig.file.read_bytes()
    hurt = rig.kept / versions[2].name
    hurt.write_bytes(hurt.read_bytes()[:-1])
    assert [x.intact for x in rig.vault.versions()] == [True, True, False, True, True, True]
    with pytest.raises(v.VaultFileError, match="damaged"):
        rig.vault.open_version(versions[2].name)
    for name in ("../vault.age", "vault.age", "/etc/hostname", ""):
        with pytest.raises(NotFoundError):
            rig.vault.open_version(name)


def test_a_damaged_file_is_kept_aside_and_the_way_back_works(rig: Rig) -> None:
    add(rig.vault, "e1", "first")
    good = rig.file.read_bytes()
    hurt = good[:-20]
    rig.file.write_bytes(hurt)
    rig.vault.lock()
    for _ in range(2):  # same answer on the second try
        with pytest.raises(v.WrongPassphraseError, match="previous version"):
            rig.vault.unlock(PASS)
        assert rig.file.read_bytes() == hurt  # not touched
    rig.vault.open_version(next(x.name for x in rig.vault.versions()))
    rig.vault.unlock(PASS)
    assert rig.titles() == ["first"]
    aside = [x for x in rig.vault.versions() if not x.saved_here]
    assert len(aside) == 1 and (rig.kept / aside[0].name).read_bytes() == hurt


# ------------------------------------------------------------------------- backup
def test_the_vault_is_in_backups_only_encrypted_and_comes_back(tmp_path: Path) -> None:
    settings = Settings(local_data_dir=tmp_path / "data")
    root = ensure_data_dir(settings)
    clock = FixedClock(v.datetime.now().astimezone())
    vault = SecretsVaultService(VaultStore(root), QuickCipher(), clock, watch=False)
    vault.create(PASS)
    vault.add("e1", v.EntryKind.LOGIN, login(MARK, MARK))
    (root / "vault" / ".tmp-0123456789abcdef").write_bytes(b"left by a crash")
    archive = backup.create_backup(settings).path
    with tarfile.open(archive) as tar:
        names = [n for n in tar.getnames() if n.startswith("vault")]
        for member in tar.getmembers():
            fh = tar.extractfile(member)
            assert fh is not None and MARK.encode() not in fh.read()
    assert sorted(names)[0] == "vault/vault.age" and len(names) == 3
    fresh = Settings(local_data_dir=tmp_path / "new")
    backup.restore_backup(fresh, archive)
    again = SecretsVaultService(VaultStore(tmp_path / "new"), QuickCipher(), clock, watch=False)
    again.unlock(PASS)
    assert again.reveal("e1", "secret") == MARK


def test_a_save_during_a_backup_does_not_spoil_it(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(local_data_dir=rig.root)
    ensure_data_dir(settings)
    real, done = backup._sha256, []

    def slow(path: Path) -> str:
        digest = real(path)
        if not done:
            done.append(1)
            add(rig.vault, "e1")  # the vault changes right after its checksum was taken
        return digest

    monkeypatch.setattr(backup, "_sha256", slow)
    archive = backup.create_backup(settings).path
    monkeypatch.undo()
    assert done
    backup.restore_backup(Settings(local_data_dir=rig.root.parent / "back"), archive)


# ---------------------------------------------------------------------- real age
@pytest.fixture(scope="module")
def sealed() -> bytes:
    pytest.importorskip("pyrage")
    return AgeCipher().encrypt(b"hello " + MARK.encode(), PASS.encode(), verify=True)


def test_real_age_whole_life_leaves_no_plaintext_anywhere(
    tmp_path: Path,
    clock: FixedClock,
    caplog: pytest.LogCaptureFixture,
    capfd: pytest.CaptureFixture[str],
) -> None:
    pytest.importorskip("pyrage")
    caplog.set_level(logging.DEBUG)
    root = tmp_path / "data"
    vault = SecretsVaultService(VaultStore(root), AgeCipher(), clock)
    phrase = f"{MARK} is my passphrase"
    vault.create(phrase)
    fields = (v.CustomField("f1", MARK, MARK),)
    vault.add("e1", v.EntryKind.LOGIN, v.Content(MARK, MARK, MARK, MARK, MARK, fields))
    vault.lock()
    with pytest.raises(v.WrongPassphraseError):
        vault.unlock(MARK + " is not it at all")
    vault.unlock(phrase)
    assert vault.reveal("e1", "field:f1") == MARK
    vault.lock()
    found = [p for p in root.rglob("*") if p.is_file()]
    assert len(found) == 4
    for p in found:
        raw = p.read_bytes()
        assert MARK.encode() not in raw and MARK not in str(p)
        assert b"username" not in raw and b"ppos-vault" not in raw
    out = capfd.readouterr()
    assert MARK not in caplog.text and MARK not in out.out + out.err


def test_real_age_opens_with_the_right_passphrase_only(sealed: bytes) -> None:
    cipher = AgeCipher()
    assert (work_factor(sealed) or 0) >= age_cipher.MIN_WORK
    assert cipher.decrypt(sealed, PASS.encode()) == b"hello " + MARK.encode()
    with pytest.raises(v.WrongPassphraseError) as caught:
        cipher.decrypt(sealed, OTHER.encode())
    assert caught.value.__context__ is None


def damaged(sealed: bytes) -> Iterator[tuple[str, bytes]]:
    body = sealed.index(b"\n--- ") + 49
    yield "empty", b""
    yield "half a header", sealed[:60]
    yield "header only", sealed[:body]
    yield "cut off", sealed[:-1]
    yield "longer", sealed + b"x"
    yield "changed byte", sealed[:-5] + bytes([sealed[-5] ^ 1]) + sealed[-4:]
    yield "changed checksum of the header", sealed[: body - 10] + b"AAAA" + sealed[body - 6 :]
    yield "too costly", sealed.replace(b" %d\n" % (work_factor(sealed) or 0), b" 30\n", 1)


def test_real_age_refuses_every_damaged_file(sealed: bytes) -> None:
    cipher = AgeCipher()
    for what, blob in damaged(sealed):
        with pytest.raises((v.VaultFileError, v.WrongPassphraseError)) as caught:
            cipher.decrypt(blob, PASS.encode())
        assert isinstance(caught.value, v.VaultFileError), what
        assert MARK not in str(caught.value)


def test_the_cost_is_checked_and_tried_again(monkeypatch: pytest.MonkeyPatch) -> None:
    works = iter([12, 16, 15])
    cipher = AgeCipher()
    monkeypatch.setattr(
        cipher, "_run", lambda *_: (0, HEAD.replace(b" 18", b" %d" % next(works)) + b"x")
    )
    assert work_factor(cipher.encrypt(b"", b"")) == 16  # the strongest of three
    monkeypatch.setattr(cipher, "_run", lambda *_: (0, HEAD.replace(b" 18", b" 14") + b"x"))
    with pytest.raises(v.VaultFileError, match="too busy"):
        cipher.encrypt(b"", b"")
    answers = iter([(age_worker.TOO_COSTLY, b""), (0, b"ok")])
    monkeypatch.setattr(cipher, "_run", lambda *_: next(answers))
    assert cipher.decrypt(HEAD, b"") == b"ok"  # a busy moment is not a wrong passphrase


@pytest.mark.parametrize("code", [age_worker.NO_LIBRARY, age_worker.FAILED, -9, -6])
def test_a_failed_helper_is_not_a_wrong_passphrase(
    monkeypatch: pytest.MonkeyPatch, code: int
) -> None:
    cipher = AgeCipher()
    monkeypatch.setattr(cipher, "_run", lambda *_: (code, b""))
    with pytest.raises(v.VaultFileError):
        cipher.decrypt(HEAD, b"")
    with pytest.raises(v.VaultFileError):
        cipher.encrypt(b"", b"")


def test_the_helper_gets_no_secret_in_arguments_or_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: dict[str, object] = {}

    def fake(args: list[str], **kw: object) -> subprocess.CompletedProcess[bytes]:
        seen.update(kw, args=args)
        raise subprocess.TimeoutExpired(args, 1, output=MARK.encode())

    monkeypatch.setattr(age_cipher.subprocess, "run", fake)
    with pytest.raises(v.VaultFileError) as caught:
        AgeCipher().encrypt(MARK.encode(), MARK.encode())
    assert MARK not in str(seen["args"]) + str(seen["env"])
    assert caught.value.__context__ is None  # it would carry the output


TTY = """
import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp("age", ["age", "-d", "-o", sys.argv[2], sys.argv[1]])
seen = b""
while b"passphrase" not in seen.lower():
    seen += os.read(fd, 100)
os.write(fd, sys.argv[3].encode() + b"\\n")
try:
    while os.read(fd, 100):
        pass
except OSError:
    pass
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
"""


@pytest.mark.skipif(shutil.which("age") is None, reason="the age tool is not installed")
def test_the_public_age_tool_opens_the_file(sealed: bytes, tmp_path: Path) -> None:
    (tmp_path / "vault.age").write_bytes(sealed)
    out = tmp_path / "out"
    args = [sys.executable, "-c", TTY, str(tmp_path / "vault.age"), str(out), PASS]
    assert subprocess.run(args, timeout=60, check=False).returncode == 0
    assert out.read_bytes() == b"hello " + MARK.encode()
