"""Updating from Settings (B-111), against a throw-away "origin" and clone with the real scripts.

The clone's `.venv`, `ppos` and `npm` are small fakes: nothing is downloaded or built for real,
and no network is used. The "server" is a fake that answers /healthz, started and stopped like the
real one.
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from collections.abc import Iterator
from pathlib import Path

import pytest

import ppos
from ppos.infrastructure import updater as updater_module
from ppos.infrastructure.config import Settings
from ppos.infrastructure.disk_space import MB
from ppos.infrastructure.updater import Updater, fetch_problem
from ppos.shared.errors import ConflictError

pytestmark = pytest.mark.skipif(os.name != "posix", reason="the update scripts are bash")

SOURCE = Path(ppos.__file__).resolve().parents[2]

FAKE_PYTHON = """\
#!/usr/bin/env bash
if [ "$1 $2" = "-m pip" ]; then
  [ -f "{root}/DEPS_BROKEN" ] && {{ echo "no matching distribution" >&2; exit 1; }}
  exit 0
fi
exec "{python}" "$@"
"""

FAKE_NPM = """\
#!/usr/bin/env bash
web="$PWD"
if [ "$1" = ci ]; then mkdir -p node_modules && touch node_modules/.package-lock.json; exit 0; fi
out=dist
[ "$4" = "--outDir" ] && out="$5"
[ -f "$web/../../BUILD_BROKEN" ] && {{ echo "type error somewhere" >&2; exit 1; }}
mkdir -p "$out" && cp "$web/version.txt" "$out/index.html"
"""

# the parts of `ppos` the scripts use: backup, migrate, serve
FAKE_PPOS = """\
#!{python}
import http.server, json, os, sqlite3, sys
from pathlib import Path

root = Path("{root}")
data = Path(os.environ["PPOS_LOCAL_DATA_DIR"])
cmd = sys.argv[1]

def db():
    (data / "db").mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(data / "db" / "ppos.sqlite3", isolation_level=None)
    conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)")
    return conn

wanted = int((root / "migrations.txt").read_text())
if cmd == "backup":
    if (data / "DISK_FULL").exists():
        sys.exit("error: no space left")
    print(f"backup written: {{data}}/backups/before.tar.gz (1 files, schema v1)")
elif cmd == "migrate":
    done = {{r[0] for r in db().execute("SELECT version FROM schema_migrations")}}
    if sys.argv[2] == "status":
        for n in range(1, wanted + 1):
            print(f"  {{n:04d}}_x: {{'applied' if n in done else 'pending'}}")
    else:
        if (root / "MIGRATE_BROKEN").exists():
            sys.exit("error: bad SQL")
        for n in range(1, wanted + 1):
            db().execute("INSERT OR IGNORE INTO schema_migrations VALUES (?)", (n,))
elif cmd == "serve":
    if (root / "SERVER_BROKEN").exists():
        sys.exit("ImportError: something is wrong in the new version")
    port = int(sys.argv[sys.argv.index("--port") + 1])
    version = (root / "apps/web/version.txt").read_text().strip()

    class Answer(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({{"status": "ok", "version": version,
                                          "args": sys.argv[2:]}}, separators=(",", ":")).encode())

        def log_message(self, *a):
            pass

    server = http.server.HTTPServer(("127.0.0.1", port), Answer)
    (data / "config").mkdir(parents=True, exist_ok=True)
    (data / "config" / "server.json").write_text(json.dumps({{"pid": os.getpid(), "port": port}}))
    server.serve_forever()
