"""The way back in and the Git sync together (docs/specs/vault.md, sections 14 and 15).

After any sync a code still works where it was set up, or the owner is told. Real git, made-up data.
"""

from __future__ import annotations

import errno
import shutil
from pathlib import Path

import pytest

from ppos.application.secrets_vault import Window
from ppos.application.vault_recovery import VaultRecovery
from ppos.domain import secrets_vault as v
from ppos.domain.vault_recovery import RecoveryOutdatedError
from ppos.domain.vault_sync import NOTICES, OwnPassphraseError, add_notice
from ppos.infrastructure import vault_store
from ppos.infrastructure.backup import _data_files
from ppos.infrastructure.vault_store import live_vault_kept
from ppos.shared.errors import ConflictError
from tests.integration.test_vault_recovery import ANSWERS, SETUP, reset, turn_on, way
from tests.integration.test_vault_sync import _own_home, one, pair, repo, two  # noqa: F401
from tests.synckit import Computer, git
from tests.vaultkit import OTHER, PASS, POSIX, add

# ruff: noqa: F811
THIRD = "gravel-velvet-otter-basil-lantern-tulip"  # words the sync accepts


@pytest.fixture
def ways(one: Computer, two: Computer, repo: Path) -> tuple[VaultRecovery, VaultRecovery]:
    pair(one, two, repo)
    return way(one.vault), way(two.vault)


def sync(computer: Computer, passphrase: str | None = None) -> str | None:
    """One run; with the other computer's passphrase when it is asked for. Returns the notice."""
    status = computer.sync.run()
    if status.reason == "passphrase" and passphrase:
        token = computer.sync.bring_in(computer.vault.me, passphrase)
        if token:
            computer.vault.me = Window(token)
        status = computer.sync.status()
    assert status.state == "synced", status
    return status.notice


def aside(computer: Computer) -> list[Path]:
    return sorted((computer.root / "vault" / "versions").glob("way-back-*"))


def works(computer: Computer, back: VaultRecovery, code: str) -> None:
    before = computer.titles()
    computer.vault.lock()
    reset(computer.vault, back, code, THIRD)
    assert computer.titles() == before


@pytest.mark.parametrize("merged", [False, True])
def test_on_on_one_side_only(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery], merged: bool
) -> None:
    code = turn_on(one.vault, ways[0])
    if merged:
        add(two.vault, "b", "Bank")
        sync(two)
    assert sync(one) is None
    assert sync(two) is None
    assert ways[0].info(one.vault.me).state == "on"
    assert ways[1].info(two.vault.me).state == "missing"
    works(one, ways[0], code)


@pytest.mark.parametrize("merged", [False, True])
def test_the_passphrase_changed_on_one(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery], merged: bool
) -> None:
    code = turn_on(one.vault, ways[0])
    sync(one)
    sync(two)
    two.vault.change_passphrase(PASS, OTHER)
    sync(two)
    if merged:
        add(one.vault, "b", "Bank")
    assert sync(one, OTHER) is None
    assert ways[0].info(one.vault.me).state == "on"
    works(one, ways[0], code)


def test_changed_here_while_the_other_one_has_the_code(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery]
) -> None:
    code = turn_on(one.vault, ways[0])
    add(two.vault, "b", "Bank")
    two.vault.change_passphrase(PASS, OTHER)
    sync(one)
    assert sync(two, PASS) is None  # merged on two, which has no recovery file
    assert sync(one, OTHER) is None
    assert ways[0].info(one.vault.me).state == "on"
    works(one, ways[0], code)


@pytest.mark.parametrize("how", ["off", "renew"])
@pytest.mark.parametrize("merged", [False, True])
def test_turned_off_or_renewed_on_the_other_side(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery], how: str, merged: bool
) -> None:
    code = turn_on(one.vault, ways[0])
    sync(one)
    sync(two)
    if how == "off":
        ways[1].off(two.vault.me, PASS)
    else:
        new = turn_on(two.vault, ways[1])
    sync(two)
    if merged:
        add(one.vault, "b", "Bank")
    kept = (one.root / "vault" / "vault_recovery.json").read_bytes()
    assert sync(one) == "way_back_aside"  # the owner is told
    assert [p.read_bytes() for p in aside(one)] == [kept]
    assert ways[0].info(one.vault.me).state == ("off" if how == "off" else "missing")
    with pytest.raises(ConflictError):  # the old code really is useless there
        ways[0].reset(one.vault.me, code, ANSWERS, THIRD)
    sync(two)
    if how == "renew":
        works(two, ways[1], new)


