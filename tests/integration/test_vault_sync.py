"""The vault's copy in a private Git repository: each binding rule of docs/specs/vault.md. Real git,
only bare repositories in the test's own folder; everything is made up."""

from __future__ import annotations

import logging
import os
import shutil
import stat
import tarfile
import threading
import time
from pathlib import Path

import pytest

from ppos.application import vault_sync as service
from ppos.application.secrets_vault import Window
from ppos.application.vault_recovery import VaultRecovery
from ppos.bootstrap import build_container
from ppos.domain import secrets_vault as v
from ppos.domain.vault_recovery import Setup
from ppos.domain.vault_sync import WARNINGS, VaultSyncAddressError, VaultSyncError
from ppos.infrastructure import vault_git
from ppos.infrastructure.backup import create_backup, restore_backup
from ppos.infrastructure.config import REPO_ROOT, Settings
from ppos.infrastructure.vault_git import check_address, clean_env
from ppos.infrastructure.vault_recovery import SealedBox
from ppos.shared.clock import FixedClock
from ppos.shared.errors import ConflictError, ValidationError
from tests.synckit import Computer, bare, blob_of, commits, git, put
from tests.vaultkit import HEAD, OTHER, PASS, POSIX, add, login

WEAK = "my dog likes cheese"  # enough for a vault that stays here


