"""Git for the vault's sync (docs/specs/vault.md, sections 7 and 15).

A bare repository of its own in ``<data>/vault-sync``: no files are ever checked out, so nothing
from the other place becomes a file, a hook or a filter here. Every commit is built from the
encrypted bytes directly and holds ``vault.age`` and a short README, nothing else.

Git runs with a fixed list of arguments, without a shell, a terminal or questions, with a cleaned
environment and time limits. The login is done by the owner's own SSH key or credential helper.
What git prints is only used to choose one of our own texts: it can contain the address.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import secrets
import shutil
import signal
import stat
import subprocess
import tempfile
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import asdict, replace
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

from ppos.application.ports import RemoteState, SyncNotes
from ppos.domain.secrets_vault import MAX_WORK, VaultBusyError
from ppos.domain.vault_sync import MIN_SENT_WORK, VaultSyncAddressError, VaultSyncError
from ppos.infrastructure.age_cipher import work_factor
from ppos.infrastructure.backup import VAULT_SYNC_DIR as FOLDER
from ppos.infrastructure.backup import _write_journal
from ppos.infrastructure.config import REPO_ROOT, is_inside

REPO = "repo.git"
NAME, README = "vault.age", "README.md"
MAX_VAULT = 64 * 1024 * 1024
MAX_README = 64 * 1024
MAX_FIRST, MAX_LATER = 1024**3, 256 * 1024**2  # bytes: with the whole history, and the news
LOOK = 0.3  # seconds between two looks at the size
NET_TIMEOUT, LOCAL_TIMEOUT = 120.0, 30.0  # seconds
PROBE_TIMEOUT = 20.0
README_TEXT = """\
# Encrypted vault