def test_renewed_there_and_a_new_passphrase_here(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery]
) -> None:
    turn_on(one.vault, ways[0])
    sync(one)
    sync(two)
    new = turn_on(two.vault, ways[1])
    sync(two)
    one.vault.change_passphrase(PASS, OTHER)
    assert sync(one, PASS) == "way_back_aside"
    assert sync(two, OTHER) is None
    assert ways[1].info(two.vault.me).state == "on"
    works(two, ways[1], new)


def test_turned_off_there_by_somebody_with_the_older_passphrase(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery]
) -> None:
    """It counts: nobody can tell an owner whose code leaked from somebody else. But the file is
    kept, and with it the old code still is a way back in."""
    code = turn_on(one.vault, ways[0])
    sync(one)
    sync(two)
    ways[1].off(two.vault.me, PASS)
    sync(two)
    one.vault.change_passphrase(PASS, OTHER)
    assert sync(one, PASS) == "way_back_aside"
    assert "vault/versions" in NOTICES["way_back_aside"]
    assert ways[0].info(one.vault.me).state == "off"
    [file] = aside(one)
    assert not POSIX or file.stat().st_mode & 0o777 == 0o600
    one.vault.lock()
    file.rename(one.root / "vault" / "vault_recovery.json")  # the owner puts it back by hand
    reset(one.vault, ways[0], code, THIRD)


def test_two_set_aside_are_both_kept_never_sent_and_in_a_restore(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery], repo: Path,
    tmp_path: Path,
) -> None:  # fmt: skip
    kept = []
    for _ in range(2):
        turn_on(one.vault, ways[0])
        kept.append((one.root / "vault" / "vault_recovery.json").read_bytes())
        sync(one)
        sync(two)
        ways[1].off(two.vault.me, PASS)
        sync(two)
        assert sync(one) == "way_back_aside"
        one.sync.seen()
    assert [p.read_bytes() for p in aside(one)] == kept
    names = git(repo, "log", "--all", "--format=", "--name-only").split()
    assert set(names) == {"vault.age", "README.md"}
    backup = [p.relative_to(one.root).as_posix() for p in _data_files(one.root)]
    assert {p.relative_to(one.root).as_posix() for p in aside(one)} <= set(backup)
    with live_vault_kept(one.root, tmp_path / "restored"):  # the live vault goes along
        pass
    versions = tmp_path / "restored" / "vault" / "versions"
    assert [(versions / p.name).read_bytes() for p in aside(one)] == kept


@pytest.mark.parametrize("merged", [False, True])
@pytest.mark.parametrize(
    "last", ["recovery set aside", "version kept", "written vault.age", "changed"]
)  # the last: right after the vault was written
def test_a_kill_loses_neither_the_notice_nor_the_file(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery], merged: bool,
    last: str, monkeypatch: pytest.MonkeyPatch,
) -> None:  # fmt: skip
    turn_on(one.vault, ways[0])
    kept = (one.root / "vault" / "vault_recovery.json").read_bytes()
    sync(one)
    sync(two)
    ways[1].off(two.vault.me, PASS)
    sync(two)
    if merged:
        add(one.vault, "b", "Bank")

    class Killed(BaseException):
        """Nothing cleans up after it, as after a real kill."""

    def step(name: str) -> None:
        if name == last:
            raise Killed

    with monkeypatch.context() as m:
        m.setattr(vault_store, "_checkpoint", step)
        m.setattr(one.vault, "_note", step)
        with pytest.raises(Killed):
            one.sync.run()
    again = Computer(one.root, one.clock)
    back = way(again.vault)
    again.vault.unlock(PASS)
    notice = sync(again)
    assert notice, "the owner is not told"
    assert notice == "way_back_aside"
    assert [p.read_bytes() for p in aside(again)] == [kept]
    assert back.info(again.vault.me).state == "off"


