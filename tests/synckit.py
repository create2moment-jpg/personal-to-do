"""Helpers for the tests of the vault's Git sync: real git, bare repositories on this disk only."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path
from typing import Any

from ppos.application.vault_sync import VaultSyncService
from ppos.infrastructure.vault_git import SyncNotesFile, VaultGit
from ppos.infrastructure.vault_store import VaultStore
from ppos.shared.clock import FixedClock
from tests.vaultkit import PASS, Rig


def git(repo: Path, *args: str, data: bytes | None = None) -> str:
    done = subprocess.run(
        ["git", "-C", str(repo), *args],
        input=data,
        capture_output=True,
        check=True,
        env={
            "PATH": os.environ["PATH"], "HOME": str(repo), "LC_ALL": "C",
            "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@localhost",
            "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@localhost",
        },
    )  # fmt: skip
    return done.stdout.decode("utf-8", "replace").strip()


def bare(path: Path) -> Path:
    path.mkdir(parents=True)
    git(path, "init", "--quiet", "--bare", "--initial-branch=main", ".")
    return path


def put(repo: Path, files: dict[str, bytes], branch: str = "main", *, fresh: bool = False) -> str:
    """Somebody else's commit, straight into the bare repository."""
    rows = b""
    for name, blob in files.items():
        sha = git(repo, "hash-object", "-w", "--stdin", data=blob)
        rows += f"100644 blob {sha}\t{name}\n".encode()
    tree = git(repo, "mktree", data=rows)
    heads = git(repo, "for-each-ref", "--format=%(objectname)", f"refs/heads/{branch}")
    parent = ["-p", heads] if heads and not fresh else []
    commit = git(repo, "commit-tree", tree, *parent, "-m", "x")
    git(repo, "update-ref", f"refs/heads/{branch}", commit)
    return commit


def blob_of(repo: Path, commit: str = "main") -> bytes:
    return subprocess.run(
        ["git", "-C", str(repo), "cat-file", "blob", f"{commit}:vault.age"],
        capture_output=True,
        check=True,
    ).stdout


def commits(repo: Path) -> int:
    return int(git(repo, "rev-list", "--count", "main")) if git(repo, "branch") else 0


class Computer(Rig):
    """A data folder with the vault and its sync, like one computer has."""

    def __init__(self, root: Path, clock: FixedClock) -> None:
        super().__init__(root, clock)
        self.remote = VaultGit(root)
        self.notes = SyncNotesFile(root)
        self.sync = VaultSyncService(self.vault, VaultStore(root), self.remote, self.notes, clock)

    def set_up(self, repo: Path) -> Any:
        self.vault.create(PASS)
        self.sync.connect(self.vault.me, str(repo), understood=True)
        return self.sync.run()

    def join(self, repo: Path, passphrase: str = PASS) -> None:
        # Without the run the app plans for a few seconds later: on a slow machine it falls into the
        # middle of a test, which starts its runs itself.
        start, self.sync.start = self.sync.start, lambda: None  # type: ignore[method-assign]
        try:
            self.vault._took(self.sync.start_from(str(repo), passphrase, understood=True))
        finally:
            self.sync.start = start  # type: ignore[method-assign]
