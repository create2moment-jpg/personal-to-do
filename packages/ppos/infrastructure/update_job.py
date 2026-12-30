"""The update itself (B-111), run as its own process: ``python -m ppos.infrastructure.update_job``.

It only orders the steps; the work is done by the scripts in ``commands/``. Everything this process
needs is imported at its start: the folder changes under it.

Order: check, back up, download, then install and build the new version in a folder of its own
(``git worktree``, under the data folder's cache), while the app folder stays as it is. Only then is
the server stopped, the app folder moved forward to exactly the built commit (``merge --ff-only``),
its packages installed, the data prepared, the build swapped in and the new server started. If that
goes wrong before the data changed, the previous code and build come back, in a way that cannot
overwrite a file of the person's or drop a commit; when that is not certain, nothing is moved and
the page says what to do. The database is never taken back.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.request
from contextlib import closing
from pathlib import Path
from typing import Any

from ppos.infrastructure.backup import carried_files
from ppos.infrastructure.updater import (
    FETCH,
    GO_BACK,
    UPSTREAM,
    blocking_paths,
    git,
    git_env,
    is_at,
    read_json,
    switch_problem,
    write_json,
)

STEP_SECONDS = 1800.0
STOP_SECONDS = 45.0
START_SECONDS = float(os.environ.get("PPOS_UPDATE_START_SECONDS", "150"))
# when one of these differs, the Python packages have to be installed
PYTHON_FILES = ("requirements-dev.lock", "pyproject.toml")


def data_fingerprint(data: Path) -> str:
    """Changes when something a backup carries changed: every row of the database, and the name,
    size and time of each file."""
    seen = hashlib.sha256()
    db = data / "db" / "ppos.sqlite3"
    if db.is_file():
        with closing(sqlite3.connect(db, timeout=30)) as conn:
            tables = conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY 1")
            for (table,) in tables.fetchall():
                seen.update(f"\0{table}".encode())
                name = table.replace('"', '""')
                for row in conn.execute(f'SELECT * FROM "{name}"'):
                    seen.update(repr(row).encode("utf-8", errors="replace"))
    for path in carried_files(data):
        name = path.relative_to(data).as_posix()
        if name in ("config/server.json", "config/server.lock") or name.startswith("logs/"):
            continue  # written by every start
        stat = path.stat()
        seen.update(f"\0{name} {stat.st_size} {stat.st_mtime_ns}".encode())
    return seen.hexdigest()


class StepError(Exception):
    """A step failed; the message is for the person."""


class Job:
    def __init__(self, spec: dict[str, Any]) -> None:
        self.root = Path(spec["root"])
        self.data = Path(spec["data_dir"])
        self.host = str(spec["host"])
        self.port = int(spec["port"])
        self.server_pid = int(spec["server_pid"])
        self.state_dir = self.data / "cache" / "update"
        self.state = read_json(self.state_dir / "state.json")
        self.web = self.root / "apps" / "web"
        self.base = str(spec.get("base") or "")
        self.source = str(spec.get("source") or "")
        self.finish = bool(spec.get("finish"))
        self.old = ""  # the commit the app folder holds at the start
        self.target = ""  # the commit that gets built, and then moved to
        self.tree: Path | None = None
        self.moved = False  # did this job move the app folder
        self.aside: list[str] = []  # files of the person's that were moved out of the way

    # ------------------------------------------------------------------ telling

    def save(self) -> None:
        write_json(self.state_dir / "state.json", self.state)

    def mark(self, key: str, how: str) -> None:
        for step in self.state["steps"]:
            if step["key"] == key:
                step["state"] = how
        self.save()

    def say(self, text: str) -> None:
        print(f"== {text}", flush=True)

    # ------------------------------------------------------------------ doing

    def script(self, *args: str, at: Path | None = None) -> str:
        """Run one of commands/*.sh of the app folder (or of the new version's folder ``at``);
        its output goes to the log and is returned."""
        at = at or self.root
        cmd = ["bash", str(at / "commands" / args[0]), *args[1:]]
        cmd += ["--data-dir", str(self.data)]
        log = self.state_dir / "step.log"
        with log.open("wb") as out:
            proc = subprocess.Popen(  # noqa: S603 - our own scripts, fixed arguments
                cmd,
                cwd=at,
                stdin=subprocess.DEVNULL,
                stdout=out,
                stderr=subprocess.STDOUT,
                env={**git_env(), "PPOS_PORT": str(self.port), "PPOS_NO_AUTO_MIGRATE": "0"},
                start_new_session=True,
            )
            seen = 0
            end = time.monotonic() + STEP_SECONDS
            while True:
                code = proc.poll()
                text = log.read_bytes()
                sys.stdout.write(text[seen:].decode("utf-8", errors="replace"))
                sys.stdout.flush()
                seen = len(text)
                if code is not None:
                    break
                if time.monotonic() > end:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
                    raise StepError("A step took too long and was ended.")
                time.sleep(0.3)
        said = log.read_text(encoding="utf-8", errors="replace")
        if code != 0:
            raise StepError(said)
        return said

    def schema(self) -> tuple[int, int]:
        """(how many migrations, the newest one): to know whether the data was changed."""
        db = self.data / "db" / "ppos.sqlite3"
        if not db.is_file():
            return (0, 0)
        with closing(sqlite3.connect(db, timeout=30)) as conn:
            try:
                row = conn.execute(
                    "SELECT count(*), max(version) FROM schema_migrations"
                ).fetchone()
            except sqlite3.OperationalError as exc:
                if "no such table" in str(exc):
                    return (0, 0)
                raise
        return (int(row[0]), int(row[1] or 0))

    def port_free(self) -> bool:
        family = socket.AF_INET6 if ":" in self.host else socket.AF_INET
        with socket.socket(family, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind((self.host, self.port))
            except OSError:
                return False
        return True

    @staticmethod
    def alive(pid: int) -> bool:
        try:
            os.kill(pid, 0)
        except OSError:
            return False
        try:  # Linux: ended but not yet collected by its parent
            stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8", errors="replace")
            return stat.rsplit(")", 1)[1].split()[0] != "Z"
        except (OSError, IndexError):
            return True

    def stop_server(self) -> None:
        info = read_json(self.data / "config" / "server.json")
        if info.get("pid") != self.server_pid:
            raise StepError("The running server is no longer the one that started the update.")
        os.kill(self.server_pid, signal.SIGTERM)
        end = time.monotonic() + STOP_SECONDS
        while self.alive(self.server_pid) and time.monotonic() < end:
            time.sleep(0.2)
        if self.alive(self.server_pid):
            self.say("the server did not end by itself; ending it")
            os.kill(self.server_pid, signal.SIGKILL)
        end = time.monotonic() + 15
        while not self.port_free() and time.monotonic() < end:
            time.sleep(0.2)

    def serve_args(self) -> list[str]:
        args = ["--data-dir", str(self.data), "--port", str(self.port), "--host", self.host]
        return [*args, "--no-open"]  # the open page reloads itself

    def start_server(self) -> bool:
        """Start through commands/serve.sh, as `ppos` does, and wait until it answers."""
        with (self.state_dir / "server.log").open("ab") as out:
            proc = subprocess.Popen(  # noqa: S603 - our own script, fixed arguments
                ["bash", str(self.root / "commands" / "serve.sh"), *self.serve_args()],  # noqa: S607
                cwd=self.root,
                stdin=subprocess.DEVNULL,
                stdout=out,
                stderr=subprocess.STDOUT,
                env={**os.environ, "PPOS_PORT": str(self.port), "PPOS_NO_AUTO_MIGRATE": "0"},
                start_new_session=True,  # it stays when this job ends
            )
        host = f"[{self.host}]" if ":" in self.host else self.host
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # never a proxy
        end = time.monotonic() + START_SECONDS
        while proc.poll() is None and time.monotonic() < end:
            if read_json(self.data / "config" / "server.json").get("pid") == proc.pid:
                try:
                    with opener.open(f"http://{host}:{self.port}/healthz", timeout=2) as res:
                        if res.status == 200:
                            return True
                except OSError:
                    pass
            time.sleep(0.3)
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)  # ours, started just now
            proc.wait()
        tail = (self.state_dir / "server.log").read_text(encoding="utf-8", errors="replace")
        print(tail[-4000:], flush=True)
        return False

    def swap_web(self) -> None:
        new, live, old = (self.web / n for n in ("dist.next", "dist", "dist.old"))
        if not (new / "index.html").is_file():
            raise StepError("The new build is missing.")
        shutil.rmtree(old, ignore_errors=True)
        if live.exists():
            live.rename(old)
        new.rename(live)

    def unswap_web(self) -> None:
        live, old = self.web / "dist", self.web / "dist.old"
        if old.exists():
            shutil.rmtree(live, ignore_errors=True)
            old.rename(live)

    # ------------------------------------------------------------------ the folder

    def rev(self, name: str) -> str:
        code, out = git(self.root, "rev-parse", "--verify", f"{name}^{{commit}}")
        return out if code == 0 else ""

    def python_changed(self) -> bool:
        base = self.base or self.old
        code, _ = git(self.root, "diff", "--quiet", base, self.target, "--", *PYTHON_FILES)
        return code != 0

    def install_python(self) -> None:
        """Into the app's own environment, whatever the file times say."""
        (self.root / ".venv" / ".ppos-deps-stamp").unlink(missing_ok=True)
        self.script("update.sh", "--step", "python")

    def remove_tree(self) -> None:
        """Remove the folder a job built in: only one that a job made, under its own name."""
        note = self.state_dir / "tree.json"
        path = Path(str(read_json(note).get("path") or ""))
        if path.name.startswith("tree-") and path.parent.resolve() == self.state_dir.resolve():
            git(self.root, "worktree", "remove", "--force", str(path), timeout=300)
            if path.is_dir() and not path.is_symlink():
                shutil.rmtree(path, ignore_errors=True)  # its making was cut off
        note.unlink(missing_ok=True)

    def make_tree(self) -> None:
        self.tree = self.state_dir / f"tree-{self.state['id']}"
        write_json(self.state_dir / "tree.json", {"path": str(self.tree)})
        code, said = git(
            self.root, "worktree", "add", "--detach", str(self.tree), self.target, timeout=600
        )
        if code != 0:
            raise StepError(said)

    def move_aside(self) -> None:
        """Immediately before the old files are written: rename whatever sits where they go."""
        for name in blocking_paths(self.root, self.target, self.old):
            there = self.root / name
            kept = there.with_name(f"{there.name}.yours-{time.strftime('%Y%m%d-%H%M%S')}")
            while os.path.lexists(kept):
                kept = kept.with_name(f"{kept.name}x")
            there.rename(kept)
            self.aside.append(f"{name} is now {kept.relative_to(self.root).as_posix()}")
            self.say(f"moved aside: {self.aside[-1]}")

    def code_back(self) -> bool:
        """Move the app folder from the new version to the one it had. ``read-tree -m`` refuses to
        write over anything that differs, and ``main`` moves only if it is still exactly where this
        job put it, so no file of the person's and no commit can be lost. False: left as it is."""
        if not self.moved:
            return True
        try:
            if switch_problem(self.root, self.target, self.old):
                return False
        except Exception as exc:  # not certain is not at all
            print(exc, flush=True)
            return False
        git(self.root, "update-index", "-q", "--refresh", timeout=120)
        # noted first: cut off between the two commands below, the next start finishes the move
        note = self.state_dir / GO_BACK
        write_json(note, {"from": self.target, "to": self.old})
        try:
            self.move_aside()  # what appeared since the check: read-tree replaces an ignored file
        except Exception as exc:
            print(exc, flush=True)
            note.unlink(missing_ok=True)
            return False
        code, said = git(self.root, "read-tree", "-m", "-u", self.target, self.old, timeout=300)
        if code != 0:
            print(said, flush=True)
            if is_at(self.root, self.target):  # refused: nothing was written
                note.unlink(missing_ok=True)
            return False
        ref = "refs/heads/main"
        code, said = git(self.root, "update-ref", ref, self.old, self.target)
        if code != 0:
            print(said, flush=True)
            git(self.root, "read-tree", "-m", "-u", self.old, self.target, timeout=300)
            if is_at(self.root, self.target):
                note.unlink(missing_ok=True)
            return False
        note.unlink(missing_ok=True)
        self.moved = False
        self.say(f"the app folder is back on the previous version ({self.old[:10]})")
        return True

    # ------------------------------------------------------------------ the order

    def check(self) -> None:
        self.old = self.rev("HEAD")
        if problem := switch_problem(self.root, self.old, self.old):
            raise StepError(problem)
        self.remove_tree()  # left by an update that was cut off

    def backup(self) -> None:
        note = self.state_dir / "backup.json"
        seen, last = data_fingerprint(self.data), read_json(note)
        path = str(last.get("path") or "")
        if last.get("data") == seen and path and Path(path).is_file():
            self.say(f"nothing changed since the last backup: {path}")
            self.state["backup"] = path
            return
        said = self.script("backup.sh", "--label", "before-update")
        found = re.search(r"backup written: (.+?) \(\d+ files", said)
        self.state["backup"] = found.group(1) if found else None
        write_json(note, {"data": seen, "path": self.state["backup"]})

    def download(self) -> None:
        if self.finish:  # what is missing is in the folder already
            self.target = self.old
        else:
            code, said = git(self.root, *FETCH, timeout=300)
            if code != 0:
                print(said, flush=True)
                raise StepError(said)
            self.target = self.rev(UPSTREAM)
            code, _ = git(self.root, "merge-base", "--is-ancestor", self.old, self.target)
            if code != 0:
                raise StepError("The published version does not follow on from this one.")
        if problem := switch_problem(self.root, self.old, self.target):
            self.state["told"] = problem
            raise StepError(problem)
        self.make_tree()
        self.state["to_build"] = self.target[:10]

    def build(self) -> None:
        assert self.tree is not None
        self.script("update.sh", "--step", "build", at=self.tree)
        new = self.web / "dist.next"
        shutil.rmtree(new, ignore_errors=True)
        shutil.copytree(self.tree / "apps" / "web" / "dist.next", new)
        self.remove_tree()  # the build was all it is for

    def run(self) -> None:
        step = "check"
        reasons = {
            "check": "The app folder could not be read.",
            "backup": "Your data could not be backed up (is the disk full?), so nothing was done.",
            "download": "The new version could not be downloaded. Check the internet and your "
            "access, then try again.",
            "deps": "What the new version needs could not be installed. Check the internet and "
            "that Node.js is installed, then try again.",
            "build": "The new version could not be built. Try again later; the output says why.",
        }
        try:
            for step in ("check", "backup", "download", "deps", "build"):
                self.mark(step, "now")
                self.say(step)
                if step == "check":
                    self.check()
                elif step == "backup":
                    self.backup()
                elif step == "download":
                    self.download()
                elif step == "deps":
                    if self.python_changed():  # tried in the new folder first
                        self.script("update.sh", "--step", "deps", at=self.tree)
                else:
                    self.build()
                self.mark(step, "done")
            step = "stop"
            if problem := switch_problem(self.root, self.old, self.target):
                self.state["told"] = problem
                raise StepError(problem)
        except Exception as exc:  # neither the app folder nor the running server was touched
            print(exc, flush=True)
            told = self.state.pop("told", None) or (str(exc) if step == "check" else None)
            self.remove_tree()
            shutil.rmtree(self.web / "dist.next", ignore_errors=True)
            keeps = " The version you are using keeps running."
            self.fail(step, (told or reasons.get(step, "The update could not go on.")) + keeps)
            return
        self.switch()

    def switch(self) -> None:
        """Stop, move the folder, prepare the data, swap, start: the only part during which the
        app is away."""
        before = self.schema()
        step = "stop"
        python = False
        try:
            self.mark(step, "now")
            self.say(step)
            self.stop_server()
            self.mark(step, "done")
            step = "switch"
            self.mark(step, "now")
            self.say(step)
            python = self.python_changed()
            if problem := switch_problem(self.root, self.old, self.target):
                self.state["told"] = problem
                raise StepError(problem)
            if self.target != self.old:
                code, said = git(
                    self.root,
                    "merge",
                    "--ff-only",
                    "--no-overwrite-ignore",
                    "--quiet",
                    self.target,
                    timeout=600,
                )
                if code != 0:
                    raise StepError(said)
                self.moved = True
            if python:
                self.install_python()
            self.mark(step, "done")
            step = "migrate"
            self.mark(step, "now")
            self.say(step)
            self.script("update.sh", "--step", "migrate")
            self.mark(step, "done")
            step = "start"
            self.mark(step, "now")
            self.say(step)
            self.swap_web()
            os.utime(self.web / "dist" / "index.html")  # newer than the files just moved to
            if not self.start_server():
                raise StepError("The new version did not start.")
            self.mark(step, "done")
            shutil.rmtree(self.web / "dist.old", ignore_errors=True)
            if self.source:
                write_json(self.state_dir / "origin.json", {"address": self.source})
            self.state["status"] = "done"
            self.save()
            self.say("done")
        except Exception as exc:
            print(exc, flush=True)
            self.recover(step, before, python)

    def recover(self, step: str, before: tuple[int, int], python: bool) -> None:
        if step == "stop" and self.alive(self.server_pid):
            self.fail(step, "The running version could not be stopped. It keeps running.")
            return
        what = (
            self.state.pop("told", None)
            or {
                "stop": "The update stopped half way.",
                "switch": "The new version could not be put in place.",
                "migrate": "Your data could not be prepared for the new version.",
                "start": "The new version did not start.",
            }[step]
        )
        start = shlex.join(
            ["bash", str(self.root / "commands" / "serve.sh"), *self.serve_args()[:-1]]
        )
        if self.schema() != before:
            # the new version's data layout: the old code cannot read it, and we never take it back
            backup = self.state.get("backup")
            self.fail(
                step,
                f"{what} Your data was already prepared for the new version, so the previous "
                "version was not started again and the data was left as it is. Nothing is lost. "
                "Start it in a terminal to see what is wrong:"
                + (f" (A backup from before the update is at {backup}.)" if backup else ""),
                start,
            )
            return
        shutil.rmtree(self.web / "dist.next", ignore_errors=True)
        self.unswap_web()
        moved = self.moved
        if self.finish or not self.code_back():
            self.fail(
                step,
                f"{what} The app folder holds the new version and was left as it is. Your data was "
                "not changed. Start the app in a terminal:",
                start,
            )
            return
        parts = ""
        if self.aside:
            parts = f" A file of yours was in the way and was renamed: {'; '.join(self.aside)}."
        if moved and python:
            try:
                self.install_python()
            except StepError:
                parts += (
                    " The previous packages could not all be installed again; if the app does "
                    "not start, run commands/update.sh in the app folder."
                )
        index = self.web / "dist" / "index.html"
        if index.is_file():
            os.utime(index)  # it was built from these files: no need to build again
        self.say("starting the version you had")
        if self.start_server():
            told = "The version you had is running again." if moved else "It was started again."
            self.fail(step, f"{what} {told} Your data was not changed.{parts}")
            return
        self.fail(step, f"{what} Start the app again in a terminal:{parts}", start)

    def fail(self, step: str, message: str, command: str | None = None) -> None:
        self.mark(step, "failed")
        self.state.update(status="failed", message=message, command=command)
        self.save()


def main(argv: list[str]) -> int:
    spec_path, lock_fd = Path(argv[0]), int(argv[1])
    os.set_inheritable(lock_fd, False)  # held by this process alone, until it ends
    signal.signal(signal.SIGHUP, signal.SIG_IGN)  # a closed terminal does not stop an update
    job = Job(json.loads(spec_path.read_text(encoding="utf-8")))
    (job.state_dir / "server.log").write_bytes(b"")
    try:
        job.run()
    except BaseException as exc:
        job.state.update(status="failed", message=f"The update stopped unexpectedly: {exc}")
        job.save()
        raise
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
