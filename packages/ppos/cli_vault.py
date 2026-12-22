"""`ppos vault sync | start-from | check-sheet` (docs/specs/vault.md, section 15)."""

from __future__ import annotations

import argparse
import getpass
import sys
from pathlib import Path

from ppos.application.secrets_vault import Window
from ppos.bootstrap import Container, build_container
from ppos.domain.vault_sync import NOTICES, OWN, OWN_WARNING, PUBLIC, WARNINGS
from ppos.infrastructure.config import Settings
from ppos.shared.errors import PposError

_STATE = {
    "off": "not set up",
    "paused": "paused",
    "running": "running",
    "synced": "both places have the same",
    "pending": "changes are waiting to be sent",
}


class VaultCommandError(PposError):
    pass


def cmd_vault_sync(args: argparse.Namespace, settings: Settings, *, interactive: bool) -> int:
    c = build_container(settings)
    try:
        if args.action == "start-from":
            return _start_from(c, args, interactive)
        if args.action == "check-sheet":
            window = _open(c, args, interactive, "Passphrase as written on the sheet: ")
            c.secrets_vault.check_window(window)
            print("Yes: this passphrase opens the vault.")
            return 0
        step = args.step or "now"
        if step == "setup":
            return _setup(c, args, interactive)
        if step in ("pause", "resume"):
            c.vault_sync.pause(step == "pause")
        elif step == "seen":
            c.vault_sync.seen()
        elif step == "disconnect":
            c.vault_sync.disconnect()
            print("Disconnected. Nothing was deleted, here or in the other place.")
            return 0
        elif step == "now":
            return _now(c, args, interactive)
        return _tell(c)
    finally:
        c.secrets_vault.lock()


def _tell(c: Container) -> int:
    s = c.vault_sync.status()
    print(f"Sync: {s.message or _STATE[s.state]}")
    if s.last_ok:
        print(f"Last time both places had the same: {s.last_ok.astimezone():%Y-%m-%d %H:%M}")
    if s.notice:
        print(f"NOTE: {NOTICES[s.notice]}\n(`ppos vault sync seen` removes this note.)")
    if s.public:
        print(f"WARNING: {PUBLIC}")
    return 1 if s.state in ("waiting", "problem") else 0


def _now(c: Container, args: argparse.Namespace, interactive: bool) -> int:
    status = c.vault_sync.run()
    if status.reason in ("unlock", "not_checked") and (interactive or args.passphrase_file):
        print(status.message)
        _open(c, args, interactive, "Passphrase of the vault: ")
        status = c.vault_sync.run()
        if status.both_changed:
            print(
                f"{len(status.both_changed)} entries were changed on both sides: the newer value "
                "is shown, and the other one is kept in the entry."
            )
    if status.reason == "passphrase" and interactive:
        print(status.message)
        # With --passphrase-file or an open vault: the one of this computer is known already.
        window = _open(c, args, interactive, "Passphrase of the vault on this computer: ")
        c.vault_sync.bring_in(
            window, getpass.getpass("Passphrase of the copy in the other place: ")
        )
    return _tell(c)


def _setup(c: Container, args: argparse.Namespace, interactive: bool) -> int:
    window = _open(c, args, interactive, "Passphrase of the vault: ")
    address = _address(args, interactive)
    found = c.vault_sync.look(window, address)
    print(
        "The connection works. "
        + ("The repository is empty." if found.found == "empty" else "There is a vault in it.")
    )
    _understood(found.warnings, args, interactive)
    own = found.passphrase == OWN
    if own and not args.own_passphrase_ok:
        print(f"\n{OWN_WARNING}")
        if not interactive:
            raise VaultCommandError("add --own-passphrase-ok if you are sure")
        if input("Keep this passphrase? Type yes: ").strip().lower() != "yes":
            raise VaultCommandError("nothing was changed: change the passphrase in the app first")
    c.vault_sync.connect(window, address, understood=True, own_ok=own)
    c.vault_sync.run()
    return _tell(c)


def _start_from(c: Container, args: argparse.Namespace, interactive: bool) -> int:
    address = _address(args, interactive)
    _understood(WARNINGS, args, interactive)
    c.vault_sync.start_from(
        address, _ask(args, interactive, "Passphrase of the vault: "), understood=True
    )
    print("Done: the vault is on this computer now, and it is kept in step with the repository.")
    return _tell(c)


def _understood(warnings: tuple[str, ...], args: argparse.Namespace, interactive: bool) -> None:
    print("\nPlease read this first:")
    for text in warnings:
        print(f"- {text}")
    if args.yes:
        return
    if not interactive:
        raise VaultCommandError("nobody to ask: run it in a terminal, or add --yes")
    if input("Go on? Type yes: ").strip().lower() != "yes":
        raise VaultCommandError("nothing was changed")


def _address(args: argparse.Namespace, interactive: bool) -> str:
    if args.address:
        return str(args.address)
    if not interactive:
        raise VaultCommandError("add --address: there is no terminal to ask in")
    return input("Address of the private repository: ")


def _ask(args: argparse.Namespace, interactive: bool, question: str) -> str:
    if args.passphrase_file:
        try:
            text = Path(args.passphrase_file).read_text(encoding="utf-8").rstrip("\r\n")
        except (OSError, ValueError):
            raise VaultCommandError("the passphrase file cannot be read") from None
        return text
    if not interactive:
        raise VaultCommandError("add --passphrase-file: there is no terminal to ask in")
    return getpass.getpass(question)


def _open(c: Container, args: argparse.Namespace, interactive: bool, question: str) -> Window:
    print("Opening the vault takes a few seconds.", file=sys.stderr)
    return Window(c.secrets_vault.unlock(_ask(args, interactive, question)))
