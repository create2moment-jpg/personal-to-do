"""One test (or more) for each finding of the vault's security review. Entries are made up."""

from __future__ import annotations

import os
import re
import stat
import subprocess
import sys
import tarfile
from pathlib import Path

import pytest

from ppos.application.secrets_vault import SecretsVaultService
from ppos.domain import secrets_vault as v
from ppos.domain.secret_generator import random_words
from ppos.infrastructure import age_cipher, age_worker, backup, vault_store
from ppos.infrastructure.age_cipher import AgeCipher
from ppos.infrastructure.config import Settings, ensure_data_dir
from ppos.infrastructure.vault_store import VaultStore
from ppos.shared.clock import FixedClock
from ppos.shared.errors import LockedError, NotFoundError, PposError, ValidationError
from tests.vaultkit import HEAD, MARK, OTHER, PASS, POSIX, QuickCipher, Rig, Time, add

posix_only = pytest.mark.skipif(not POSIX, reason="Unix files")


@pytest.fixture
def rig(tmp_path: Path, clock: FixedClock) -> Rig:
    settings = Settings(local_data_dir=tmp_path / "data")
    r = Rig(ensure_data_dir(settings), clock)
    r.vault.create(PASS)
    return r


def settings_of(rig: Rig) -> Settings:
    return Settings(local_data_dir=rig.root)


def with_database(rig: Rig) -> Settings:
    settings = settings_of(rig)
    from ppos.bootstrap import build_container

    build_container(settings, rig.clock)
    return settings


# ------------------------------------------------------- H1: restore keeps the live vault
@pytest.mark.parametrize("how", ["command line", "running app"])
def test_h1_a_restore_keeps_entries_added_after_the_backup(rig: Rig, how: str) -> None:
    settings = with_database(rig)
    add(rig.vault, "e1", "in the backup")
    archived = rig.file.read_bytes()
    archive = backup.create_backup(settings).path
    add(rig.vault, "e2", "added later")
    live = rig.file.read_bytes()
    if how == "command line":
        backup.restore_backup(settings, archive, force=True)
    else:
        backup.restore_into_running_app(settings, archive)
    assert rig.file.read_bytes() == live
    assert any(p.read_bytes() == archived for p in rig.kept.iterdir())
    if POSIX:
        assert {stat.S_IMODE(p.stat().st_mode) for p in rig.kept.iterdir()} == {0o600}
        assert stat.S_IMODE(rig.kept.stat().st_mode) == 0o700
    rig.vault.reload()
    rig.vault.unlock(PASS)
    assert rig.titles() == ["added later", "in the backup"]


def test_h1_a_vault_from_another_computer_joins_the_versions(
    rig: Rig, tmp_path: Path, clock: FixedClock
) -> None:
    settings = with_database(rig)
    add(rig.vault, "e1", "mine")
    other = Rig(tmp_path / "other", clock)
    ensure_data_dir(Settings(local_data_dir=other.root))
    other.vault.create(OTHER)
    add(other.vault, "x", "theirs")
    archive = backup.create_backup(with_database(other)).path
    backup.restore_backup(settings, archive, force=True)
    vault = rig.another()
    vault.unlock(PASS)
    assert [e.title for e in vault.entries()] == ["mine"]
    theirs = other.file.read_bytes()
    name = next(x.name for x in vault.versions() if (rig.kept / x.name).read_bytes() == theirs)
    vault.unlock(OTHER, name, vault.unlock(PASS))
    assert [e.title for e in vault.entries()] == ["theirs"]


def test_h1_an_archive_without_a_vault_does_not_remove_it(rig: Rig, tmp_path: Path) -> None:
    settings = with_database(rig)
    plain = Settings(local_data_dir=tmp_path / "plain")
    ensure_data_dir(plain)
    archive = backup.create_backup(plain).path
    live = rig.file.read_bytes()
    backup.restore_backup(settings, archive, force=True)
    assert rig.file.read_bytes() == live


def test_h1_a_new_computer_takes_the_vault_of_the_archive(rig: Rig, tmp_path: Path) -> None:
    add(rig.vault, "e1", "saved")
    archive = backup.create_backup(settings_of(rig)).path
    new = tmp_path / "new computer"
    backup.restore_backup(Settings(local_data_dir=new), archive)
    vault = Rig(new, rig.clock).vault
    vault.unlock(PASS)
    assert [e.title for e in vault.entries()] == ["saved"]