@pytest.fixture(autouse=True)
def _own_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Never the settings or logins of whoever runs the tests."""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    for name in ("XDG_CONFIG_HOME", "SSH_AUTH_SOCK"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    return bare(tmp_path / "remote-7f3a.git")


@pytest.fixture
def one(tmp_path: Path, clock: FixedClock) -> Computer:
    return Computer(tmp_path / "one", clock)


@pytest.fixture
def two(tmp_path: Path, clock: FixedClock) -> Computer:
    return Computer(tmp_path / "two", clock)


# -------------------------------------------------------------- off until it is set up
def test_nothing_happens_until_the_owner_sets_it_up(one: Computer) -> None:
    one.vault.create(PASS)
    add(one.vault, "a")
    assert one.sync.status().state == "off"
    assert not (one.root / "vault-sync").exists()
    with pytest.raises(ConflictError):
        one.sync.run()


def test_set_up_and_the_first_copy(one: Computer, repo: Path) -> None:
    one.vault.create(PASS)
    add(one.vault, "a")
    found = one.sync.look(one.vault.me, str(repo))
    assert (found.found, found.same, found.kind, found.passphrase) == (
        "empty", False, "folder", "strong",
    )  # fmt: skip
    assert found.warnings == WARNINGS and found.public is None
    assert one.sync.status().state == "off" and commits(repo) == 0  # only looked
    with pytest.raises(ValidationError):
        one.sync.connect(one.vault.me, str(repo), understood=False)
    one.sync.connect(one.vault.me, str(repo), understood=True)
    assert one.sync.status().state == "pending"
    assert one.sync.run().state == "synced"
    assert blob_of(repo) == one.file.read_bytes()
    assert one.sync.run().state == "synced" and commits(repo) == 1  # nothing new: no commit


def test_the_plain_warnings_say_what_a_change_of_passphrase_does_not_do() -> None:
    text = " ".join(WARNINGS)
    assert "keeps every version for ever" in text
    assert "Changing the passphrase later does not protect what is already there" in text
    assert "times of the commits show when each save was made" in text


# ------------------------------------------------------------------ the passphrase
def test_a_passphrase_that_is_too_weak_is_refused_before_the_first_commit(
    one: Computer, repo: Path
) -> None:
    one.vault.create(WEAK)
    assert one.sync.look(one.vault.me, str(repo)).passphrase == "weak"
    with pytest.raises(ValidationError, match="change the passphrase"):
        one.sync.connect(one.vault.me, str(repo), understood=True)
    one.vault.change_passphrase(WEAK, PASS)
    one.sync.connect(one.vault.me, str(repo), understood=True)
    assert one.sync.run().state == "synced"
    with pytest.raises(ValidationError, match="not strong enough"):
        one.vault.change_passphrase(PASS, WEAK)
    one.vault.change_passphrase(PASS, OTHER)  # another strong one is fine
    assert one.sync.run().state == "synced" and blob_of(repo) == one.file.read_bytes()


def test_opening_an_older_version_takes_nothing_from_the_repository(
    one: Computer, repo: Path
) -> None:
    one.set_up(repo)
    first = one.vault.versions()[-1]
    add(one.vault, "a")
    one.sync.run()
    one.vault.unlock(PASS, version=first.name)
    assert one.titles() == []
    add(one.vault, "b", "Bank")
    one.vault.lock()
    assert one.sync.run().reason == "unlock" and commits(repo) == 2  # not simply sent
    one.vault.unlock(PASS)
    status = one.sync.run()
    assert status.state == "synced" and status.notice == "older_copy"
    assert one.titles() == ["Bank", "Shop"]


def test_an_older_version_with_a_weak_passphrase_is_not_sent(one: Computer, repo: Path) -> None:
    one.vault.create(WEAK)
    [weak] = one.vault.versions()
    one.vault.change_passphrase(WEAK, PASS)
    one.sync.connect(one.vault.me, str(repo), understood=True)
    one.sync.run()
    one.vault.unlock(WEAK, version=weak.name)
    assert one.sync.run().reason == "passphrase" and commits(repo) == 1
    assert one.sync.bring_in(one.vault.me, PASS)  # back to the one that goes on
    assert one.sync.status().state == "synced" and commits(repo) == 1


def test_an_older_vault_from_a_backup_does_not_replace_the_newer_one(
    one: Computer, repo: Path
) -> None:
    one.set_up(repo)
    old = one.file.read_bytes()
    add(one.vault, "a")
    one.sync.run()
    one.vault.lock()
    shutil.rmtree(one.file.parent)  # vault/ was lost, vault-sync/ is still there
    one.kept.mkdir(parents=True)
    one.file.write_bytes(old)
    newest = git(repo, "rev-parse", "main")
    assert one.sync.run().reason == "unlock"
    one.vault.unlock(PASS)
    assert one.sync.run().state == "synced" and one.titles() == ["Shop"]
    assert git(repo, "rev-parse", "main") == newest


def test_the_recovery_file_is_never_sent(one: Computer, repo: Path) -> None:
    one.set_up(repo)
    (one.root / "vault" / "vault_recovery.json").write_text('{"questions": 1}', encoding="utf-8")
    add(one.vault, "a")
    assert one.sync.run().state == "synced"
    names = git(repo, "log", "--all", "--format=", "--name-only").split()
    assert set(names) == {"vault.age", "README.md"}
    assert not list((one.root / "vault-sync").rglob("*recovery*"))


def test_a_merge_keeps_the_way_back_in(one: Computer, two: Computer, repo: Path) -> None:
    setup = Setup(
        "sam@mail.example", ("First street?", "First teacher?", "Best cake?"),
        ("Acornlane", "Mossfield", "Rhubarb"),
    )  # fmt: skip
    ways = [VaultRecovery(c.vault, SealedBox()) for c in (one, two)]
    pair(one, two, repo)
    code = ways[0].begin(one.vault.me, PASS, setup)
    ways[0].confirm(one.vault.me, code)
    add(two.vault, "y", "Only two")
    two.sync.run()
    add(one.vault, "x", "Only one")
    assert one.sync.run().state == "synced"
    assert ways[0].info(one.vault.me).state == "on"
    two.vault.change_passphrase(PASS, OTHER)
    two.sync.run()
    assert two.sync.run().reason in (None, "passphrase")
    one.sync.run()
    token = one.sync.bring_in(one.vault.me, OTHER) if one.sync.status().reason else None
    one.vault.me = Window(token) if token else one.vault.me
    two.sync.run()
    assert ways[0].info(one.vault.me).state == "on"  # it fits the newer passphrase as well
    one.vault.lock()
    ways[0].reset(Window(), code, setup.answers, "gravel-velvet-otter-basil-lantern-tulip")


def test_a_file_nobody_opened_here_waits_until_it_was(one: Computer, repo: Path) -> None:
    one.set_up(repo)
    other = one.another()
    other.unlock(PASS)
    add(other, "b")  # another program with the same data folder, which knows nothing of the sync
    one.vault.lock()
    assert one.sync.run().reason == "unlock"
    one.vault.unlock(PASS)
    assert one.sync.run().state == "synced"


# ----------------------------------------------------------- only the vault, nothing else
def test_the_repository_holds_the_vault_and_a_readme_only(one: Computer, repo: Path) -> None:
    one.set_up(repo)
    for i in range(3):
        add(one.vault, f"e{i}", f"Secret title {i}")
        one.sync.run()
    names = git(repo, "log", "--format=", "--name-only", "main").split()
    assert set(names) == {"vault.age", "README.md"} and commits(repo) == 4
    for commit in git(repo, "rev-list", "main").split():
        assert b"age-encryption.org" in blob_of(repo, commit)[:40]
    said = git(repo, "log", "--format=%an|%ae|%cn|%ce|%s|%b|%ad", "--date=format:%z", "main")
    assert set(filter(None, said.splitlines())) == {
        "Vault|vault@localhost|Vault|vault@localhost|Update||+0000"
    }


def test_a_readme_that_is_there_already_is_kept(one: Computer, repo: Path) -> None:
    put(repo, {"README.md": b"# My vault\n"})
    assert one.set_up(repo).state == "synced"
    assert git(repo, "show", "main:README.md") == "# My vault"


@pytest.mark.parametrize("name", ["notes.txt", ".gitattributes", "vault.age.bak", "Vault.age"])
def test_anything_else_in_the_repository_stops_it(one: Computer, repo: Path, name: str) -> None:
    one.set_up(repo)
    put(repo, {"vault.age": one.file.read_bytes(), name: b"x"})
    add(one.vault, "a")
    before = git(repo, "rev-parse", "main")
    status = one.sync.run()
    assert (status.state, status.reason) == ("problem", "other_content")
    assert git(repo, "rev-parse", "main") == before


def test_a_repository_used_for_something_else_before_is_refused(one: Computer, repo: Path) -> None:
    one.vault.create(PASS)
    put(repo, {"main.py": b"print()"})
    put(repo, {"README.md": b"x"})  # cleaned up, but the history is another project's
    for call in (one.sync.look, lambda *a: one.sync.connect(*a, understood=True)):
        with pytest.raises(VaultSyncError) as err:
            call(one.vault.me, str(repo))
        assert err.value.reason == "other_content"
    assert one.sync.status().state == "off"
    assert [p.name for p in (one.root / "vault-sync").iterdir() if p.name[0] != "."] == []


def test_a_second_branch_or_a_link_named_like_the_vault_stops_it(one: Computer, repo: Path) -> None:
    one.set_up(repo)
    put(repo, {"README.md": b"x"}, "other")
    assert one.sync.run().reason == "other_content"
    git(repo, "update-ref", "-d", "refs/heads/other")
    assert one.sync.run().state == "synced"
    sha = git(repo, "hash-object", "-w", "--stdin", data=b"/etc/passwd")
    tree = git(repo, "mktree", data=f"120000 blob {sha}\tvault.age\n".encode())
    git(repo, "update-ref", "refs/heads/main", git(repo, "commit-tree", tree, "-m", "x"))
    assert one.sync.run().reason == "other_content"


def test_a_file_that_only_a_merge_brought_is_found(one: Computer, repo: Path) -> None:
    one.vault.create(PASS)
    vault = one.file.read_bytes()
    first = put(repo, {"README.md": b"x"})
    put(repo, {"README.md": b"y"})
    sha = git(repo, "hash-object", "-w", "--stdin", data=b"private")
    tree = git(repo, "mktree", data=f"100644 blob {sha}\tdiary.txt\n".encode())
    both = git(repo, "commit-tree", tree, "-p", "main", "-p", first, "-m", "x")
    clean = put(repo, {"vault.age": vault, "README.md": b"z"})
    # and only a merge took it away again
    last = git(repo, "commit-tree", f"{clean}^{{tree}}", "-p", clean, "-p", both, "-m", "x")
    git(repo, "update-ref", "refs/heads/main", last)
    with pytest.raises(VaultSyncError) as err:
        one.sync.look(one.vault.me, str(repo))
    assert err.value.reason == "other_content"


def test_what_was_refused_does_not_stay_here(
    one: Computer, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    one.set_up(repo)
    own = one.root / "vault-sync"
    size = vault_git._size(own)
    file = one.file.read_bytes()
    put(repo, {"vault.age": file, "big.bin": os.urandom(3_000_000)})
    assert one.sync.run().reason == "other_content"
    assert vault_git._size(own) < size + 10_000
    put(repo, {"vault.age": file, "README.md": b"x"})  # taken out again, but it is in the history
    with monkeypatch.context() as small:
        small.setattr(vault_git, "MAX_LATER", 1_000_000)
        assert one.sync.run().reason == "too_big"
    assert vault_git._size(own) < size + 10_000
    assert one.sync.run().state == "synced"  # the last common state is still known


def test_a_trial_that_was_killed_is_cleaned_up(one: Computer, repo: Path) -> None:
    one.vault.create(PASS)
    left = one.root / "vault-sync" / "new-killed"
    left.mkdir(parents=True)
    (left / "x").write_text("x", encoding="utf-8")
    one.sync.look(one.vault.me, str(repo))
    assert not left.exists()


# --------------------------------------------------------------------- the address
def test_addresses_that_are_refused(tmp_path: Path) -> None:
    data, code = tmp_path / "data", tmp_path / "code"
    code.mkdir()
    for args in (("init", "-q", "."), ("remote", "add", "origin", "git@git.example:me/app.git")):
        git(code, *args)
    secret = "hunter2-9d1c"
    for address in (
        "", "-oProxyCommand=x", "ext::sh -c x", "http://git.example/me/v.git",
        "git://git.example/v", f"https://me:{secret}@git.example/v.git",
        f"https://{secret}@git.example/v.git", f"https://git.example/v.git?token={secret}",
        "relative/folder", "ssh://-oProxyCommand=x/v", "git@git.example:-x/v.git", "file://host/x", "https://git.example",
        "a\nb:c", str(data / "x"), str(tmp_path), str(code), str(code / "sub"), f"file://{code}",
        "https://git.example/me/app", "ssh://git@git.example/me/app.git", "git@GIT.example:me/app",
    ):  # fmt: skip
        with pytest.raises(VaultSyncAddressError) as err:
            check_address(address, data, code)
        assert secret not in str(err.value) and "git.example" not in str(err.value)
    for address in (
        "git@git.example:me/vault.git", "ssh://git@git.example:2222/me/vault.git",
        "https://git.example/me/vault.git", str(tmp_path / "usb" / "vault.git"),
    ):  # fmt: skip
        assert check_address(address, data, code) == address


def test_the_apps_own_folder_is_refused_as_the_other_place(one: Computer) -> None:
    one.vault.create(PASS)
    for place in (REPO_ROOT, one.root / "vault"):
        with pytest.raises(VaultSyncAddressError):
            one.sync.look(one.vault.me, str(place))


def test_the_address_is_in_no_log_error_note_or_status(
    one: Computer, repo: Path, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    one.set_up(repo)
    repo.rename(tmp_path / "away")
    status = one.sync.run()
    assert status.reason == "not_found"
    gone = tmp_path / "remote-7f3a-gone.git"
    with pytest.raises(VaultSyncError) as err:
        one.sync.look(one.vault.me, str(gone))
    state = (one.root / "vault-sync" / "state.json").read_text()
    for text in (caplog.text, repr(status), str(err.value), repr(err.value), state):
        assert "remote-7f3a" not in text and str(tmp_path) not in text
    assert err.value.__cause__ is None


def test_what_git_says_becomes_one_of_our_texts() -> None:
    for said, reason in {
        "fatal: unable to access 'https://x/': Could not resolve host: x": "offline",
        "ssh: connect to host x port 22: Connection refused": "offline",
        "git@x: Permission denied (publickey).": "no_access",
        "fatal: could not read Username for 'https://x': terminal prompts disabled": "no_access",
        "Host key verification failed.": "host_key",
        "ERROR: Repository not found.": "not_found",
        "! [rejected] a -> main (fetch first)": "busy",
        "! [remote rejected] a -> main (protected branch hook declined)": "refused",
        "something new": "failed",
    }.items():
        assert vault_git._explain(said) == reason, said


def test_public_is_told_only_when_the_server_itself_answers_anybody(
    one: Computer, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = one.root / "vault-sync"
    calls: list[tuple[list[str], dict[str, str]]] = []
    answer: list[str | None] = [None]

    def fake(args: list[str], **kw: object) -> bytes:
        calls.append((args, kw["env"]))  # type: ignore[arg-type]
        if answer[0]:
            raise VaultSyncError(answer[0])
        return b""

    monkeypatch.setattr(one.remote, "_address", lambda _repo: "https://git.example/me/vault.git")
    monkeypatch.setattr(one.remote._git, "run", fake)
    monkeypatch.setenv("SSH_AUTH_SOCK", "/agent")
    assert one.remote.is_public(folder) is True
    args, env = calls[0]
    assert "credential.helper=" in args and "SSH_AUTH_SOCK" not in env  # without any login
    assert env["HOME"] != os.environ["HOME"] and env["GIT_CONFIG_GLOBAL"] == os.devnull
    for answer[0], known in (("no_access", False), ("offline", None)):
        assert one.remote.is_public(folder) is known
    monkeypatch.setattr(one.remote, "_address", lambda _repo: "git@git.example:me/vault.git")
    before = len(calls)
    assert one.remote.is_public(folder) is None and len(calls) == before  # nobody else is asked


# ------------------------------------------------------------------ how git is run
def test_git_gets_a_clean_environment_and_can_ask_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("GIT_DIR", "GIT_SSH_COMMAND", "GIT_CONFIG_COUNT", "GIT_TRACE", "PPOS_API_TOKEN"):
        monkeypatch.setenv(name, "1")
    monkeypatch.setenv("SSH_AUTH_SOCK", "/agent")
    env = clean_env()
    assert not {"GIT_DIR", "GIT_SSH_COMMAND", "GIT_CONFIG_COUNT", "PPOS_API_TOKEN"} & set(env)
    assert env["GIT_TERMINAL_PROMPT"] == "0" and env["GIT_ASKPASS"] == ""
    assert env["GIT_ALLOW_PROTOCOL"] == "https:ssh:file" and env["GIT_TRACE"] == "0"
    assert env["SSH_AUTH_SOCK"] == "/agent"  # the owner's own key does the login


def test_ssh_uses_the_owners_command_but_never_asks(one: Computer) -> None:
    config = Path(os.environ["HOME"]) / ".gitconfig"
    config.write_text('[core]\n\tsshCommand = "ssh -i ~/.ssh/vault"\n', encoding="utf-8")
    command = one.remote._login_env()["GIT_SSH_COMMAND"]
    assert command.startswith("ssh -i ~/.ssh/vault ") and "BatchMode=yes" in command


@pytest.mark.skipif(not POSIX, reason="shell scripts")
def test_hooks_filters_and_helpers_of_the_repository_never_run(
    one: Computer, repo: Path, tmp_path: Path
) -> None:
    one.set_up(repo)
    trap, script = tmp_path / "trapped", tmp_path / "trap.sh"
    script.write_text(f"#!/bin/sh\ntouch '{trap}'\n", encoding="utf-8")
    script.chmod(0o700)
    own = one.root / "vault-sync" / "repo.git"
    (own / "hooks").mkdir(exist_ok=True)
    for name in ("pre-push", "reference-transaction", "post-commit"):
        (own / "hooks" / name).write_bytes(script.read_bytes())
        (own / "hooks" / name).chmod(0o700)
    add(one.vault, "a")
    assert one.sync.run().state == "synced"
    good = (own / "config").read_text(encoding="utf-8")
    for extra in (
        f'[credential]\n\thelper = "{script}"\n', f"[core]\n\tfsmonitor = {script}\n",
        f'[include]\n\tpath = "{script}"\n', f'[remote "origin"]\n\tuploadpack = {script}\n',
        f'[remote "origin"]\n\turl = {tmp_path}\n',
    ):  # fmt: skip
        (own / "config").write_text(good + extra, encoding="utf-8")
        assert one.sync.run().reason == "set_up", extra
    assert not trap.exists()
    (own / "config").write_text(good, encoding="utf-8")
    assert one.sync.run().state == "synced"


@pytest.mark.skipif(not POSIX, reason="shell scripts")
def test_a_git_that_hangs_is_ended_with_everything_it_started(
    one: Computer, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = tmp_path / "bin"
    fake.mkdir()
    pid = tmp_path / "pid"
    # only our own call is noted: a background thread of an earlier test may find this git as well
    script = f'#!/bin/sh\nsleep 60 &\ncase "$*" in *our-own-call*) echo $! > {pid};; esac\nwait\n'
    (fake / "git").write_text(script, encoding="utf-8")
    (fake / "git").chmod(0o700)
    monkeypatch.setenv("PATH", f"{fake}:{os.environ['PATH']}")
    started = time.monotonic()
    with pytest.raises(VaultSyncError) as err:
        one.remote._git.run(["fetch", "our-own-call"], timeout=0.5)
    assert err.value.reason == "timeout" and time.monotonic() - started < 10
    child = int(pid.read_text())
    for _ in range(50):  # a zombie may stay until init collects it
        try:
            state = Path(f"/proc/{child}/stat").read_text().rsplit(")", 1)[1].split()[0]
        except OSError:
            break
        if state == "Z":
            break
        time.sleep(0.1)
    else:
        pytest.fail("still running")


def test_without_git_it_says_so(one: Computer, repo: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    one.set_up(repo)
    monkeypatch.setenv("PATH", str(one.root))
    assert one.sync.run().reason == "no_git"


# ----------------------------------------------------------------- offline, pause, leave
def test_offline_a_save_works_and_is_sent_later(one: Computer, repo: Path, tmp_path: Path) -> None:
    one.set_up(repo)
    repo.rename(tmp_path / "away")
    add(one.vault, "a")
    assert one.sync.run().state == "problem"
    assert one.titles() == ["Shop"]
    (tmp_path / "away").rename(repo)
    one.vault.lock()  # sending needs no passphrase
    assert one.sync.run().state == "synced" and blob_of(repo) == one.file.read_bytes()


def test_a_save_never_waits_for_a_sync(
    one: Computer, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    one.set_up(repo)
    inside, go = threading.Event(), threading.Event()
    fetch = one.remote.fetch

    def slow(*a, **kw):  # type: ignore[no-untyped-def]
        inside.set()
        assert go.wait(20)
        return fetch(*a, **kw)

    monkeypatch.setattr(one.remote, "fetch", slow)
    thread = threading.Thread(target=one.sync.run)
    thread.start()
    assert inside.wait(10)
    try:
        add(one.vault, "a")  # while the other place does not answer
        assert one.sync.status().state == "running"
        with pytest.raises(v.VaultBusyError):  # and a second sync is not started
            one.sync.run()
    finally:
        go.set()
        thread.join(20)
    assert blob_of(repo) == one.file.read_bytes()


@pytest.mark.parametrize("restart", [False, True])
@pytest.mark.parametrize("moment", ["both places have the same", "sent", "first copy sent"])
def test_a_new_passphrase_in_the_middle_of_a_run_is_sent_by_the_next(
    one: Computer,
    repo: Path,
    tmp_path: Path,
    clock: FixedClock,
    monkeypatch: pytest.MonkeyPatch,
    moment: str,
    restart: bool,
) -> None:
    """It asked for "the other passphrase" for ever: the run noted the file it had seen as the
    newest, over the one that was saved meanwhile."""
    if moment == "first copy sent":
        one.vault.create(PASS)
        one.sync.connect(one.vault.me, str(repo), understood=True)
    else:
        one.set_up(repo)
        if moment == "sent":
            add(one.vault, "a")
    agreed, done = one.remote.agreed, []

    def slow(commit: str) -> None:
        agreed(commit)
        if not done:
            done.append(commit)
            one.vault.change_passphrase(PASS, OTHER)

    monkeypatch.setattr(one.remote, "agreed", slow)
    one.sync.run()
    assert done
    if restart:  # what this run of the app remembers is gone
        one = Computer(tmp_path / "one", clock)
        one.vault.unlock(OTHER)
    after = one.sync.run()
    assert (after.state, after.reason) == ("synced", None)
    assert blob_of(repo) == one.file.read_bytes()


def test_it_runs_by_itself_after_a_start_and_after_a_save(
    one: Computer, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name in ("AFTER_SAVE", "AFTER_START", "AFTER_UNLOCK"):
        monkeypatch.setattr(service, name, 0.05)
    one.set_up(repo)
    add(one.vault, "a")
    time.sleep(0.3)
    assert commits(repo) == 1  # a command never sends by itself; the running app does

    def sent(count: int) -> bool:
        until = time.monotonic() + 20
        while time.monotonic() < until:
            if commits(repo) == count and one.sync.status().state == "synced":
                return True
            time.sleep(0.05)
        return False

    one.sync.start()
    assert sent(2)
    add(one.vault, "b")
    assert sent(3)
    one.sync.pause(True)
    add(one.vault, "c")
    time.sleep(0.3)
    assert commits(repo) == 3 and one.sync.status().state == "paused"
    with pytest.raises(ConflictError):
        one.sync.run()
    one.sync.pause(False)
    assert sent(4)


def test_disconnect_deletes_nothing(one: Computer, repo: Path) -> None:
    one.set_up(repo)
    add(one.vault, "a")
    one.sync.run()
    before = {p.name: p.read_bytes() for p in one.kept.iterdir()}
    one.sync.disconnect()
    assert one.sync.status().state == "off" and one.titles() == ["Shop"]
    assert {p.name: p.read_bytes() for p in one.kept.iterdir()} == before and commits(repo) == 2
    [aside] = (one.root / "vault-sync").glob("old-*.git")
    assert str(repo) not in (aside / "config").read_text()  # the address is forgotten
    assert git(aside, "rev-list", "--count", "agreed") == "2"
    one.vault.change_passphrase(PASS, WEAK)  # free again
    one.vault.change_passphrase(WEAK, PASS)
    one.sync.connect(one.vault.me, str(repo), understood=True)  # and it can be set up again
    assert one.sync.run().state == "synced"


def test_a_damaged_set_up_says_so_and_can_be_left(one: Computer, repo: Path) -> None:
    one.set_up(repo)
    (one.root / "vault-sync" / "state.json").write_text("{", encoding="utf-8")
    status = one.sync.status()
    assert (status.state, status.reason) == ("problem", "set_up")  # never a silent "off"
    add(one.vault, "a")  # a save still works
    one.sync.disconnect()
    assert one.sync.status().state == "off"


@pytest.mark.skipif(not POSIX, reason="POSIX rights")
def test_the_folder_is_private(one: Computer, repo: Path) -> None:
    one.set_up(repo)
    assert stat.S_IMODE((one.root / "vault-sync").stat().st_mode) == 0o700


def test_no_backup_carries_the_set_up(one: Computer, repo: Path) -> None:
    one.set_up(repo)
    settings = Settings(local_data_dir=one.root)
    build_container(settings)
    backup = create_backup(settings)
    with tarfile.open(backup.path) as tar:
        names = tar.getnames()
    assert any(n.endswith("vault/vault.age") for n in names)
    assert not any("vault-sync" in n for n in names)
    add(one.vault, "later")
    restore_backup(settings, backup.path, force=True)  # and a restore leaves it as it is
    one.vault.unlock(PASS)
    assert one.titles() == ["Shop"]
    assert one.sync.run().state == "synced" and commits(repo) == 2


# ------------------------------------------------------------------- two computers
def test_a_second_computer_starts_from_the_repository(
    one: Computer, two: Computer, repo: Path
) -> None:
    one.set_up(repo)
    add(one.vault, "a")
    one.sync.run()
    with pytest.raises(v.WrongPassphraseError):
        two.join(repo, OTHER)
    assert not two.file.exists() and two.sync.status().state == "off"
    assert two.vault.status().state == "none"  # nothing is left behind
    two.join(repo)
    assert two.titles() == ["Shop"] and two.sync.status().state == "synced"
    assert two.vault.status().versions == []  # it counts as ours
    add(two.vault, "b", "Bank")
    assert two.sync.run().state == "synced"
    assert one.sync.run().state == "synced" and one.titles() == ["Bank", "Shop"]
    assert one.file.read_bytes() == two.file.read_bytes() == blob_of(repo)
    with pytest.raises(ConflictError):  # never over a vault that is there
        one.join(repo)


def test_starting_from_an_empty_repository_is_refused(two: Computer, repo: Path) -> None:
    with pytest.raises(ConflictError, match="no vault"):
        two.join(repo)
    assert two.vault.status().state == "none"


def pair(one: Computer, two: Computer, repo: Path) -> None:
    one.set_up(repo)
    add(one.vault, "a")
    one.sync.run()
    two.join(repo)


def test_newer_there_waits_until_the_vault_is_open(
    one: Computer, two: Computer, repo: Path
) -> None:
    pair(one, two, repo)
    add(two.vault, "b", "Bank")
    two.sync.run()
    one.vault.lock()
    before = one.file.read_bytes()
    status = one.sync.run()
    assert (status.state, status.reason) == ("waiting", "unlock")
    assert one.file.read_bytes() == before  # not adopted silently
    kept = [p for p in one.kept.iterdir() if p.read_bytes() == blob_of(repo)]
    assert [p.name.endswith(".outside.age") for p in kept] == [True]  # but it is kept already
    one.vault.unlock(PASS)
    assert one.sync.run().state == "synced" and one.titles() == ["Bank", "Shop"]


def test_both_changed_is_merged_and_nothing_is_lost(
    one: Computer, two: Computer, repo: Path
) -> None:
    pair(one, two, repo)
    one.vault.update("a", 1, v.Changes(secret="from-one"))
    add(one.vault, "x", "Only one")
    two.clock.advance(minutes=5)
    two.vault.update("a", 1, v.Changes(secret="from-two"))
    add(two.vault, "y", "Only two")
    assert two.sync.run().state == "synced"
    one.vault.lock()
    assert one.sync.run().reason == "unlock"
    one.vault.unlock(PASS)
    status = one.sync.run()
    assert status.state == "synced" and status.both_changed == ("a",)
    assert one.sync.status().both_changed == ()  # only for a window that has the vault open
    assert two.sync.run().state == "synced"
    for c in (one, two):
        assert c.titles() == ["Only one", "Only two", "Shop"]
        [kept] = c.vault.entry("a").fields
        values = {c.vault.reveal("a", "secret"), c.vault.reveal("a", f"field:{kept.id}")}
        assert values == {"from-one", "from-two"} and kept.value is None  # hidden
    assert one.file.read_bytes() == two.file.read_bytes() == blob_of(repo)
    assert git(repo, "rev-list", "--merges", "--count", "main") == "0"


def test_somebody_faster_at_the_same_moment_is_never_overwritten(
    one: Computer, two: Computer, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pair(one, two, repo)
    add(one.vault, "x", "Only one")
    add(two.vault, "y", "Only two")
    push, raced = one.remote.push, []

    def late(*a, **kw):  # type: ignore[no-untyped-def]
        if not raced:
            raced.append(two.sync.run().state)
        return push(*a, **kw)

    monkeypatch.setattr(one.remote, "push", late)
    before = git(repo, "rev-parse", "main")
    assert one.sync.run().state == "synced" and raced == ["synced"]
    assert one.titles() == ["Only one", "Only two", "Shop"]
    history = git(repo, "rev-list", "main").split()
    assert before in history and len(history) == 4  # every commit is still there


def test_no_push_is_ever_forced() -> None:
    source = Path(vault_git.__file__).read_text(encoding="utf-8")
    push = source.split('self._run(repo, "push"')[1].split("timeout")[0]
    assert "force" not in source.replace("Never with force", "") and "+" not in push
    assert "shell=True" not in source


def test_history_rewritten_there_is_not_followed_blindly(
    one: Computer, two: Computer, repo: Path
) -> None:
    pair(one, two, repo)
    old = blob_of(repo, "main~1")  # the state before the entry was added
    put(repo, {"vault.age": old, "README.md": b"x"}, fresh=True)
    one.vault.lock()
    assert one.sync.run().reason == "unlock"  # an old state is not adopted …
    one.vault.unlock(PASS)
    assert one.sync.run().state == "synced"
    assert one.titles() == ["Shop"] and blob_of(repo) == one.file.read_bytes()  # … ours is newer
    assert git(repo, "rev-list", "--count", "main") == "2"  # on top, not instead


@pytest.mark.parametrize("both", [False, True], ids=["theirs only", "both"])
def test_the_other_computer_changed_the_passphrase(
    one: Computer, two: Computer, repo: Path, both: bool
) -> None:
    pair(one, two, repo)
    two.vault.change_passphrase(PASS, OTHER)
    two.sync.run()
    if both:
        add(one.vault, "x", "Only one")
    assert one.sync.run().reason == "passphrase"
    before = one.file.read_bytes()
    with pytest.raises(v.WrongPassphraseError):
        one.sync.bring_in(one.vault.me, "not the right one at all")
    assert one.file.read_bytes() == before
    token = one.sync.bring_in(one.vault.me, OTHER)
    assert token  # from now on the vault has the newer passphrase
    assert one.sync.status().state == "synced"
    one.vault.lock()
    with pytest.raises(v.WrongPassphraseError):
        one.vault.unlock(PASS)
    one.vault.unlock(OTHER)
    assert one.titles() == (["Only one", "Shop"] if both else ["Shop"])
    assert two.sync.run().state == "synced"


def test_our_own_newer_passphrase_stays(one: Computer, two: Computer, repo: Path) -> None:
    pair(one, two, repo)
    add(two.vault, "y", "Only two")
    two.sync.run()
    one.vault.change_passphrase(PASS, OTHER)
    assert one.sync.run().reason == "passphrase"
    assert one.sync.bring_in(one.vault.me, PASS) is None  # the older one: ours is kept
    assert one.titles() == ["Only two", "Shop"] and one.sync.status().state == "synced"
    assert two.sync.run().reason == "passphrase"


def attacked(one: Computer, repo: Path, tmp_path: Path, clock: FixedClock) -> None:
    """Somebody with an old passphrase goes on from an old commit and puts that in the place."""
    old, elsewhere = git(repo, "rev-parse", "main~1"), tmp_path / "elsewhere.git"
    git(repo, "clone", "--quiet", "--bare", ".", str(elsewhere))
    git(elsewhere, "update-ref", "refs/heads/main", old)
    three = Computer(tmp_path / "three", clock)
    three.join(elsewhere)
    clock.advance(minutes=5)
    three.vault.update("a", 1, v.Changes(secret="set-by-attacker"))
    assert three.sync.run().state == "synced"
    put(repo, {"vault.age": blob_of(elsewhere), "README.md": b"x"}, fresh=True)


def test_a_copy_that_went_on_from_an_older_state_takes_nothing_away(
    one: Computer, two: Computer, repo: Path, tmp_path: Path, clock: FixedClock
) -> None:
    pair(one, two, repo)
    add(two.vault, "e2", "Made later")
    two.sync.run()
    one.sync.run()
    attacked(one, repo, tmp_path, clock)
    status = one.sync.run()
    assert status.state == "synced"
    assert one.titles() == ["Made later", "Shop"]
    assert status.notice == "older_copy"
    assert status.both_changed == ("a",)  # it looks different now: worth a look
    one.sync.seen()
    assert one.sync.status(details=True).notice is None


def test_an_old_passphrase_never_comes_back_by_a_sync(
    one: Computer, repo: Path, tmp_path: Path, clock: FixedClock
) -> None:
    one.set_up(repo)
    add(one.vault, "a")
    one.sync.run()
    one.vault.change_passphrase(PASS, OTHER)
    add(one.vault, "e2", "Made later")
    one.sync.run()
    attacked(one, repo, tmp_path, clock)
    assert one.sync.run().reason == "passphrase"
    assert one.sync.bring_in(one.vault.me, PASS) is None  # the owner typed the old one
    assert one.titles() == ["Made later", "Shop"]
    one.vault.lock()
    with pytest.raises(v.WrongPassphraseError):
        one.vault.unlock(PASS)
    one.vault.unlock(OTHER)
    assert one.sync.status().notice == "older_copy"
    assert one.sync.run().state == "synced" and blob_of(repo) == one.file.read_bytes()


@pytest.mark.skipif(not POSIX, reason="shell scripts")
def test_nothing_in_a_folder_repository_is_run(one: Computer, repo: Path, tmp_path: Path) -> None:
    trap = tmp_path / "trapped"
    script = f"#!/bin/sh\necho $0 >> '{trap}'\n"
    (repo / "myhooks").mkdir()
    for folder in ("hooks", "myhooks"):
        (repo / folder).mkdir(exist_ok=True)
        for name in (
            "pre-receive", "update", "post-receive", "post-update", "reference-transaction",
            "proc-receive", "push-to-checkout",
        ):  # fmt: skip
            (repo / folder / name).write_text(script, encoding="utf-8")
            (repo / folder / name).chmod(0o700)
    lent = bare(tmp_path / "lent.git")
    put(lent, {"README.md": b"x"})
    (repo / "objects" / "info").mkdir(exist_ok=True)
    (repo / "objects" / "info" / "alternates").write_text(f"{lent}/objects\n", encoding="utf-8")
    run = f"echo config >> '{trap}'"
    settings = (repo / "config").read_text(encoding="utf-8")
    (repo / "config").write_text(
        f'{settings}[core]\n\talternateRefsCommand = "{run}"\n\tfsmonitor = "{run}"\n'
        f'[uploadpack]\n\tpackObjectsHook = "{run}"\n[gc]\n\tauto = 1\n'
        f'\trecentObjectsHook = "{run}"\n[receive]\n\tprocReceiveRefs = refs\n',
        encoding="utf-8",
    )
    one.set_up(repo)
    for i in range(2):
        add(one.vault, f"e{i}")
        one.sync.run()
    assert not trap.exists(), trap.read_text()
    (repo / "config").write_text(settings, encoding="utf-8")
    (repo / "config").write_text(
        f"{settings}[core]\n\thooksPath = {repo}/myhooks\n", encoding="utf-8"
    )
    add(one.vault, "last")
    assert one.sync.run().state == "synced"
    assert not trap.exists(), trap.read_text()


# --------------------------------------------------------------- what is taken in
@pytest.mark.parametrize(
    ("blob", "reason"),
    [
        (b"not a vault", "damaged"),
        (HEAD.replace(b" 18\n", b" 23\n") + b"x" * 40, "costly"),
        (HEAD.replace(b"-> scrypt", b"-> X25519") + b"x" * 40, "damaged"),
    ],
    ids=["no age file", "too costly", "another recipient"],
)
def test_the_header_and_the_cost_are_checked_before_anything_else(
    one: Computer, repo: Path, blob: bytes, reason: str
) -> None:
    one.set_up(repo)
    versions = len(list(one.kept.iterdir()))
    put(repo, {"vault.age": blob, "README.md": b"x"})
    one.cipher.calls.clear()
    assert one.sync.run().reason == reason
    assert len(list(one.kept.iterdir())) == versions and one.cipher.calls == []


def test_a_copy_is_among_the_versions_before_it_is_opened(
    one: Computer, two: Computer, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pair(one, two, repo)
    add(two.vault, "b")
    two.sync.run()
    pulled = blob_of(repo)

    def stop(*_a: object, **_kw: object) -> bytes:
        assert any(p.read_bytes() == pulled for p in one.kept.iterdir())
        raise v.VaultFileError("damaged")

    monkeypatch.setattr(one.cipher, "decrypt", stop)
    assert one.sync.run().reason == "unreadable"
    assert one.titles() == ["Shop"]


def test_another_vault_in_the_repository_is_left_alone(
    one: Computer, two: Computer, repo: Path
) -> None:
    one.set_up(repo)
    there = blob_of(repo)
    two.vault.create(PASS)
    two.sync.connect(two.vault.me, str(repo), understood=True)
    here = two.file.read_bytes()
    assert two.sync.run().reason == "other_vault"
    assert blob_of(repo) == there and two.file.read_bytes() == here


def test_a_weak_save_waits_for_the_next_one(
    one: Computer, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    one.set_up(repo)
    encrypt = one.cipher.encrypt
    monkeypatch.setattr(
        one.cipher, "encrypt", lambda *a, **kw: encrypt(*a, **kw).replace(b" 18\n", b" 17\n", 1)
    )
    add(one.vault, "a")
    assert one.sync.run().reason == "weak_file" and commits(repo) == 1
    monkeypatch.undo()
    one.vault.add("b", v.EntryKind.LOGIN, login("Bank"))
    assert one.sync.run().state == "synced" and commits(repo) == 2


def test_a_missing_vault_file_is_never_answered_with_the_copy(one: Computer, repo: Path) -> None:
    one.set_up(repo)
    one.file.unlink()
    assert one.sync.run().reason == "no_file"
    assert not one.file.exists() and commits(repo) == 1


# -------------------------------------------------------------------- the paper sheet
def test_check_my_sheet(one: Computer) -> None:
    one.vault.create(PASS)
    one.vault.check_sheet(one.vault.me, PASS)
    with pytest.raises(v.WrongPassphraseError):
        one.vault.check_sheet(one.vault.me, OTHER)
    for _ in range(4):
        with pytest.raises(v.WrongPassphraseError):
            one.vault.check_sheet(one.vault.me, OTHER)
    with pytest.raises(v.VaultWaitError):  # a guess like any other
        one.vault.check_sheet(one.vault.me, PASS)