`vault.age` is an encrypted file in the open age format (https://age-encryption.org).
Open it on any computer with its passphrase: `age -d vault.age`

An app writes this repository. Please add nothing else to it.
"""
# What the app writes itself, and what `git init` writes on the systems we run on. Any other
# setting (a credential helper, a hook folder, an include) was put there by something else.
_OWN_SETTINGS = re.compile(
    r"core\.(repositoryformatversion|filemode|bare|ignorecase|precomposeunicode|symlinks"
    r"|logallrefupdates)|extensions\.(objectformat|refstorage)|remote\.origin\.url"
)
_SHA = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_PASSED_ON = (
    "HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR",
    "SSH_AUTH_SOCK", "DBUS_SESSION_BUS_ADDRESS", "GNUPGHOME", "SSL_CERT_FILE", "SSL_CERT_DIR",
    "http_proxy", "https_proxy", "HTTPS_PROXY", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
    "SYSTEMROOT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "PATHEXT",
)  # fmt: skip
_ALWAYS = (
    "--no-pager", "--literal-pathspecs", "--no-replace-objects",
    "-c", f"core.hooksPath={os.devnull}",
    "-c", "core.fsmonitor=false",
    "-c", "core.attributesFile=",
    "-c", "gc.auto=0", "-c", "maintenance.auto=false",  # nothing in the background, nothing pruned
    "-c", "fetch.fsckObjects=true", "-c", "fetch.recurseSubmodules=no",
    "-c", "push.followTags=false", "-c", "push.recurseSubmodules=no", "-c", "push.gpgSign=false",
    "-c", "http.lowSpeedLimit=100", "-c", "http.lowSpeedTime=30",
)  # fmt: skip

# Git's own words (LC_ALL=C), most telling first.
_SAID = (
    ("host_key", r"host key verification failed|remote host identification has changed"),
    ("no_access", r"permission denied|authentication failed|could not read (username|password)"
                  r"|terminal prompts disabled|invalid (username|credentials)|error: 40[13]"
                  r"|write access.*not granted|access denied|publickey"),
    ("not_found", r"repository.*not found|does not appear to be a git repository|error: 404"
                  r"|does not exist|no such file or directory"),
    ("busy", r"\[rejected\]|non-fast-forward|fetch first|stale info|cannot lock ref"
             r"|failed to update ref|incorrect old value"),
    ("refused", r"\[remote rejected\]|pre-receive hook declined|protected branch"),
    ("timeout", r"timed out|too slow|operation too slow"),
    ("offline", r"could not resolve|connection refused|network is unreachable|no route to host"
                r"|connection (reset|closed)|failed to connect|couldn't connect|temporary failure"
                r"|unable to access|hung up unexpectedly"),
)  # fmt: skip


def _explain(said: str) -> str:
    low = said.casefold()
    return next((reason for reason, words in _SAID if re.search(words, low)), "failed")


# -------------------------------------------------------------------- the address
_SCP = re.compile(r"(?:[A-Za-z0-9_][\w.+-]*@)?\[?[A-Za-z0-9][\w.:-]*\]?:(?![:/\\]{2}).+")


def check_address(address: str, data_dir: Path, code: Path = REPO_ROOT) -> str:
    """The address in the form git gets it, or a refusal that never repeats it."""
    address = address.strip()
    if not address:
        raise VaultSyncAddressError("enter the address of an empty private repository")
    if len(address) > 1000 or any((ch.isspace() and ch != " ") or ord(ch) < 32 or ch == "\x7f"
                                  for ch in address):  # fmt: skip
        raise VaultSyncAddressError("that address has characters or a length no address has")
    if address.startswith("-") or "::" in address.split("/")[0]:
        raise VaultSyncAddressError(_FORMS)
    if "://" in address:
        scheme = address.split("://", 1)[0].lower()
        try:
            url = urlsplit(address)
            host, user, password = url.hostname or "", url.username, url.password
            _ = url.port
        except ValueError:
            raise VaultSyncAddressError(_FORMS) from None
        if scheme == "file":
            if host or url.query or url.fragment or "%" in url.path:
                raise VaultSyncAddressError(_FORMS)
            return _check_folder(Path(url.path), data_dir, code)
        if scheme not in ("https", "ssh"):
            raise VaultSyncAddressError(
                "use an address that starts with https:// or ssh://: others are not protected"
                if scheme in ("http", "git", "ftp", "ftps")
                else _FORMS
            )
        if password is not None or (scheme == "https" and user is not None):
            raise VaultSyncAddressError(
                "leave out the name and password before the @: Git's own saved login is used, and "
                "this app stores none"
            )
        if not host or host.startswith("-") or (user or "").startswith("-"):
            raise VaultSyncAddressError(_FORMS)
        if url.query or url.fragment or not url.path.strip("/") or " " in address:
            raise VaultSyncAddressError(_FORMS)
    elif address.startswith(("/", "~/")) or re.match(r"[A-Za-z]:[\\/]", address):
        return _check_folder(Path(address), data_dir, code)
    elif not _SCP.fullmatch(address) or " " in address or address.split(":", 1)[1][:1] == "-":
        raise VaultSyncAddressError(_FORMS)
    if _same_place(address) in {_same_place(a) for a in _addresses_of(code)}:
        raise VaultSyncAddressError(_OWN_CODE)
    return address


_FORMS = (
    "enter an address like git@host:me/vault.git, ssh://…, https://…, or the full path of a folder"
)
_OWN_CODE = "that is the repository of this app's own code: use a separate, private repository"


def _check_folder(path: Path, data_dir: Path, code: Path) -> str:
    with contextlib.suppress(RuntimeError):
        path = path.expanduser()
    if not path.is_absolute():
        raise VaultSyncAddressError(_FORMS)
    if is_inside(path, code) or is_inside(code, path):
        raise VaultSyncAddressError(_OWN_CODE)
    if is_inside(path, data_dir) or is_inside(data_dir, path):
        raise VaultSyncAddressError(
            "that folder belongs to this app's data: a second place must be somewhere else"
        )
    if any(str(path.resolve()) == str(Path(a).resolve())
           for a in _addresses_of(code) if a.startswith("/")):  # fmt: skip
        raise VaultSyncAddressError(_OWN_CODE)
    return str(path)


def _same_place(address: str) -> tuple[str, str]:
    """git@host:me/app.git and https://host/me/app are the same repository."""
    if "://" in address:
        with contextlib.suppress(ValueError):
            url = urlsplit(address)
            host, path = url.hostname or "", url.path
            return host.lower(), path.strip("/").removesuffix(".git").casefold()
    if ":" in address and not address.startswith("/"):
        host, path = address.rsplit("@", 1)[-1].split(":", 1)
        return host.lower(), path.strip("/").removesuffix(".git").casefold()
    return "", address.rstrip("/")


def _addresses_of(code: Path) -> list[str]:
    """Where this app's own code comes from (none when it was not installed with git)."""
    if not (code / ".git").exists():
        return []
    try:
        out = _Runner().run(
            ["-C", str(code), "config", "--get-regexp", r"^remote\..*\.(url|pushurl)$"], ok=(0, 1)
        )
    except VaultSyncError:
        return []
    return [line.split(" ", 1)[1] for line in out.decode("utf-8", "replace").splitlines()
            if " " in line]  # fmt: skip


# ------------------------------------------------------------------- running git
def clean_env(**more: str) -> dict[str, str]:
    """Nothing of ``GIT_*`` is passed on, and nothing may ask a question."""
    env = {k: val for k in _PASSED_ON if (val := os.environ.get(k))}
    env.update(
        LC_ALL="C",
        GIT_TERMINAL_PROMPT="0",
        GIT_ASKPASS="",  # set but empty: stronger than ``core.askPass``
        SSH_ASKPASS_REQUIRE="never",
        GCM_INTERACTIVE="never",
        GIT_ALLOW_PROTOCOL="https:ssh:file",
        GIT_PROTOCOL_FROM_USER="0",
        GIT_OPTIONAL_LOCKS="0",
        GIT_NO_LAZY_FETCH="1",
        GIT_CEILING_DIRECTORIES=os.sep,
        GIT_TRACE="0",  # the owner's own settings could trace to a file, with the address
        GIT_TRACE2="0",
        GIT_TRACE2_EVENT="0",
        GIT_TRACE2_PERF="0",
    )
    env.update(more)
    return env


class _Runner:
    """One git at a time; ``cancel`` ends the one that runs and refuses the next until ``allow``."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._child: subprocess.Popen[bytes] | None = None
        self._stopped = False

    def allow(self) -> None:
        with self._lock:
            self._stopped = False

    def cancel(self) -> None:
        with self._lock:
            self._stopped = True
            if self._child is not None:
                _kill(self._child)

    def run(
        self,
        args: list[str],
        *,
        data: bytes | None = None,
        timeout: float = LOCAL_TIMEOUT,
        env: dict[str, str] | None = None,
        ok: tuple[int, ...] = (0,),
        grows: tuple[Path, int] | None = None,
    ) -> bytes:
        """``grows``: a folder this may add so many bytes to; it is ended when it wants more."""
        reason = "failed"
        size = _size(grows[0]) if grows else 0
        with self._lock:
            if self._stopped:
                raise VaultSyncError("failed")
            try:
                child = subprocess.Popen(  # noqa: S603 - a fixed list, no shell
                    ["git", *_ALWAYS, *args],  # noqa: S607 - the owner's own git
                    stdin=subprocess.DEVNULL if data is None else subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    env=clean_env() if env is None else env,
                    start_new_session=True,  # no terminal to ask in, and all of it can be ended
                    umask=0o077 if os.name == "posix" else -1,
                )
            except FileNotFoundError:
                reason, child = "no_git", None
            except OSError:
                child = None
            self._child = child
        if child is None:
            raise VaultSyncError(reason)
        try:
            until = time.monotonic() + timeout
            while True:
                left = until - time.monotonic()
                try:
                    out, err = child.communicate(data, min(left, LOOK) if grows else left)
                    break
                except subprocess.TimeoutExpired:
                    data = None  # it is kept by ``communicate``
                    if grows and _size(grows[0]) - size > grows[1]:
                        reason = "too_big"
                    elif time.monotonic() >= until:
                        reason = "timeout"
                    else:
                        continue
                _kill(child)
                with contextlib.suppress(subprocess.TimeoutExpired):
                    child.communicate(timeout=5)
                out = err = b""
                break
            if grows and reason == "failed" and _size(grows[0]) - size > grows[1]:
                reason = "too_big"
        finally:
            with self._lock:
                self._child = None
        if reason != "failed":
            raise VaultSyncError(reason)
        if child.returncode not in ok:
            raise VaultSyncError(_explain((out[-4000:] + err[-4000:]).decode("utf-8", "replace")))
        return out


def _size(folder: Path) -> int:
    total = 0
    for path in folder.rglob("*"):
        with contextlib.suppress(OSError):
            total += path.lstat().st_size
    return total


def _kill(child: subprocess.Popen[bytes]) -> None:
    with contextlib.suppress(OSError):
        if os.name == "posix":
            os.killpg(child.pid, signal.SIGKILL)  # also ssh and the credential helper
        else:
            child.kill()


# ------------------------------------------------------------------ the repository
class VaultGit:
    """Implements ``ports.VaultRemote``."""

    def __init__(self, data_dir: Path) -> None:
        self._data = data_dir
        self._dir = data_dir / FOLDER
        self._repo = self._dir / REPO
        self._git = _Runner()

    def folder(self) -> Path:
        """Made when needed: private, and never a link."""
        self._dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not stat.S_ISDIR(self._dir.lstat().st_mode):
            raise VaultSyncError("set_up")
        if os.name == "posix":
            self._dir.chmod(0o700)
        return self._dir

    @contextmanager
    def one_run(self, wait: float = 0.0) -> Iterator[None]:
        """One sync at a time, also between the app and `ppos vault sync`."""
        fd = os.open(self.folder() / ".lock", os.O_RDWR | os.O_CREAT, 0o600)
        try:
            _flock(fd, wait)
            self._git.allow()
            yield
        finally:
            _unlock(fd)

    def cancel(self) -> None:
        self._git.cancel()

    def _run(self, repo: Path, *args: str, **kw: object) -> bytes:
        return self._git.run(["--git-dir", str(repo), *args], **kw)  # type: ignore[arg-type]

    # ---------------------------------------------------------------- set up
    @contextmanager
    def trial(self, address: str) -> Iterator[Path]:
        """A new, empty repository that knows the address. It is removed again unless ``keep`` got
        it."""
        address = check_address(address, self._data)
        for left in self.folder().glob("new-*"):  # of a run that was killed; nobody else is here
            if left.is_dir() and not left.is_symlink():
                shutil.rmtree(left, ignore_errors=True)
        folder = Path(tempfile.mkdtemp(prefix="new-", dir=self.folder()))
        repo = folder / REPO
        try:
            self._git.run(["init", "--quiet", "--bare", "--template=", str(repo)])
            quoted = address.replace("\\", "\\\\").replace('"', '\\"')
            with (repo / "config").open("a", encoding="utf-8") as fh:  # not as an argument
                fh.write(f'[remote "origin"]\n\turl = "{quoted}"\n')
            yield repo
        finally:
            shutil.rmtree(folder, ignore_errors=True)

    def keep(self, trial: Path) -> None:
        """The trial becomes the repository; one from before is moved aside, never deleted."""
        self.leave()
        trial.replace(self._repo)

    def leave(self) -> None:
        """Forget the address and move the repository aside. Nothing in it is deleted, and the
        other place is not touched."""
        if not self._repo.exists():
            return
        with contextlib.suppress(VaultSyncError):
            self._run(self._repo, "config", "--unset-all", "remote.origin.url")
        stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
        self._repo.replace(self._dir / f"old-{stamp}-{secrets.token_hex(3)}.git")

    def is_public(self, trial: Path) -> bool | None:
        """Does the server itself answer without any login? Only an https address can say so; no
        other service is asked. None: not known."""
        if not self._address(trial).lower().startswith("https://"):
            return None
        with tempfile.TemporaryDirectory(
            prefix="new-", dir=self.folder()
        ) as nobody:  # no saved login, no netrc
            env = clean_env(
                HOME=nobody,
                GIT_CONFIG_GLOBAL=os.devnull,
                GIT_CONFIG_NOSYSTEM="1",
                USERPROFILE=nobody,
            )
            for name in ("XDG_CONFIG_HOME", "SSH_AUTH_SOCK", "DBUS_SESSION_BUS_ADDRESS"):
                env.pop(name, None)
            try:
                self._run(trial, "-c", "credential.helper=", "ls-remote", "origin",
                          env=env, timeout=PROBE_TIMEOUT)  # fmt: skip
            except VaultSyncError as exc:
                return False if exc.reason in ("no_access", "not_found") else None
        return True

    def _address(self, repo: Path) -> str:
        return self._settings(repo).get("remote.origin.url", "")

    def kind(self, trial: Path) -> str:
        """``ssh``, ``https`` or ``folder``: all the screen learns about the address."""
        address = self._address(trial)
        if address.lower().startswith("https://"):
            return "https"
        return "folder" if Path(address).is_absolute() else "ssh"

    def _settings(self, repo: Path) -> dict[str, str]:
        """The repository's own settings; anything the app did not write stops the sync."""
        if not (repo / "config").is_file():
            raise VaultSyncError("set_up")
        out = self._git.run(
            ["config", "--file", str(repo / "config"), "--no-includes", "--list", "-z"]
        )
        rows = [r.partition("\n") for r in out.decode("utf-8", "replace").split("\0") if r]
        if any(not _OWN_SETTINGS.fullmatch(name) for name, _, _ in rows):
            raise VaultSyncError("set_up")
        if len({name for name, _, _ in rows}) != len(rows):
            raise VaultSyncError("set_up")
        return {name: value for name, _, value in rows}

    # ------------------------------------------------------------ the other place
    def fetch(self, repo: Path | None = None, *, history: bool = False) -> RemoteState:
        """What the other place has now, checked. ``history``: also that it was never used for
        anything else."""
        if repo is not None:  # a trial: all of it is removed when it is refused
            return self._fetch(repo, MAX_FIRST, history=history)
        objects = self._repo / "objects"
        before = {p for p in objects.rglob("*") if p.is_file()}
        try:
            return self._fetch(self._repo, MAX_LATER, history=history)
        except BaseException:
            # What was refused does not stay. The last common state is among ``before``.
            with contextlib.suppress(VaultSyncError):
                self._forget_theirs()
            for path in objects.rglob("*"):
                if path not in before and path.is_file():
                    with contextlib.suppress(OSError):
                        path.unlink()
            raise

    def _forget_theirs(self) -> None:
        refs = self._run(self._repo, "for-each-ref", "--format=%(refname)", "refs/remotes/")
        for ref in refs.decode("utf-8", "replace").splitlines():
            self._run(self._repo, "update-ref", "--no-deref", "-d", ref)

    def _fetch(self, repo: Path, limit: int, *, history: bool) -> RemoteState:
        if not self._settings(repo).get("remote.origin.url"):
            raise VaultSyncError("set_up")
        self._run(repo, "fetch", *self._folder_only(repo, "upload-pack"), "--quiet",
                  "--prune", "--no-tags", "--no-write-fetch-head",
                  "origin", "+refs/heads/*:refs/remotes/origin/*",
                  env=self._login_env(), timeout=NET_TIMEOUT, grows=(repo, limit))  # fmt: skip
        out = self._run(repo, "for-each-ref", "--format=%(objectname) %(refname)",
                        "refs/remotes/origin/").decode("utf-8", "replace")  # fmt: skip
        refs = [line.split(" ", 1) for line in out.splitlines()]
        refs = [r for r in refs if r[1] != "refs/remotes/origin/HEAD"]
        if not refs:
            return RemoteState("main", None, None)
        if len(refs) > 1:
            raise VaultSyncError("other_content")
        tip, branch = refs[0][0], refs[0][1].removeprefix("refs/remotes/origin/")
        if history:
            commits = self._run(repo, "rev-list", tip)  # with -m: also what only a merge brought
            names = self._run(repo, "diff-tree", "--stdin", "-m", "-r", "--root", "--no-commit-id",
                              "--no-renames", "--name-only", "-z", data=commits)  # fmt: skip
            if not {n for n in names.split(b"\0") if n} <= {NAME.encode(), README.encode()}:
                raise VaultSyncError("other_content")
        return RemoteState(branch, tip, self._vault_at(repo, tip))

    def _folder_only(self, repo: Path, program: str) -> list[str]:
        """A folder's repository is served by a git on THIS computer, which would run the hooks and
        commands that lie in that folder. What we set with ``-c`` does not reach that git, so it is
        started with its own. (On a server it is the server's business.)"""
        if self.kind(repo) != "folder":
            return []
        return [f"--{program}=git {_SERVED} {program}"]

    def _login_env(self) -> dict[str, str]:
        """The owner's own ssh command, if there is one, but never with a question."""
        env = clean_env()
        own = self._git.run(["config", "--get", "core.sshCommand"], ok=(0, 1), env=env)
        ssh = own.decode("utf-8", "replace").strip() or "ssh"
        env["GIT_SSH_COMMAND"] = (
            f"{ssh} -oBatchMode=yes -oConnectTimeout=20 -oControlMaster=no -oForwardAgent=no"
            " -oClearAllForwardings=yes"
        )
        return env

    def _files(self, repo: Path, commit: str) -> dict[str, tuple[str, int]]:
        """Name -> object and size. Only the two plain files may be there."""
        out = self._run(repo, "ls-tree", "-z", "-l", commit).decode("utf-8", "replace")
        files = {}
        for row in filter(None, out.split("\0")):
            head, name = row.split("\t", 1)
            mode, kind, sha, size = head.split()
            limit = {NAME: MAX_VAULT, README: MAX_README}.get(name)
            if limit is None or mode != "100644" or kind != "blob" or int(size) > limit:
                raise VaultSyncError("other_content")
            files[name] = (sha, int(size))
        return files

    def _vault_at(self, repo: Path, commit: str) -> bytes | None:
        found = self._files(repo, commit).get(NAME)
        if found is None:
            return None
        blob = self._run(repo, "cat-file", "blob", found[0])
        work = work_factor(blob)  # before anything else is done with it
        if work is None:
            raise VaultSyncError("damaged")
        if work > MAX_WORK:
            raise VaultSyncError("costly")
        return blob

    def base(self) -> bytes | None:
        """The last vault file both places had."""
        try:
            sha = self._run(self._repo, "rev-parse", "--verify", "--quiet", _BASE, ok=(0, 1))
            commit = sha.decode().strip()
            return self._vault_at(self._repo, commit) if _SHA.fullmatch(commit) else None
        except VaultSyncError:
            return None

    def agreed(self, commit: str) -> None:
        """Both places have this state now."""
        self._run(self._repo, "update-ref", _BASE, commit)

    def push(self, blob: bytes, remote: RemoteState, now: float) -> str:
        """One new commit on top of what is there. Never with force: when somebody else was
        faster, it is refused ("busy") and nothing changed."""
        work = work_factor(blob)
        if work is None or not MIN_SENT_WORK <= work <= MAX_WORK:
            raise VaultSyncError("weak_file")
        repo = self._repo
        self._settings(repo)
        readme = self._files(repo, remote.tip).get(README) if remote.tip else None
        readme_sha = readme[0] if readme else self._store(README_TEXT.encode())
        rows = [f"100644 blob {readme_sha}\t{README}", f"100644 blob {self._store(blob)}\t{NAME}"]
        tree = self._sha(self._run(repo, "mktree", "-z", data=("\0".join(rows) + "\0").encode()))
        when = f"@{int(now)} +0000"  # not the owner's time zone
        env = clean_env(
            GIT_AUTHOR_NAME="Vault", GIT_AUTHOR_EMAIL="vault@localhost", GIT_AUTHOR_DATE=when,
            GIT_COMMITTER_NAME="Vault", GIT_COMMITTER_EMAIL="vault@localhost",
            GIT_COMMITTER_DATE=when,
        )  # fmt: skip
        parent = ["-p", remote.tip] if remote.tip else []
        commit = self._sha(self._run(repo, "commit-tree", tree, *parent, data=b"Update\n", env=env))
        self._run(repo, "push", *self._folder_only(repo, "receive-pack"),
                  "--quiet", "--no-verify", "origin",
                  f"{commit}:refs/heads/{remote.branch}",
                  env=self._login_env(), timeout=NET_TIMEOUT)  # fmt: skip
        self.agreed(commit)
        return commit

    def _store(self, blob: bytes) -> str:
        return self._sha(
            self._run(self._repo, "hash-object", "-w", "--stdin", "--no-filters", data=blob)
        )

    @staticmethod
    def _sha(out: bytes) -> str:
        sha = out.decode("ascii", "replace").strip()
        if not _SHA.fullmatch(sha):
            raise VaultSyncError("failed")
        return sha


_BASE = "refs/heads/agreed"
# A fixed text: git gives it to a shell, followed by the quoted path.
_SERVED = (
    f"-c core.hooksPath={os.devnull} -c core.alternateRefsCommand= -c core.fsmonitor=false"
    " -c receive.autogc=false -c receive.denyCurrentBranch=refuse"
)


class SyncNotesFile:
    """What the sync remembers, next to its repository. No address, no name, no passphrase."""

    def __init__(self, data_dir: Path) -> None:
        self._path = data_dir / FOLDER / "state.json"
        self._lock = threading.Lock()

    def read(self) -> SyncNotes:
        """Never set up: off. Damaged: on, with a problem; never a silent "off"."""
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                raise ValueError
            for name in ("last_ok", "last_try"):
                if data[name] is not None:
                    data[name] = datetime.fromisoformat(data[name])
            return SyncNotes(**data)
        except FileNotFoundError:
            return SyncNotes()
        except (OSError, ValueError, TypeError, KeyError):
            return SyncNotes(on=True, reason="set_up", damaged=True)

    def change(self, **values: object) -> SyncNotes:
        """Another copy of the app may write at the same moment: a short lock, read, replace."""
        with self._lock:
            if not self._path.parent.is_dir():  # never set up, or a restore swaps the folder now
                return SyncNotes()
            fd = os.open(self._path.with_name(".state-lock"), os.O_RDWR | os.O_CREAT, 0o600)
            try:
                _flock(fd, 5.0)
                notes = replace(self.read(), **values)  # type: ignore[arg-type]
                if not notes.damaged:
                    _write_journal(
                        self._path,
                        {k: x.isoformat() if isinstance(x, datetime) else x
                         for k, x in asdict(notes).items()},
                    )  # fmt: skip
                return notes
            finally:
                _unlock(fd)


def _flock(fd: int, wait: float) -> None:
    try:
        import fcntl
    except ImportError:  # not Linux or macOS: one running copy only
        return
    until = time.monotonic() + wait
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except OSError:
            if time.monotonic() >= until:
                break
        time.sleep(0.05)
    raise VaultBusyError


def _unlock(fd: int) -> None:
    """Not only by closing: a program that another thread starts at this moment holds a copy of
    the open file for an instant, and the lock with it."""
    with contextlib.suppress(ImportError, OSError):
        import fcntl

        fcntl.flock(fd, fcntl.LOCK_UN)
    os.close(fd)