def test_h1_put_back_follows_the_same_rule(rig: Rig) -> None:
    settings = with_database(rig)
    archive = backup.create_backup(settings).path
    aside = backup.restore_backup(settings, archive, force=True)
    assert aside is not None
    rig.vault.reload()
    rig.vault.unlock(PASS)
    add(rig.vault, "e1", "after the restore")
    live = rig.file.read_bytes()
    backup.put_back_previous_copy(settings, aside.name)
    assert rig.file.read_bytes() == live


@pytest.mark.parametrize("step", ["staged", "aside", "live"])
def test_h1_a_crash_during_the_restore_loses_no_vault(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    class Crash(BaseException):
        pass

    settings = with_database(rig)
    archive = backup.create_backup(settings).path
    add(rig.vault, "e1", "later")
    live = rig.file.read_bytes()

    def crash(at: str) -> None:
        if at == step:
            raise Crash

    monkeypatch.setattr(backup, "_checkpoint", crash)
    with pytest.raises(Crash):
        backup.restore_backup(settings, archive, force=True)
    monkeypatch.undo()
    backup.recover_interrupted_restore(settings)
    assert rig.file.read_bytes() == live


# --------------------------------------------------------- M1: a second unlock
def put(rig: Rig, blob: bytes) -> None:
    tmp = rig.root / "elsewhere"
    tmp.write_bytes(blob)
    tmp.replace(rig.file)


def test_m1_unlocking_again_does_not_adopt_a_replaced_file(rig: Rig) -> None:
    add(rig.vault, "e1")
    older = rig.file.read_bytes()
    add(rig.vault, "e2")
    put(rig, older)
    with pytest.raises(LockedError, match="replaced"):
        rig.vault.unlock(PASS)
    assert not rig.vault.status().unlocked and rig.file.read_bytes() == older


def test_m1_unlocking_again_keeps_the_open_document_or_takes_a_successor(rig: Rig) -> None:
    add(rig.vault, "e1")
    session = rig.vault._session
    assert session is not None
    doc = session.doc
    with pytest.raises(v.WrongPassphraseError):
        rig.vault.unlock(OTHER)
    rig.vault.unlock(PASS)
    assert rig.vault._session is not None and rig.vault._session.doc is doc
    second = rig.another()
    second.unlock(PASS)
    add(second, "e2")
    rig.vault.unlock(PASS)
    assert len(rig.vault.entries()) == 2


# --------------------------------------- M2: a written change is never reported as an error
def test_m2_lock_during_a_passphrase_change_or_create(tmp_path: Path, clock: FixedClock) -> None:
    class Cipher(QuickCipher):
        during = None

        def encrypt(self, data: bytes, passphrase: bytes, *, strong: bool = False) -> bytes:
            if self.during:
                self.during()
            return super().encrypt(data, passphrase, strong=strong)

    cipher = Cipher()
    vault = SecretsVaultService(VaultStore(tmp_path), cipher, clock, watch=False)
    cipher.during = vault.lock
    assert vault.create(PASS) is None  # made, now locked
    cipher.during = None
    vault.unlock(PASS)
    assert vault.change_passphrase(PASS, OTHER) is not None
    cipher.during = vault.lock
    assert vault.change_passphrase(OTHER, PASS) is None  # changed, now locked
    cipher.during = None
    assert not vault.status().unlocked
    vault.unlock(PASS)


# ------------------------------------------------------- M3 and M5: verified, and strong
def sealed_with(work: int) -> bytes:
    return HEAD.replace(b" 18", b" %d" % work) + b"x"


def test_m3_every_save_is_opened_again_before_it_is_written(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pytest.importorskip("pyrage")
    import pyrage

    ops: list[str] = []
    cipher = AgeCipher()

    def run(op: str, *_: bytes) -> tuple[int, bytes]:
        ops.append(op)
        return 0, sealed_with(18)

    monkeypatch.setattr(cipher, "_run", run)
    cipher.encrypt(b"", b"")
    assert ops == ["encrypt-verified"]
    monkeypatch.setattr(pyrage.passphrase, "encrypt", lambda *_: b"sealed")
    monkeypatch.setattr(pyrage.passphrase, "decrypt", lambda *_: b"something else")
    assert age_worker.run("encrypt-verified", "p", b"data") == (age_worker.NOT_VERIFIED, b"")
    assert age_worker.run("encrypt", "p", b"data")[0] == age_worker.FAILED  # no unverified way


def test_m5_a_new_passphrase_needs_full_strength_a_save_does_not(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    cipher, tries = AgeCipher(), []

    def run(*_: object) -> tuple[int, bytes]:
        tries.append(1)
        return 0, sealed_with(16)

    monkeypatch.setattr(cipher, "_run", run)
    assert cipher.work_factor(cipher.encrypt(b"", b"")) == 16
    assert len(tries) == 5
    with pytest.raises(v.VaultFileError, match="try again"):
        cipher.encrypt(b"", b"", strong=True)
    # the service asks for it at the right moments, and says when the file is weak
    rig.vault.change_passphrase(PASS, OTHER)
    add(rig.vault, "e1")
    assert rig.cipher.calls[-3:] == ["decrypt", "strong", "encrypt"]
    assert not rig.vault.status().weak
    put(rig, rig.file.read_bytes().replace(b" 18\n", b" 16\n", 1))
    assert rig.vault.status().weak


# --------------------------------------------------------------------- M4: links
@posix_only
@pytest.mark.parametrize("which", ["vault", "vault/versions", "vault/vault.age"])
def test_m4_a_link_is_refused_and_stops_the_backup(rig: Rig, tmp_path: Path, which: str) -> None:
    add(rig.vault, "e1")
    inside, outside = rig.root / which, tmp_path / "synced"
    inside.rename(outside)
    if outside.is_dir():
        outside.chmod(0o755)
    inside.symlink_to(outside)
    mode = outside.stat().st_mode
    fresh = rig.another()
    for call in (
        lambda: fresh.unlock(PASS),
        lambda: fresh.create(PASS),
        lambda: add(rig.vault, "e2"),
    ):
        with pytest.raises(v.VaultFileError, match="link"):
            call()
    with pytest.raises(backup.BackupError, match="link"):
        backup.create_backup(settings_of(rig))
    assert outside.stat().st_mode == mode  # somebody else's folder is not changed


# ----------------------------------------------------------- M6: easy passphrases
@pytest.mark.parametrize(
    "text",
    [
        "password12345678",
        "Password2024!!!!",
        "1234567812345678",
        "Summer2026Summer2026",
        "abcabcabcabcabcabdefabcabcabcabcab"[:16] + "abc",
        "qwertyuiopasdfgh",
        "zxcvbnmlkjhgfdsa",
        "aaaaaaaabcdefghi",
        "abcdefghijklmnopqrst",
        "correct horse battery staple",
        "1987-1988-1989-1990-1991",
    ],
)
def test_m6_easy_passphrases_are_refused(text: str) -> None:
    with pytest.raises(ValidationError) as caught:
        v.check_passphrase(text)
    assert text not in str(caught.value)


def test_m6_generated_and_reasonable_ones_are_accepted() -> None:
    for _ in range(3000):
        v.check_passphrase(random_words(4).value)
    v.check_passphrase("my aunt keeps 14 blue teapots")


# ------------------------------------------------------------- M7: processes and cost
@pytest.mark.skipif(sys.platform != "linux", reason="prctl")
def test_m7_the_helper_protects_itself_before_it_reads_anything() -> None:
    code = (
        "import sys, runpy, ctypes, resource\n"
        "m = runpy.run_path(sys.argv[1], run_name='helper')\n"
        "m['_protect']()\n"
        "print(ctypes.CDLL(None).prctl(3, 0, 0, 0, 0), resource.getrlimit(resource.RLIMIT_CORE)[0],"
        " open('/proc/self/oom_score_adj').read().strip())"
    )
    args = [sys.executable, "-I", "-c", code, str(Path(age_worker.__file__))]
    out = subprocess.run(args, capture_output=True, text=True, check=True).stdout
    assert out.split() == ["0", "0", "1000"]
    source = Path(age_worker.__file__).read_text(encoding="utf-8")
    main = source[source.index("def main") :]
    assert main.index("_protect()") < main.index("stdin")


@pytest.mark.skipif(sys.platform != "linux", reason="prctl")
def test_m7_the_server_protects_itself_before_the_first_passphrase(tmp_path: Path) -> None:
    code = """
import ctypes, resource, sys
from pathlib import Path
from ppos.bootstrap import build_container
from ppos.infrastructure.config import Settings
def state():
    return ctypes.CDLL(None).prctl(3, 0, 0, 0, 0), resource.getrlimit(resource.RLIMIT_CORE)[0]
c = build_container(Settings(local_data_dir=Path(sys.argv[1])))
try:
    c.secrets_vault.unlock("not a vault at all")
except Exception as exc:
    print(type(exc).__name__, *state())
"""
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(p for p in sys.path if p)}
    args = [sys.executable, "-c", code, str(tmp_path / "data")]
    out = subprocess.run(args, capture_output=True, text=True, check=True, env=env).stdout
    assert out.split() == ["VaultFileError", "0", "0"]


def test_m7_a_file_much_more_costly_than_ever_seen_here_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    note = tmp_path / "config" / "vault_cost"
    cipher, made = AgeCipher(note), [19]
    monkeypatch.setattr(cipher, "_run", lambda op, *_: (0, sealed_with(made[0])))
    assert cipher.decrypt(sealed_with(22), b"")  # a new computer: nothing known yet
    note.unlink()
    cipher.encrypt(b"", b"")
    if POSIX:
        assert stat.S_IMODE(note.stat().st_mode) == 0o600
    cipher.decrypt(sealed_with(20), b"")
    again = AgeCipher(note)
    monkeypatch.setattr(again, "_run", lambda *_: (0, b"ok"))
    again.decrypt(sealed_with(21), b"")  # 20 was opened with the right passphrase: one more is fine
    note.write_text("19")
    for work in (21, 22, 23, 30):
        with pytest.raises(v.VaultFileError, match="memory"):
            again.decrypt(sealed_with(work), b"")
    note.write_text("nonsense")
    again.decrypt(sealed_with(22), b"")
    with pytest.raises(v.VaultFileError, match="memory"):
        again.decrypt(sealed_with(23), b"")


def test_m7_a_failed_opening_does_not_raise_the_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    note = tmp_path / "vault_cost"
    note.write_text("18")
    cipher = AgeCipher(note)
    monkeypatch.setattr(cipher, "_run", lambda *_: (age_worker.WRONG_PASSPHRASE, b""))
    with pytest.raises(v.WrongPassphraseError):
        cipher.decrypt(sealed_with(19), b"")
    assert note.read_text() == "18"


def test_m7_the_cost_note_belongs_to_the_install_not_to_the_backup(rig: Rig) -> None:
    (rig.root / "config" / "vault_cost").write_text("20")
    with tarfile.open(backup.create_backup(settings_of(rig)).path) as tar:
        assert "config/vault_cost" not in tar.getnames()


# ------------------------------------------------------------------ L1 to L8
def test_l1_the_state_is_one_word(rig: Rig, tmp_path: Path, clock: FixedClock) -> None:
    assert Rig(tmp_path / "none", clock).vault.status().state == "none"
    assert rig.vault.status().state == "unlocked"
    rig.vault.lock()
    assert rig.vault.status().state == "locked"
    rig.file.unlink()
    assert rig.vault.status().state == "versions_only"


def test_l2_versions_are_numbered_so_the_clock_does_not_matter(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    add(rig.vault, "e1")

    class Earlier(vault_store.datetime):
        @classmethod
        def now(cls, tz=None):  # type: ignore[no-untyped-def, override]
            return cls(2001, 1, 1, tzinfo=tz)

    monkeypatch.setattr(vault_store, "datetime", Earlier)
    add(rig.vault, "e2")
    monkeypatch.undo()
    newest, *rest = rig.vault.versions()
    assert (rig.kept / newest.name).read_bytes() == rig.file.read_bytes()
    assert newest.number == 3 and [x.number for x in rest] == [2, 1]
    assert newest.current and not any(x.current for x in rest)


@posix_only
def test_l3_an_unreadable_version_is_listed_and_stops_nothing(rig: Rig) -> None:
    link = rig.kept / f"vault-000099-20200101T000000000000Z-{'0' * 64}.age"
    link.symlink_to("/etc/hostname")
    add(rig.vault, "e1")
    bad = [x for x in rig.vault.versions() if not x.readable]
    assert [x.name for x in bad] == [link.name] and not bad[0].intact
    with pytest.raises(v.VaultFileError):
        rig.vault.unlock(PASS, link.name, rig.vault.unlock(PASS))


@posix_only
def test_l4_loose_modes_are_repaired_when_reading(rig: Rig) -> None:
    folder = rig.root / "vault"
    version = next(rig.kept.iterdir())
    for path, mode in ((folder, 0o755), (rig.kept, 0o755), (rig.file, 0o644), (version, 0o666)):
        path.chmod(mode)
    rig.vault.status()
    rig.vault.versions()
    assert stat.S_IMODE(folder.stat().st_mode) == stat.S_IMODE(rig.kept.stat().st_mode) == 0o700
    assert stat.S_IMODE(rig.file.stat().st_mode) == stat.S_IMODE(version.stat().st_mode) == 0o600


@pytest.mark.parametrize("bad", ["", "a b", "../x", "ä", "x" * 65, "a\n", MARK + "!"])
def test_l5_ids_have_a_fixed_shape_and_errors_do_not_repeat_them(rig: Rig, bad: str) -> None:
    fields = (v.CustomField(bad, "PIN", "1"),)
    calls = (
        lambda: add(rig.vault, bad),
        lambda: rig.vault.add("e1", v.EntryKind.LOGIN, v.Content("Shop", fields=fields)),
        lambda: rig.vault.entry(bad),
        lambda: rig.vault.entry(MARK),
    )
    for call in calls:
        with pytest.raises((ValidationError, NotFoundError)) as caught:
            call()
        assert MARK not in str(caught.value)


def test_l5_a_document_with_a_bad_id_is_refused(rig: Rig) -> None:
    add(rig.vault, "e1")
    session = rig.vault._session
    assert session is not None
    with pytest.raises(v.VaultFileError):
        v.load(v.dump(session.doc).replace(b'"id": "e1"', b'"id": "e 1"'))


def test_l8_a_try_ends_after_a_minute() -> None:
    assert age_cipher.TIMEOUT == 60


# ------------------------------------------------------------------ decisions
def test_the_vault_locks_when_the_computer_was_asleep(tmp_path: Path, clock: FixedClock) -> None:
    asleep = Time()
    vault = SecretsVaultService(
        VaultStore(tmp_path), QuickCipher(), clock, Time(), asleep=asleep, watch=False
    )
    vault.create(PASS)
    asleep.t += 0.5  # the two clocks are not read at the same instant
    assert vault.status().unlocked
    asleep.t += 30
    assert not vault.status().unlocked
    vault.unlock(PASS)
    assert vault.status().unlocked


def test_the_total_size_of_the_versions_is_known(rig: Rig) -> None:
    add(rig.vault, "e1")
    assert sum(x.size for x in rig.vault.versions()) == sum(
        p.stat().st_size for p in rig.kept.iterdir()
    )


def test_only_the_passphrase_functions_of_the_library_are_used() -> None:
    """Known problems in pyrage's bundled libraries concern other parts (docs/licensing.md)."""
    root = Path(age_worker.__file__).parents[3]
    files = [*root.glob("packages/**/*.py"), *root.glob("apps/api/**/*.py")]
    texts = {p.name: p.read_text(encoding="utf-8") for p in files}
    users = {name: t for name, t in texts.items() if re.search(r"(import|from) pyrage", t)}
    assert list(users) == ["age_worker.py"]
    text = users["age_worker.py"]
    assert re.findall(r"^ *((?:from|import) .*pyrage.*)$", text, re.M) == [
        "from pyrage import DecryptError",
        "from pyrage import passphrase as age",
    ]
    assert set(re.findall(r"\bage\.(\w+)", text)) == {"encrypt", "decrypt"}


def test_every_vault_error_is_an_expected_one() -> None:
    assert issubclass(v.VaultFileError, PposError)
