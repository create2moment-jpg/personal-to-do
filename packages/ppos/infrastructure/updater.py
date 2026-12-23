"""Updating from Settings (B-111): what this folder holds, what is new, and starting the update.

git runs only here and in ``update_job.py``: fixed argument lists (nothing a person typed), no
shell, no prompts, a time limit on every call. ``git fetch`` happens only in
:meth:`Updater.check`, which runs only when somebody asks for it.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

from ppos.infrastructure.backup import space_for_backup
from ppos.infrastructure.config import Settings
from ppos.infrastructure.db import free_space
from ppos.infrastructure.disk_space import MB, shown_size
from ppos.shared.errors import ConflictError

MAIN_BRANCH = "main"
# Free space wanted in the app folder: for the download, what it installs and a second build.
ROOM_FOR_APP = 500 * MB
MAX_CHANGES = 50
MAX_NOTES = 80
LOG_LINES = 200
STEPS: tuple[tuple[str, str], ...] = (
    ("check", "Checking the folder"),
    ("backup", "Saving a backup of your data"),
    ("download", "Downloading the new version"),
    ("deps", "Installing what it needs"),
    ("build", "Building the app"),
    ("stop", "Stopping the running version"),
    ("migrate", "Preparing your data"),
    ("start", "Starting the new version"),
)
_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def git_env() -> dict[str, str]:
    """An environment in which git and ssh never ask anything: they fail with a message instead."""
    return {
        **os.environ,
        "LC_ALL": "C",
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_ASKPASS": "",
        "SSH_ASKPASS": "",
        "GCM_INTERACTIVE": "never",
        "GIT_SSH_COMMAND": f"{os.environ.get('GIT_SSH_COMMAND') or 'ssh'} -oBatchMode=yes",
    }


def git(root: Path, *args: str, timeout: float = 20.0) -> tuple[int, str]:
    """(exit code, standard output; on failure what git said)."""
    try:
        done = subprocess.run(  # noqa: S603 - fixed arguments, no shell
            ["git", *args],  # noqa: S607
            cwd=root,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=timeout,
            env=git_env(),
            stdin=subprocess.DEVNULL,
            start_new_session=True,  # no terminal: ssh cannot ask for a passphrase there
        )
    except subprocess.TimeoutExpired:
        return 124, "timed out"
    except OSError as exc:
        return 127, str(exc)
    return done.returncode, (done.stdout if done.returncode == 0 else done.stderr).rstrip()


def changed_files(root: Path) -> list[str]:
    """Tracked files that were changed here (files git does not know about are fine)."""
    code, out = git(root, "status", "--porcelain", "--untracked-files=no")
    return [line[3:] for line in out.splitlines() if line.strip()] if code == 0 else []


def fetch_problem(said: str) -> str:
    low = said.lower()
    if "no space left" in low or "disk quota exceeded" in low:
        return "The disk is full, so nothing could be looked up. Free some space, then try again."
    if any(
        k in low
        for k in (
            "could not read username",
            "could not read password",
            "authentication failed",
            "permission denied",
            "repository not found",
            "access denied",
            "host key verification failed",
            "returned error: 403",
            "returned error: 401",
        )
    ):
        return (
            "No access to the place new versions come from (it is private). Sign in once in a "
            "terminal, in the app folder, with: git fetch. It must then work without asking."
        )
    if any(
        k in low
        for k in (
            "could not resolve",
            "unable to access",
            "connection refused",
            "connection timed out",
            "network is unreachable",
            "failed to connect",
            "timed out",
        )
    ):
        return "Could not reach the place new versions come from. Check the internet and try again."
    return "Could not look for new versions. In a terminal, in the app folder, run: git fetch"


def write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    tmp.replace(path)


def read_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def build_id(root: Path) -> str:
    """The version of the code in the folder, short ('' when it is not a git checkout)."""
    code, out = git(root, "rev-parse", "HEAD")
    return out[:10] if code == 0 else ""


class Updater:
    """One checkout and one data folder."""

    def __init__(
        self,
        root: Path,
        data_dir: Path,
        *,
        prefix: str | None = None,
        settings: Settings | None = None,  # where backups go, and how much one needs
    ) -> None:
        self.settings = settings
        self.root = root
        self.data_dir = data_dir
        self.prefix = prefix or sys.prefix
        self.running_build = build_id(root)
        self.state_dir = data_dir / "cache" / "update"  # not part of a backup
        self._fetching = threading.Lock()

    # ------------------------------------------------------------------ looking

    def _date(self, commit: str) -> str:
        code, out = git(self.root, "log", "-1", "--format=%cI", commit)
        return out if code == 0 else ""

    def _lock_path(self) -> Path | None:
        code, out = git(self.root, "rev-parse", "--absolute-git-dir")
        return Path(out) / "ppos-update.lock" if code == 0 else None

    def _not_here(self) -> str | None:
        """Why this install cannot update itself, whatever is new."""
        if os.name != "posix":
            return "Updating from here works on macOS and Linux only."
        if not (self.root / "commands" / "update.sh").is_file():
            return "The update scripts are missing in the app folder."
        if Path(self.prefix).resolve() != (self.root / ".venv").resolve():
            return (
                "This server was not started by the app's own start command (ppos), so it cannot "
                "be updated from here."
            )
        return None

    def status(self) -> dict[str, Any]:
        """What the folder holds, from what was last fetched: never goes to the network."""
        checked = read_json(self.state_dir / "checked.json")
        disk = build_id(self.root)
        out: dict[str, Any] = {
            "running_build": self.running_build,
            "running_date": self._date(self.running_build) if self.running_build else "",
            "folder_build": disk,
            "stale": bool(disk and self.running_build and disk != self.running_build),
            "checked_at": checked.get("at"),
            "check_problem": checked.get("problem"),
            "folder": str(self.root),
            "problem": None,
            "changed_files": [],
            "new_count": 0,
            "changes": [],
            "notes": [],
        }
        if not disk:
            out["problem"] = (
                "This copy of Personal OS was not installed with git, so it cannot update itself. "
                "Get the new version the way you got this one."
                if not (self.root / ".git").exists()
                else "git could not read the app folder. Is git installed?"
            )
            return out
        out["changed_files"] = changed_files(self.root)[:50]
        code, branch = git(self.root, "rev-parse", "--abbrev-ref", "HEAD")
        if code != 0 or branch == "HEAD":
            out["problem"] = (
                "The app folder is set to one particular version, so it does not get new ones. "
                f"In a terminal, in the app folder: git checkout {MAIN_BRANCH}"
            )
            return out
        if branch != MAIN_BRANCH:
            out["problem"] = (
                f"The app folder is on the side line “{branch}”. Updating from here only follows "
                f"“{MAIN_BRANCH}”. In a terminal, in the app folder: git checkout {MAIN_BRANCH}"
            )
            return out
        code, _ = git(self.root, "rev-parse", "--verify", "--quiet", "@{u}")
        if code != 0:
            out["problem"] = (
                "The app folder does not know where new versions come from. In a terminal, in the "
                f"app folder: git branch -u origin/{MAIN_BRANCH}"
            )
            return out
        code, counts = git(self.root, "rev-list", "--left-right", "--count", "HEAD...@{u}")
        ahead, behind = (int(x) for x in counts.split()) if code == 0 else (0, 0)
        out["new_count"] = behind
        if ahead and behind:
            out["problem"] = (
                "The app folder has changes of its own that the published version does not have, "
                "so it cannot be updated from here. Nothing was changed."
            )
        elif ahead:
            out["problem"] = "The app folder has changes of its own that are not published."
        out["changes"] = self._changes()
        out["notes"] = self._notes() if behind else []
        return out

    def _changes(self) -> list[dict[str, str]]:
        code, text = git(
            self.root,
            "log",
            "--first-parent",
            f"-{MAX_CHANGES}",
            "--format=%h%x1f%cI%x1f%s",
            "HEAD..@{u}",
        )
        out: list[dict[str, str]] = []
        for line in text.splitlines() if code == 0 else []:
            parts = line.split("\x1f", 2)
            if len(parts) == 3:
                title = parts[2].removeprefix("Merge: ")
                out.append(
                    {"id": parts[0], "date": parts[1], "title": title[:1].upper() + title[1:]}
                )
        return out

    def _notes(self) -> list[str]:
        """The lines the new version adds to CHANGELOG.md."""
        code, text = git(self.root, "diff", "--unified=0", "HEAD", "@{u}", "--", "CHANGELOG.md")
        if code != 0:
            return []
        added = [x[1:] for x in text.splitlines() if x.startswith("+") and not x.startswith("+++")]
        # headings without their Markdown marks
        return [x.lstrip("# ") if x.startswith("#") else x for x in added if x.strip()][:MAX_NOTES]

    def check(self) -> dict[str, Any]:
        """Ask for what is new (the only place that goes to the network), then :meth:`status`."""
        with self._fetching:
            if build_id(self.root):
                code, said = git(self.root, "fetch", "--quiet", timeout=60.0)
                write_json(
                    self.state_dir / "checked.json",
                    {"at": time.time(), "problem": None if code == 0 else fetch_problem(said)},
                )
        return self.status()

    # ------------------------------------------------------------------ the job

    def _busy(self) -> bool:
        lock = self._lock_path()
        if lock is None or os.name != "posix":
            return False
        import fcntl

        fd = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return True
        finally:
            os.close(fd)  # closing gives a lock we took back
        return False

    def job(self) -> dict[str, Any]:
        """The update that runs or ran last, with the end of its output."""
        state = read_json(self.state_dir / "state.json")
        if not state:
            return {"status": "idle"}
        if state.get("status") == "running" and not self._busy():
            state = read_json(self.state_dir / "state.json")  # it may have just finished
            if state.get("status") == "running":
                state.update(
                    status="failed",
                    message="The update was interrupted (the computer stopped?). Try again.",
                )
        try:
            with (self.state_dir / "update.log").open("rb") as f:
                f.seek(max(0, f.seek(0, os.SEEK_END) - 64_000))
                lines = f.read().decode("utf-8", errors="replace").splitlines()
            state["output"] = _ANSI.sub("", "\n".join(lines[-LOG_LINES:]))
        except OSError:
            state["output"] = ""
        return state

    def _no_room(self) -> str | None:
        """Plain words when a disk lacks the room for the backup or for the new version."""
        wanted = [(self.root, ROOM_FOR_APP)]
        if self.settings is not None:
            wanted.append((self.settings.backups_dir, space_for_backup(self.settings)))
        disks: dict[int, tuple[Path, int]] = {}  # the two may share one
        for folder, need in wanted:
            there = next(p for p in (folder, *folder.parents) if p.exists())
            device = there.stat().st_dev
            first, so_far = disks.get(device, (folder, 0))
            disks[device] = (first, so_far + need)
        for folder, need in disks.values():
            free = free_space(folder)
            if free is not None and free < need:
                return (
                    f"There is not enough room on the disk (the one with “{folder}”): an update "
                    f"wants {shown_size(need)} free, and there are {shown_size(free)}. Nothing was "
                    "downloaded or changed. Free some space, then try again."
                )
        return None

    def start(self, *, host: str, port: int, server_pid: int) -> dict[str, Any]:
        """Start the update as its own process (it outlives this server). Never twice at once."""
        why = self._not_here()
        now = self.status()
        if why or now["problem"]:
            raise ConflictError(why or now["problem"])
        if now["changed_files"]:
            raise ConflictError(
                "These files in the app folder were changed, so nothing was updated (nothing is "
                "thrown away): " + ", ".join(now["changed_files"][:10])
            )
        if full := self._no_room():  # before anything is written or downloaded
            raise ConflictError(full)
        lock = self._lock_path()
        assert lock is not None  # status() read the checkout
        import fcntl

        fd = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                raise ConflictError("An update is already running.") from None
            job_id = f"{int(time.time() * 1000):x}"
            state: dict[str, Any] = {
                "id": job_id,
                "status": "running",
                "steps": [{"key": k, "label": v, "state": "todo"} for k, v in STEPS],
                "message": None,
                "command": None,
                "backup": None,
                "from_build": now["folder_build"],
                "to_build": None,
            }
            self.state_dir.mkdir(parents=True, exist_ok=True)
            write_json(self.state_dir / "state.json", state)
            write_json(
                self.state_dir / "job.json",
                {
                    "root": str(self.root),
                    "data_dir": str(self.data_dir),
                    "host": host,
                    "port": port,
                    "server_pid": server_pid,
                },
            )
            with (self.state_dir / "update.log").open("wb") as log:
                proc = subprocess.Popen(  # noqa: S603 - our own program, fixed arguments
                    [
                        sys.executable,
                        "-m",
                        "ppos.infrastructure.update_job",
                        str(self.state_dir / "job.json"),
                        str(fd),
                    ],
                    cwd=self.root,
                    stdin=subprocess.DEVNULL,
                    stdout=log,
                    stderr=log,
                    pass_fds=(fd,),  # the lock goes with the job and is free when it ends
                    start_new_session=True,  # stopping the server does not stop it
                )
            threading.Thread(target=proc.wait, daemon=True).start()
        finally:
            os.close(fd)
        return self.job()