def test_a_sync_that_fails_changes_neither_the_notice_nor_the_file(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery],
    monkeypatch: pytest.MonkeyPatch,
) -> None:  # fmt: skip
    code = turn_on(one.vault, ways[0])
    sync(one)
    sync(two)
    ways[1].off(two.vault.me, PASS)
    sync(two)

    def full(name: str) -> None:
        if name == "version kept":
            raise OSError(errno.ENOSPC, "full")

    with monkeypatch.context() as m:
        m.setattr(vault_store, "_checkpoint", full)
        status = one.sync.run()
    assert status.state != "synced" and status.notice is None and not aside(one)
    assert ways[0].info(one.vault.me).state == "on"
    works(one, ways[0], code)


@pytest.mark.parametrize("older", [False, True])
def test_a_new_set_up_settles_the_notice(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery], older: bool
) -> None:
    turn_on(one.vault, ways[0])
    sync(one)
    sync(two)
    ways[1].off(two.vault.me, PASS)
    sync(two)
    assert sync(one) == "way_back_aside"
    if older:
        one.sync._on_news(True, "")
    code = turn_on(one.vault, ways[0])
    assert one.sync.status().notice == ("older_copy" if older else None)
    assert len(aside(one)) == 1, "the file set aside stays"
    works(one, ways[0], code)


def test_a_notice_that_was_not_seen_is_added_to() -> None:
    assert add_notice(None, older=False, way_back="") is None
    assert add_notice("way_back_aside", older=True, way_back="") == "older_copy_way_back_aside"
    assert add_notice("older_copy", older=False, way_back="way_back") == "older_copy_way_back"
    assert add_notice("older_copy_way_back", older=False, way_back="") == "older_copy_way_back"


def test_set_up_on_both_one_counts_and_the_other_is_told(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery]
) -> None:
    first = turn_on(one.vault, ways[0])
    second = turn_on(two.vault, ways[1])
    sync(one)
    kept, lost = (two, ways[1], second), (one, ways[0], first)  # the one that merges
    assert sync(two) is None and ways[1].info(two.vault.me).state == "on"
    assert sync(one) == "way_back_aside"
    assert len(aside(one)) == 1
    assert not lost[0].vault.status().recovery
    works(*kept)


def test_a_copy_that_was_never_common_does_not_take_the_code_away(
    one: Computer, two: Computer, repo: Path
) -> None:
    one.vault.create(PASS)
    add(one.vault, "a")
    shutil.copytree(one.root / "vault", two.root / "vault")  # carried over by hand
    back = way(one.vault)
    code = turn_on(one.vault, back)
    one.sync.connect(one.vault.me, str(repo), understood=True)
    sync(one)
    two.vault.unlock(PASS)
    add(two.vault, "b", "Bank")
    two.sync.connect(two.vault.me, str(repo), understood=True)
    sync(two)
    sync(one)
    assert one.titles() == ["Bank", "Shop"] and back.info(one.vault.me).state == "on"
    works(one, back, code)


def test_a_new_passphrase_while_renewing_follows_the_rules_of_the_sync_and_is_sent(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery]
) -> None:
    turn_on(one.vault, ways[0])
    own = "grandma sang loudly near seven boats"
    code = ways[0].begin(one.vault.me, PASS, SETUP)
    with pytest.raises(OwnPassphraseError):
        ways[0].confirm(one.vault.me, code, own)
    done = ways[0].confirm(one.vault.me, code, OTHER)
    one.vault.me = Window(done.token)
    one.vault.lock()
    assert sync(one) is None  # sent also while it is locked: the sync knows this file
    with pytest.raises(v.WrongPassphraseError):
        two.vault.unlock(OTHER)
    two.vault.unlock(PASS)
    assert sync(two, OTHER) is None
    assert ways[1].info(two.vault.me).state == "missing"


def test_locked_after_the_sync_the_reset_says_what_happened(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery]
) -> None:
    code = turn_on(one.vault, ways[0])
    sync(one)
    sync(two)
    two.vault.change_passphrase(PASS, OTHER)
    sync(two)
    one.vault.lock()
    assert one.sync.run().reason in ("unlock", "passphrase")
    reset(one.vault, ways[0], code, THIRD)  # nothing of the other place was taken over yet
    shutil.copyfile(two.file, one.file)  # brought over by hand instead
    one.vault.lock()
    with pytest.raises(RecoveryOutdatedError):
        ways[0].reset(one.vault.me, code, ANSWERS, PASS)
