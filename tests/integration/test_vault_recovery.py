"""The way back into the vault (docs/specs/vault.md, section 14). All entries are made up.

Must hold always: neither the code nor the answers open anything alone, no crash locks anybody out.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import signal
import subprocess
import sys
from pathlib import Path

import pytest

from ppos.application.secrets_vault import SecretsVaultService, Window
from ppos.application.vault_recovery import VaultRecovery
from ppos.domain import secrets_vault as v
from ppos.domain import vault_recovery as r
from ppos.domain.vault_sync import OwnPassphraseError
from ppos.infrastructure import backup
from ppos.infrastructure.age_cipher import AgeCipher, work_factor
from ppos.infrastructure.config import Settings
from ppos.infrastructure.vault_attempts import AttemptFile
from ppos.infrastructure.vault_recovery import SealedBox
from ppos.infrastructure.vault_store import VaultStore
from ppos.shared.clock import FixedClock, SystemClock
from ppos.shared.errors import ConflictError, LockedError, ValidationError
from tests.vaultkit import OTHER, PASS, POSIX, WAY_BACK, OneWindow, QuickCipher, Rig, Time, add

THIRD = "walnut-ferry-bishop-quartz-meadow-tulip"
QUESTIONS = tuple(q["question"] for q in WAY_BACK["questions"])
ANSWERS = tuple(q["answer"] for q in WAY_BACK["questions"])
WRONG = (ANSWERS[0], "Onkel Karl", ANSWERS[2])
SETUP = r.check_setup(WAY_BACK["email"], QUESTIONS, ANSWERS)


def way(vault: SecretsVaultService) -> VaultRecovery:
    return VaultRecovery(vault, SealedBox())


def turn_on(vault: OneWindow, back: VaultRecovery, passphrase: str = PASS) -> str:
    code = back.begin(vault.me, passphrase, SETUP)
    back.confirm(vault.me, code)
    return code


def reset(
    vault: OneWindow, back: VaultRecovery, code: str, new: str, version: str | None = None
) -> str:
    token, fresh = back.reset(vault.me, code, ANSWERS, new, version)
    vault.me = Window(token)
    assert token and fresh
    return fresh


@pytest.fixture
def rig(tmp_path: Path, clock: FixedClock) -> Rig:
    made = Rig(tmp_path, clock)
    made.vault.create(PASS)
    add(made.vault, "e1")
    return made


# ------------------------------------------------------------------ real encryption
def test_the_whole_way_with_real_encryption(tmp_path: Path) -> None:
    cipher = AgeCipher()
    vault = OneWindow(VaultStore(tmp_path), cipher, SystemClock(), watch=False)
    back = way(vault)
    vault.create(PASS)
    add(vault, "e1", "Harbour")
    code = turn_on(vault, back)
    vault.change_passphrase(PASS, OTHER)  # without asking for the code or the answers
    vault.lock()

    file = r.load((tmp_path / "vault" / "vault_recovery.json").read_bytes())
    assert (work_factor(file.locked) or 0) >= v.GOOD_WORK
    plain = r.read_code(code)
    for half in (plain.encode(), r.key_text(plain, ("", "", "")), r.key_text("", ANSWERS)):
        with pytest.raises(v.WrongPassphraseError):
            cipher.decrypt(file.locked, half)

    with pytest.raises(r.WrongRecoveryError):
        back.reset(vault.me, code, WRONG, THIRD)
    fresh = reset(vault, back, code.lower(), THIRD)
    assert [e.title for e in vault.entries()] == ["Harbour"]
    back.confirm(vault.me, fresh)
    vault.lock()
    vault.unlock(THIRD)
    assert back.info(vault.me).state == "on"


# -------------------------------------------------------------------------- set up
def test_it_counts_only_after_the_code_was_typed_back(rig: Rig) -> None:
    vault, back = rig.vault, way(rig.vault)
    file = rig.root / "vault" / "vault_recovery.json"
    with pytest.raises(v.WrongPassphraseError):
        back.begin(vault.me, OTHER, SETUP)
    before = rig.file.read_bytes()
    code = back.begin(vault.me, PASS, SETUP)
    assert not file.exists() and rig.file.read_bytes() == before
    assert back.info(vault.me).state == "off" and back.info(vault.me).waiting
    with pytest.raises(r.RecoveryCodeError):
        back.confirm(vault.me, r.new_code())
    back.confirm(vault.me, code)
    info = back.info(vault.me)
    assert (info.state, info.email, info.waiting) == ("on", WAY_BACK["email"], False)
    blob = file.read_bytes()
    for secret in (code, r.read_code(code), WAY_BACK["email"], PASS, *ANSWERS):
        assert secret.encode() not in blob
    if POSIX:
        assert file.stat().st_mode & 0o777 == 0o600
    vault.lock()
    with pytest.raises(LockedError):
        back.confirm(vault.me, code)
    with pytest.raises(LockedError):
        back.off(vault.me, PASS)


def test_a_waiting_code_ends_with_the_lock_and_the_old_one_stays(rig: Rig) -> None:
    vault, back = rig.vault, way(rig.vault)
    old = turn_on(vault, back)
    new = back.begin(vault.me, PASS, SETUP)
    vault.lock()
    vault.unlock(PASS)
    with pytest.raises(ConflictError):
        back.confirm(vault.me, new)
    reset(vault, back, old, OTHER)


def test_renewed_or_turned_off_the_old_code_opens_nothing(rig: Rig) -> None:
    vault, back = rig.vault, way(rig.vault)
    old = turn_on(vault, back)
    new = turn_on(vault, back)
    with pytest.raises(r.WrongRecoveryError):
        back.reset(vault.me, old, ANSWERS, OTHER)
    back.off(vault.me, PASS)
    assert back.info(vault.me).state == "off" and not vault.status().recovery
    assert b'"version": 1' in rig.cipher.decrypt(rig.file.read_bytes(), PASS.encode())
    with pytest.raises(ConflictError):
        back.reset(vault.me, new, ANSWERS, OTHER)


@pytest.mark.parametrize("how", ["renew", "off"])
def test_only_a_new_passphrase_shuts_out_an_old_copy_of_the_recovery_file(
    rig: Rig, how: str
) -> None:
    vault, back = rig.vault, way(rig.vault)
    path = rig.root / "vault" / "vault_recovery.json"
    old = back.begin(vault.me, PASS, SETUP)
    assert back.confirm(vault.me, old).old_code_opens == "none"
    copy = path.read_bytes()

    def finish(passphrase: str, new: str | None = None) -> tuple[bool, str]:
        if how == "off":
            done = back.off(vault.me, passphrase, new)
        else:
            done = back.confirm(vault.me, back.begin(vault.me, passphrase, SETUP), new)
        if new:
            assert done.token
            vault.me = Window(done.token)
        return done.passphrase_changed, done.old_code_opens

    assert finish(PASS) == (False, "current")
    path.write_bytes(copy)
    vault.lock()
    reset(vault, back, old, OTHER)  # as the spec says
    with pytest.raises(ValidationError, match="has now"):
        finish(OTHER, OTHER)
    second = rig.another()
    assert finish(OTHER, THIRD) == (True, "older")
    with pytest.raises(v.WrongPassphraseError):
        second.unlock(OTHER)
    path.write_bytes(copy)
    with pytest.raises(r.RecoveryOutdatedError):
        back.reset(vault.me, old, ANSWERS, OTHER)
    vault.unlock(THIRD)
    assert rig.titles() == ["Shop"]


def test_a_failed_renewal_puts_the_old_recovery_file_back(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault, back = rig.vault, way(rig.vault)
    old = turn_on(vault, back)
    new = back.begin(vault.me, PASS, SETUP)

    def full(*_: object) -> str:
        raise v.VaultFileError("disk full")

    monkeypatch.setattr(vault._store, "write", full)
    with pytest.raises(v.VaultFileError):
        back.confirm(vault.me, new, OTHER)
    monkeypatch.undo()
    assert back.info(vault.me).state == "on" and back.info(vault.me).waiting
    vault.lock()
    reset(vault, back, old, OTHER)


def test_turning_off_needs_the_passphrase(rig: Rig) -> None:
    vault, back = rig.vault, way(rig.vault)
    turn_on(vault, back)
    with pytest.raises(v.WrongPassphraseError):
        back.off(vault.me, OTHER)
    assert back.info(vault.me).state == "on"


def test_with_the_sync_on_it_hears_of_every_save_and_a_made_up_passphrase_needs_a_yes(
    rig: Rig,
) -> None:
    """The way back in and the sync know each other: both rewrite the vault file."""
    vault, back = rig.vault, way(rig.vault)
    heard: list[tuple[str, str]] = []
    vault.needs_strong = lambda: True
    vault.on_file = lambda digest, grade, _from: heard.append((digest, grade))
    code = turn_on(vault, back)
    assert heard[-1] == (hashlib.sha256(rig.file.read_bytes()).hexdigest(), "strong")
    made_up = "Nine quiet herons argue about a purple kettle"
    with pytest.raises(OwnPassphraseError):
        back.off(vault.me, PASS, made_up)
    again = back.begin(vault.me, PASS, SETUP)
    with pytest.raises(OwnPassphraseError):
        back.confirm(vault.me, again, made_up)
    with pytest.raises(ValidationError):
        back.confirm(vault.me, again, "short but 16 chars")
    assert back.info(vault.me).state == "on" and code != again
    done = back.confirm(vault.me, again, made_up, own_ok=True)
    vault.me = Window(done.token)
    assert heard[-1] == (hashlib.sha256(rig.file.read_bytes()).hexdigest(), "own")
    back.off(vault.me, made_up)
    assert heard[-1] == (hashlib.sha256(rig.file.read_bytes()).hexdigest(), "own")


def test_the_wait_survives_a_restart_and_never_locks_anybody_out(rig: Rig) -> None:
    code = turn_on(rig.vault, way(rig.vault))
    note, wall = rig.root / "config" / "vault_attempts", Time()
    wall.t = 1_000_000.0

    def started() -> OneWindow:
        store, kept = VaultStore(rig.root), AttemptFile(note, wall)
        return OneWindow(store, rig.cipher, rig.clock, Time(), watch=False, attempts=kept)

    vault = started()
    for _ in range(7):
        vault._now.t += 300
        with pytest.raises(v.WrongPassphraseError):
            vault.unlock(OTHER)
    vault = started()
    with pytest.raises(v.VaultWaitError) as caught:
        way(vault).reset(vault.me, code, ANSWERS, OTHER)
    assert caught.value.seconds == 8
    wall.t -= 900_000  # the clock was set back
    vault = started()
    with pytest.raises(v.VaultWaitError) as caught:
        vault.unlock(PASS)
    assert caught.value.seconds == 8
    vault._now.t += 8
    with pytest.raises(v.WrongPassphraseError):
        vault.unlock(OTHER)
    assert vault._wait_until - vault._now() == 16  # the count goes on
    bad = (b"", b"[]", b"{", b"\xff", b'{"wrong": -1, "until": 1}', b'{"wrong": 9, "until": 1e999}')
    for text in bad:
        note.write_bytes(text)
        started().unlock(PASS)
    vault = started()
    vault.unlock(PASS)
    with pytest.raises(v.WrongPassphraseError):
        vault.unlock(OTHER)
    vault.unlock(PASS)
    assert not note.exists()


# ------------------------------------------------------------------------ the reset
def test_a_wrong_code_and_a_wrong_answer_look_the_same_and_are_slowed_down(rig: Rig) -> None:
    vault, back = rig.vault, way(rig.vault)
    code = turn_on(vault, back)
    vault.lock()
    before = rig.file.read_bytes()
    seen = []
    for given, answers in ((r.new_code(), ANSWERS), (code, WRONG), (r.new_code(), WRONG)):
        rig.cipher.calls.clear()
        with pytest.raises(r.WrongRecoveryError) as caught:
            back.reset(vault.me, given, answers, OTHER)
        seen.append((str(caught.value), caught.value.__context__, tuple(rig.cipher.calls)))
    assert len(set(seen)) == 1 and seen[0][2] == ("decrypt",)  # the same work, so the same time
    for _ in range(2):  # one count together with passphrases
        with pytest.raises(v.WrongPassphraseError):
            vault.unlock(OTHER)
    with pytest.raises(v.VaultWaitError):
        back.reset(vault.me, code, ANSWERS, OTHER)
    with pytest.raises(v.VaultWaitError):
        vault.unlock(PASS)
    rig.time.t += 3
    with pytest.raises(ValidationError, match="at least 16"):
        back.reset(vault.me, code, ANSWERS, "short")
    assert rig.file.read_bytes() == before
    reset(vault, back, code, OTHER)
    assert rig.titles() == ["Shop"]


def test_after_a_reset_the_used_code_stays_valid_until_the_new_one_is_typed(rig: Rig) -> None:
    vault, back = rig.vault, way(rig.vault)
    code = turn_on(vault, back)
    second = rig.another()
    vault.lock()
    fresh = reset(vault, back, code, OTHER)
    with pytest.raises(v.WrongPassphraseError):
        second.unlock(PASS)
    vault.lock()  # the page was closed without typing the new code
    fresh = reset(vault, back, code, THIRD)
    back.confirm(vault.me, fresh)
    with pytest.raises(r.WrongRecoveryError):
        back.reset(vault.me, code, ANSWERS, OTHER)
    vault.unlock(PASS, vault.versions()[-1].name)  # older versions: their own passphrase


def test_no_new_code_is_not_a_failed_reset(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    vault, back = rig.vault, way(rig.vault)
    code = turn_on(vault, back)

    def busy(*_: object) -> None:
        raise v.VaultFileError("too busy")

    monkeypatch.setattr(back, "_make", busy)
    token, fresh = back.reset(vault.me, code, ANSWERS, OTHER)
    assert token and fresh is None
    monkeypatch.undo()
    vault.unlock(OTHER)
    reset(vault, back, code, THIRD)


# ------------------------------------------------------- other copies, versions, backups
def test_a_passphrase_changed_elsewhere_is_said_and_one_unlock_repairs_it(rig: Rig) -> None:
    vault, back = rig.vault, way(rig.vault)
    code = turn_on(vault, back)
    vault.lock()
    away = rig.root / "away"
    (away / "vault").mkdir(parents=True)
    shutil.copyfile(rig.file, away / "vault" / "vault.age")  # what the Git sync carries
    there = OneWindow(VaultStore(away), rig.cipher, rig.clock, rig.time, watch=False)
    over_there = way(there)
    there.unlock(PASS)
    assert over_there.info(there.me).state == "missing"
    there.change_passphrase(PASS, OTHER)
    shutil.copyfile(away / "vault" / "vault.age", rig.file)

    before = rig.file.read_bytes()
    assert back.offer().from_elsewhere
    for _ in range(6):  # right answers are not counted as wrong attempts
        with pytest.raises(r.RecoveryOutdatedError, match="set-aside"):
            back.reset(vault.me, code, ANSWERS, THIRD)
    assert rig.file.read_bytes() == before
    vault.unlock(OTHER)
    assert back.info(vault.me).state == "on"
    vault.lock()
    reset(vault, back, code, THIRD)


def test_nobody_knows_the_newer_passphrase_set_aside_and_open_a_version(rig: Rig) -> None:
    vault, back = rig.vault, way(rig.vault)
    code = turn_on(vault, back)
    name = vault.versions()[0].name
    vault.lock()
    with pytest.raises(v.VaultNeedsCurrentError):
        back.reset(vault.me, code, ANSWERS, OTHER, name)
    VaultStore(rig.root).set_aside()
    with pytest.raises(v.VaultFileError, match="previous version"):
        back.reset(vault.me, code, ANSWERS, OTHER)
    reset(vault, back, code, OTHER, name)
    assert rig.titles() == ["Shop"] and back.info(vault.me).state == "on"


def test_an_older_version_without_it_is_unfit_and_can_be_set_up_again(rig: Rig) -> None:
    vault, back = rig.vault, way(rig.vault)
    first = vault.versions()[0].name
    turn_on(vault, back)
    vault.unlock(PASS, first)
    assert back.info(vault.me).state == "unfit"
    turn_on(vault, back)
    assert back.info(vault.me).state == "on"


def test_a_changed_recovery_file_is_noticed_and_never_gets_a_passphrase(rig: Rig) -> None:
    """Somebody who can write to the folder puts a file for a key of their own there."""
    vault, back = rig.vault, way(rig.vault)
    turn_on(vault, back)
    path = rig.root / "vault" / "vault_recovery.json"
    mine = r.load(path.read_bytes())
    theirs = r.RecoveryFile(mine.id, mine.made_at, mine.hint, QUESTIONS, b"other", mine.sealed)
    path.write_bytes(r.dump(theirs))
    assert back.info(vault.me).state == "unfit"
    vault.change_passphrase(PASS, OTHER)
    assert r.load(path.read_bytes()) == theirs
    path.write_bytes(b"garbage")
    vault.lock()
    vault.unlock(OTHER)
    assert back.info(vault.me).state == "unfit"
    turn_on(vault, back, OTHER)


@pytest.mark.parametrize("live", ["on", "off"])
def test_a_restore_keeps_the_live_way_back_and_a_new_computer_gets_the_saved_one(
    rig: Rig, tmp_path: Path, live: str
) -> None:
    settings = Settings(local_data_dir=rig.root)
    vault, back = rig.vault, way(rig.vault)
    old = turn_on(vault, back)
    archive = shutil.copy(backup.create_backup(settings).path, tmp_path.parent / f"{live}.tar.gz")
    new = turn_on(vault, back)
    if live == "off":
        back.off(vault.me, PASS)
    backup.restore_backup(settings, Path(archive), force=True)
    again = rig.another()
    if live == "on":
        reset(again, way(again), new, OTHER)
    else:
        assert not again.status().recovery
        again.unlock(PASS)
        assert way(again).info(again.me).state == "off"

    fresh = Settings(local_data_dir=tmp_path / "new-computer")
    backup.restore_backup(fresh, Path(archive))
    there = OneWindow(VaultStore(fresh.local_data_dir), rig.cipher, rig.clock, watch=False)
    reset(there, way(there), old, THIRD)
    assert [e.title for e in there.entries()] == ["Shop"]


# ------------------------------------------------------------- killed at every step
_CHILD = """
import os, signal, sys
from pathlib import Path
from ppos.infrastructure import vault_store
from ppos.shared.clock import SystemClock
from tests.integration import test_vault_recovery as t
root, what, code, left = Path(sys.argv[1]), sys.argv[2], sys.argv[3], int(sys.argv[4])
vault = t.OneWindow(t.VaultStore(root), t.QuickCipher(), SystemClock(), watch=False)
back = t.way(vault)
if what != "reset":
    vault.unlock(t.PASS)
