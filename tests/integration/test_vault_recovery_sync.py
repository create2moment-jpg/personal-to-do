"""The way back in and the Git sync together (docs/specs/vault.md, sections 14 and 15).

After any sync a code still works where it was set up, or the owner is told. Real git, made-up data.
"""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from ppos.application.secrets_vault import Window
from ppos.application.vault_recovery import VaultRecovery
from ppos.domain import secrets_vault as v
from ppos.domain.vault_recovery import RecoveryOutdatedError
from ppos.domain.vault_sync import OwnPassphraseError
from ppos.shared.errors import ConflictError
from tests.integration.test_vault_recovery import ANSWERS, SETUP, reset, turn_on, way
from tests.integration.test_vault_sync import _own_home, one, pair, repo, two  # noqa: F401
from tests.synckit import Computer
from tests.vaultkit import OTHER, PASS, add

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
    assert sync(one) == "way_back"  # the owner is told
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
    assert sync(one, PASS) == "way_back"
    assert sync(two, OTHER) is None
    assert ways[1].info(two.vault.me).state == "on"
    works(two, ways[1], new)


def test_set_up_on_both_one_counts_and_the_other_is_told(
    one: Computer, two: Computer, ways: tuple[VaultRecovery, VaultRecovery]
) -> None:
    first = turn_on(one.vault, ways[0])
    second = turn_on(two.vault, ways[1])
    sync(one)
    kept, lost = (two, ways[1], second), (one, ways[0], first)  # the one that merges
    assert sync(two) is None and ways[1].info(two.vault.me).state == "on"
    assert sync(one) == "way_back"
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