"""


def run(cwd: Path, *args: str) -> str:
    env = {
        **os.environ,
        "GIT_AUTHOR_NAME": "t",
        "GIT_AUTHOR_EMAIL": "t@localhost",
        "GIT_COMMITTER_NAME": "t",
        "GIT_COMMITTER_EMAIL": "t@localhost",
        "GIT_CONFIG_GLOBAL": os.devnull,
    }
    done = subprocess.run(
        ["git", *args], cwd=cwd, env=env, check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class World:
    """An "origin" with the published versions, and the folder the app runs from."""

    def __init__(self, tmp: Path) -> None:
        self.work = tmp / "publisher"
        self.origin = tmp / "origin.git"
        self.root = tmp / "app"
        self.data = tmp / "data"
        self.port = free_port()
        self.server: subprocess.Popen[bytes] | None = None
        (self.work / "apps" / "web").mkdir(parents=True)
        (self.work / "commands").mkdir()
        for name in ("_lib.sh", "update.sh", "backup.sh", "serve.sh"):
            shutil.copy(SOURCE / "commands" / name, self.work / "commands" / name)
            (self.work / "commands" / name).chmod(0o755)
        (self.work / "apps/web/version.txt").write_text("one\n")
        (self.work / "apps/web/package.json").write_text("{}\n")
        (self.work / "migrations.txt").write_text("1\n")
        (self.work / "CHANGELOG.md").write_text("# Changelog\n\n- first\n")
        (self.work / ".gitignore").write_text(".venv/\napps/web/node_modules/\napps/web/dist*/\n")
        run(tmp, "init", "-q", "--bare", "-b", "main", str(self.origin))
        run(self.work, "init", "-q", "-b", "main")
        run(self.work, "add", "-A")
        run(self.work, "commit", "-qm", "First version")
        run(self.work, "remote", "add", "origin", str(self.origin))
        run(self.work, "push", "-q", "-u", "origin", "main")
        run(tmp, "clone", "-q", str(self.origin), str(self.root))

        venv = self.root / ".venv" / "bin"
        venv.mkdir(parents=True)
        fakes = tmp / "bin"
        fakes.mkdir()
        for path, text in (
            (venv / "python", FAKE_PYTHON),
            (venv / "ppos", FAKE_PPOS),
            (fakes / "npm", FAKE_NPM),
        ):
            path.write_text(text.format(root=self.root, python=sys.executable))
            path.chmod(0o755)
        (self.root / ".venv/.ppos-deps-stamp").touch()
        web = self.root / "apps/web"
        (web / "node_modules").mkdir()
        (web / "node_modules/.package-lock.json").touch()
        (web / "dist").mkdir()
        (web / "dist/index.html").write_text("one\n")
        later = time.time() + 2  # built and installed after the files were checked out
        for made in (
            web / "dist/index.html",
            web / "node_modules/.package-lock.json",
            self.root / ".venv/.ppos-deps-stamp",
        ):
            os.utime(made, (later, later))
        self.fakes = fakes
        self.data.mkdir()

    def publish(self, message: str, **files: str) -> None:
        """A new version on the "origin": file name (with __ for /) to contents."""
        for name, text in files.items():
            path = self.work / name.replace("__", "/")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        run(self.work, "add", "-A")
        run(self.work, "commit", "-qm", message, "--allow-empty")
        run(self.work, "push", "-q")

    def updater(self) -> Updater:
        return Updater(self.root, self.data, prefix=str(self.root / ".venv"))

    def serve(self) -> int:
        self.server = subprocess.Popen(
            [
                "bash",
                str(self.root / "commands/serve.sh"),
                "--data-dir",
                str(self.data),
                "--port",
                str(self.port),
                "--no-open",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        end = time.monotonic() + 30
        while time.monotonic() < end:
            if self.answer() and self.server_pid() == self.server.pid:
                return self.server.pid
            time.sleep(0.1)
        raise AssertionError("the fake server did not start")

    def server_pid(self) -> int | None:
        try:
            return int(json.loads((self.data / "config/server.json").read_text())["pid"])
        except (OSError, ValueError, KeyError):
            return None

    def answer(self) -> dict[str, object] | None:
        try:
            with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
                f"http://127.0.0.1:{self.port}/healthz", timeout=1
            ) as res:
                data: dict[str, object] = json.load(res)
                return data
        except OSError:
            return None

    def update(self) -> dict[str, object]:
        """Press "Update now" and wait for the job to end."""
        pid = self.server_pid()
        assert pid
        updater = self.updater()
        updater.check()
        updater.start(host="127.0.0.1", port=self.port, server_pid=pid)
        end = time.monotonic() + 60
        while time.monotonic() < end:
            job = updater.job()
            if job["status"] != "running":
                return job
            time.sleep(0.2)
        raise AssertionError(f"the update did not end: {updater.job()}")

    def head(self) -> str:
        return run(self.root, "rev-parse", "HEAD")

    def built(self) -> str:
        return (self.root / "apps/web/dist/index.html").read_text().strip()

    def schema(self) -> int:
        import sqlite3

        conn = sqlite3.connect(self.data / "db/ppos.sqlite3")
        try:
            return len(conn.execute("SELECT * FROM schema_migrations").fetchall())
        finally:
            conn.close()

    def close(self) -> None:
        # only servers of this temporary folder: the one started here and the one the job started
        for pid in {self.server_pid(), self.server.pid if self.server else None}:
            if pid:
                try:
                    cmdline = (
                        Path(f"/proc/{pid}/cmdline").read_bytes()
                        if Path("/proc").is_dir()
                        else str(self.root).encode()
                    )
                    if str(self.root).encode() in cmdline:
                        os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
        if self.server:
            self.server.wait(timeout=10)


@pytest.fixture
def world(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[World]:
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    # the job is its own process: it must import the code under test
    monkeypatch.setenv("PYTHONPATH", f"{SOURCE / 'packages'}{os.pathsep}{SOURCE / 'apps' / 'api'}")
    for name in ("PPOS_PORT", "PPOS_LOCAL_DATA_DIR"):
        monkeypatch.delenv(name, raising=False)
    made = World(tmp_path)
    monkeypatch.setenv("PATH", f"{made.fakes}{os.pathsep}{os.environ['PATH']}")
    yield made
    made.close()


def failed_step(job: dict[str, object]) -> str:
    steps: list[dict[str, str]] = job["steps"]  # type: ignore[assignment]
    return next(s["key"] for s in steps if s["state"] == "failed")


# ---------------------------------------------------------------------------- looking


def test_nothing_is_fetched_until_asked_and_then_the_news_is_listed(world: World) -> None:
    updater = world.updater()
    world.publish(
        "Merge: boards open faster",
        **{"CHANGELOG.md": "# Changelog\n\n### Faster\n- boards open faster\n- first\n"},
    )
    world.publish("A second change")

    before = updater.status()
    assert before["new_count"] == 0 and before["checked_at"] is None and not before["problem"]

    after = updater.check()
    assert after["new_count"] == 2 and after["check_problem"] is None
    assert [c["title"] for c in after["changes"]] == ["A second change", "Boards open faster"]
    assert after["notes"] == ["Faster", "- boards open faster"]
    assert after["stale"] is False


def test_the_server_running_older_code_than_the_folder_is_said(world: World) -> None:
    updater = world.updater()
    world.publish("Newer")
    run(world.root, "pull", "-q", "--ff-only")
    said = updater.status()
    assert said["stale"] is True and said["running_build"] != said["folder_build"]


def test_folders_that_cannot_be_updated_say_why(world: World, tmp_path: Path) -> None:
    plain = tmp_path / "unzipped"
    plain.mkdir()
    assert "not installed with git" in Updater(plain, world.data).status()["problem"]

    run(world.root, "checkout", "-q", "--detach")
    assert "one particular version" in world.updater().status()["problem"]
    run(world.root, "checkout", "-q", "-b", "experiment")
    assert "side line “experiment”" in world.updater().status()["problem"]
    run(world.root, "checkout", "-q", "main")

    run(world.root, "commit", "-qm", "mine", "--allow-empty")
    assert "not published" in world.updater().status()["problem"]
    world.publish("Theirs")
    assert "cannot be updated from here" in world.updater().check()["problem"]

    run(world.root, "remote", "set-url", "origin", str(tmp_path / "gone.git"))
    assert world.updater().check()["check_problem"]


@pytest.mark.parametrize(
    ("said", "words"),
    [
        ("fatal: could not read Username for 'https://example.invalid'", "private"),
        ("git@example.invalid: Permission denied (publickey).", "private"),
        ("fatal: unable to access: Could not resolve host: example.invalid", "internet"),
        ("fatal: something else", "git fetch"),
    ],
)
def test_fetch_problems_are_told_in_plain_words(said: str, words: str) -> None:
    assert words in fetch_problem(said)


def test_changed_files_stop_it_and_stay_as_they_are(world: World) -> None:
    pid = world.serve()
    world.publish("Newer")
    (world.root / "CHANGELOG.md").write_text("my own words\n")
    head = world.head()
    with pytest.raises(ConflictError, match=r"CHANGELOG\.md"):
        world.updater().start(host="127.0.0.1", port=world.port, server_pid=pid)
    assert (world.root / "CHANGELOG.md").read_text() == "my own words\n"
    assert world.head() == head and world.server_pid() == pid


def test_a_server_not_started_from_this_folder_is_not_updated(world: World) -> None:
    with pytest.raises(ConflictError, match="start command"):
        Updater(world.root, world.data).start(host="127.0.0.1", port=world.port, server_pid=1)


def test_only_one_update_at_a_time(world: World) -> None:
    import fcntl

    updater = world.updater()
    lock = world.root / ".git/ppos-update.lock"
    with open(lock, "w") as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        with pytest.raises(ConflictError, match="already running"):
            updater.start(host="127.0.0.1", port=world.port, server_pid=1)


def test_an_update_that_was_cut_off_does_not_stay_running(world: World) -> None:
    updater = world.updater()
    updater.state_dir.mkdir(parents=True)
    (updater.state_dir / "state.json").write_text(json.dumps({"status": "running", "steps": []}))
    job = updater.job()
    assert job["status"] == "failed" and "interrupted" in job["message"]


# ---------------------------------------------------------------------------- updating


def test_update_takes_the_new_version_and_restarts_on_the_same_port(world: World) -> None:
    old_pid = world.serve()
    world.publish("Version two", **{"apps__web__version.txt": "two\n", "migrations.txt": "2\n"})

    job = world.update()

    assert job["status"] == "done", job
    assert [s["state"] for s in job["steps"]] == ["done"] * 8  # type: ignore[index]
    answer = world.answer()
    assert answer and answer["version"] == "two"
    assert answer["args"] == ["--port", str(world.port), "--host", "127.0.0.1", "--no-open"]
    assert world.server_pid() != old_pid
    assert world.built() == "two" and world.schema() == 2
    assert not (world.root / "apps/web/dist.next").exists()
    assert not (world.root / "apps/web/dist.old").exists()
    assert job["backup"] == f"{world.data}/backups/before.tar.gz"
    assert job["to_build"] == world.head()[:10]
    assert "building the web app" in str(job["output"])


@pytest.mark.parametrize(
    ("broken", "step"),
    [
        ({"BUILD_BROKEN": "x"}, "build"),
        ({"DEPS_BROKEN": "x", "requirements-dev.lock": "new\n"}, "deps"),
    ],
)
def test_a_failure_before_the_restart_leaves_the_running_version(
    world: World, broken: dict[str, str], step: str
) -> None:
    pid = world.serve()
    old = world.head()
    if "requirements-dev.lock" in broken:
        time.sleep(2.1)  # the new lock file must be newer than the installed stamp
    world.publish("Broken", **{"apps__web__version.txt": "two\n", **broken})

    job = world.update()

    assert job["status"] == "failed" and failed_step(job) == step, job
    assert "keeps running" in str(job["message"])
    assert world.server_pid() == pid and world.answer()
    assert world.head() == old and world.built() == "one"
    assert not (world.root / "apps/web/dist.next").exists()


def test_no_backup_no_update(world: World) -> None:
    pid = world.serve()
    old = world.head()
    world.publish("Newer")
    (world.data / "DISK_FULL").touch()
    job = world.update()
    assert failed_step(job) == "backup" and world.head() == old and world.server_pid() == pid


def test_a_download_that_fails_changes_nothing(world: World) -> None:
    pid = world.serve()
    old = world.head()
    world.publish("Newer")
    world.updater().check()
    shutil.rmtree(world.origin)
    job = world.update()
    assert failed_step(job) == "download", job
    assert world.head() == old and world.server_pid() == pid and world.answer()


def test_a_new_version_that_does_not_start_is_taken_back(world: World) -> None:
    world.serve()
    old = world.head()
    world.publish("Cannot start", **{"apps__web__version.txt": "two\n", "SERVER_BROKEN": "x"})

    job = world.update()

    assert job["status"] == "failed" and failed_step(job) == "start", job
    assert "version you had is running again" in str(job["message"])
    answer = world.answer()
    assert answer and answer["version"] == "one"
    assert world.head() == old and world.built() == "one"
    assert "ImportError" in str(job["output"])


def test_data_that_could_not_be_prepared_at_all_is_taken_back(world: World) -> None:
    world.serve()
    old = world.head()
    world.publish("Bad migration", **{"migrations.txt": "2\n", "MIGRATE_BROKEN": "x"})
    job = world.update()
    assert failed_step(job) == "migrate", job
    assert world.head() == old and world.schema() == 1 and world.answer()


def test_after_a_migration_the_old_version_is_not_brought_back(world: World) -> None:
    world.serve()
    world.publish("Migrates, then dies", **{"migrations.txt": "2\n", "SERVER_BROKEN": "x"})
    new = run(world.work, "rev-parse", "HEAD")

    job = world.update()

    assert failed_step(job) == "start", job
    assert world.head() == new and world.schema() == 2  # neither code nor data goes back
    assert world.answer() is None
    assert "data was left as it is" in str(job["message"])
    assert "before.tar.gz" in str(job["message"])
    assert "serve.sh" in str(job["command"]) and str(world.port) in str(job["command"])


@pytest.mark.parametrize("free", [0, 100 * MB])
def test_a_disk_without_room_stops_it_before_anything_is_downloaded(
    world: World, monkeypatch: pytest.MonkeyPatch, free: int
) -> None:
    world.publish("Newer")
    head, seen = world.head(), run(world.root, "rev-parse", "origin/main")
    monkeypatch.setattr(updater_module, "free_space", lambda _: free)
    updater = world.updater()
    with pytest.raises(ConflictError, match="not enough room") as said:
        updater.start(host="127.0.0.1", port=world.port, server_pid=1)
    assert "Nothing was downloaded or changed" in str(said.value)
    assert world.head() == head and run(world.root, "rev-parse", "origin/main") == seen
    assert not updater.state_dir.exists()
    assert not (world.root / ".git/ppos-update.lock").exists()


def test_the_room_for_the_backup_counts_too(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    settings = Settings(_env_file=None, local_data_dir=world.data)  # type: ignore[call-arg]
    monkeypatch.setattr(updater_module, "space_for_backup", lambda _: 200 * MB)
    monkeypatch.setattr(updater_module, "free_space", lambda _: 600 * MB)  # enough for one only
    updater = Updater(world.root, world.data, prefix=str(world.root / ".venv"), settings=settings)
    with pytest.raises(ConflictError, match=r"wants 700 MB free"):
        updater.start(host="127.0.0.1", port=world.port, server_pid=1)


def test_a_full_disk_is_said_when_looking() -> None:
    assert "disk is full" in fetch_problem("fatal: write error: No space left on device")
