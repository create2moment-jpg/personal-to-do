"""The update itself (B-111), run as its own process: ``python -m ppos.infrastructure.update_job``.

It only orders the steps; the work is done by the scripts in ``commands/``, taken from the folder as
it is at that moment (so after the download, the new version's). Everything this process needs is
imported at its start: the folder changes under it.

Order: check, back up, download, install, build beside the running app. Only then is the server
stopped, the data prepared, the new build swapped in and the new server started. Whatever fails
before the data changed puts the folder back on the previous version. The database is never taken
back.
"""

from __future__ import annotations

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

from ppos.infrastructure.updater import (
    MAIN_BRANCH,
    build_id,
    changed_files,
    git,
    git_env,
    read_json,
    write_json,
)

STEP_SECONDS = 1800.0
STOP_SECONDS = 45.0
START_SECONDS = float(os.environ.get("PPOS_UPDATE_START_SECONDS", "150"))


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

    def script(self, *args: str) -> str:
        """Run one of commands/*.sh; its output goes to the log and is returned."""
        cmd = ["bash", str(self.root / "commands" / args[0]), *args[1:]]
        cmd += ["--data-dir", str(self.data)]
        log = self.state_dir / "step.log"
        with log.open("wb") as out:
            proc = subprocess.Popen(  # noqa: S603 - our own scripts, fixed arguments
                cmd,
                cwd=self.root,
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

    def go_back(self, old: str) -> bool:
        """Put the folder on the version it had. Only forwards-and-back over published commits:
        refused by git when it would touch a changed file, so nothing of the person's is lost."""
        if build_id(self.root) == old:
            return True
        if changed_files(self.root):
            return False
        code, said = git(self.root, "reset", "--keep", old, timeout=120)
        if code != 0:
            print(said, flush=True)
            return False
        self.say(f"the app folder is back on the previous version ({old})")
        try:
            self.script("update.sh", "--step", "deps")  # the parts the previous version needs
        except StepError:
            self.say("the previous parts could not all be installed again")
        index = self.web / "dist" / "index.html"
        if index.is_file():
            os.utime(index)  # it was built from these files: no need to build again
        return True

    # ------------------------------------------------------------------ the order

    def check(self) -> None:
        code, branch = git(self.root, "rev-parse", "--abbrev-ref", "HEAD")
        if code != 0 or branch != MAIN_BRANCH:
            raise StepError(f"The app folder is not on “{MAIN_BRANCH}”. Nothing was changed.")
        changed = changed_files(self.root)
        if changed:
            raise StepError(
                "These files in the app folder were changed, so nothing was updated: "
                + ", ".join(changed[:10])
            )

    def run(self) -> None:
        old = build_id(self.root)
        step = "check"
        reasons = {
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
                    said = self.script("backup.sh", "--label", "before-update")
                    found = re.search(r"backup written: (.+?) \(\d+ files", said)
                    self.state["backup"] = found.group(1) if found else None
                elif step == "download":
                    self.script("update.sh", "--step", "get")
                    self.state["to_build"] = build_id(self.root)
                else:
                    self.script("update.sh", "--step", step)
                self.mark(step, "done")
        except Exception as exc:  # the running server was not touched
            reason = str(exc) if step == "check" else reasons[step]
            back = self.go_back(old)
            shutil.rmtree(self.web / "dist.next", ignore_errors=True)
            keeps = " The version you are using keeps running."
            if not back:
                keeps += " The app folder already holds the new version; see the output."
            self.fail(step, reason + keeps)
            return
        self.switch(old)

    def switch(self, old: str) -> None:
        """Stop, prepare the data, swap, start. The only part during which the app is away."""
        before = self.schema()
        step = "stop"
        try:
            self.mark(step, "now")
            self.say(step)
            self.stop_server()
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
            if not self.start_server():
                raise StepError("The new version did not start.")
            self.mark(step, "done")
            shutil.rmtree(self.web / "dist.old", ignore_errors=True)
            self.state["status"] = "done"
            self.save()
            self.say("done")
        except Exception as exc:
            print(exc, flush=True)
            self.recover(step, old, before)

    def recover(self, step: str, old: str, before: tuple[int, int]) -> None:
        if step == "stop" and self.alive(self.server_pid):
            self.go_back(old)
            self.fail(step, "The running version could not be stopped. It keeps running.")
            return
        what = {
            "stop": "The update stopped half way.",
            "migrate": "Your data could not be prepared for the new version.",
            "start": "The new version did not start.",
        }[step]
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
        moved = build_id(self.root) != old
        self.unswap_web()
        if self.go_back(old):
            self.say("starting the version you had")
            if self.start_server():
                told = "The version you had is running again." if moved else "It was started again."
                self.fail(step, f"{what} {told} Your data was not changed.")
                return
        self.fail(step, f"{what} Start the app again in a terminal:", start)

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