new = back.begin(vault.me, t.PASS, t.SETUP) if what in ("renew", "leaked") else ""
print(new, flush=True)
def step(_):
    global left
    left -= 1
    if left < 0:
        os.kill(os.getpid(), signal.SIGKILL)
vault_store._checkpoint = step
if what == "change":
    vault.change_passphrase(t.PASS, t.OTHER)
elif what == "reset":
    back.reset(vault.me, code, t.ANSWERS, t.OTHER)
elif what == "renew":
    back.confirm(vault.me, new)
elif what == "leaked":
    back.confirm(vault.me, new, t.OTHER)
else:
    back.off(vault.me, t.PASS)
"""


@pytest.mark.skipif(not POSIX, reason="needs SIGKILL")
@pytest.mark.parametrize("what", ["change", "reset", "renew", "leaked", "off"])
def test_killed_at_any_step_a_passphrase_and_a_code_still_work(
    rig: Rig, tmp_path: Path, what: str
) -> None:
    code = turn_on(rig.vault, way(rig.vault))
    here = Path(__file__).resolve().parents[2]
    env = {**os.environ, "PYTHONPATH": os.pathsep.join([str(here), str(here / "packages")])}
    for step in range(20):
        root = tmp_path / f"{what}-{step}"
        shutil.copytree(rig.root / "vault", root / "vault")
        done = subprocess.run(
            [sys.executable, "-c", _CHILD, str(root), what, code, str(step)],
            env=env, cwd=here, capture_output=True, text=True, check=False,
        )  # fmt: skip
        assert done.returncode in (0, -signal.SIGKILL), done.stderr
        vault = OneWindow(VaultStore(root), QuickCipher(), rig.clock, watch=False)
        back = way(vault)
        working = []
        for passphrase in (PASS, OTHER):
            try:
                vault.unlock(passphrase)
                working.append(passphrase)
            except v.WrongPassphraseError:
                pass
        assert len(working) == 1, (step, working)
        assert [e.title for e in vault.entries()] == ["Shop"]
        vault.lock()
        codes = []
        for known in filter(None, (code, done.stdout.strip())):
            try:
                back.reset(vault.me, known, ANSWERS, THIRD)
                codes.append(known)
            except (r.WrongRecoveryError, ConflictError):
                pass
        assert what == "off" or len(codes) == 1, step
        if done.returncode == 0:
            assert step >= 3
            new = [done.stdout.strip()]
            assert codes == {"off": [], "renew": new, "leaked": new}.get(what, [code])
            return
    raise AssertionError("never finished")
