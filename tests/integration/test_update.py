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
from ppos.infrastructure.updater import (
    HIDDEN_ADDRESS,
    STEPS,
    Updater,
    fetch_problem,
    origin_address,
    shown_address,
)
from ppos.shared.errors import ConflictError

pytestmark = pytest.mark.skipif(os.name != "posix", reason="the update scripts are bash")

SOURCE = Path(ppos.__file__).resolve().parents[2]

FAKE_PYTHON = """\
#!/usr/bin/env bash
if [ "$1 $2" = "-m pip" ]; then
  [ -f "{root}/DEPS_BROKEN" ] && {{ echo "no matching distribution" >&2; exit 1; }}
  # fails only in the app's own environment (its .git is a folder, the build folder's a file)
  [ -f "{root}/SWITCH_BROKEN" ] && [ -d "{root}/.git" ] && {{ echo "cannot install" >&2; exit 1; }}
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
[ -f "$web/../../DURING_BUILD" ] && . "$web/../../DURING_BUILD"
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
if cmd in ("status", "stop"):  # the real ones
    from ppos.cli import main

    sys.exit(main([cmd]))
if cmd == "serve":
    from ppos.infrastructure.updater import finish_go_back  # as the real "ppos serve" does

    if said := finish_go_back(root, data):
        print(said, file=sys.stderr)
    wanted = int((root / "migrations.txt").read_text())
    if os.environ.get("PPOS_NO_AUTO_MIGRATE") != "1":  # and it upgrades, as that does
        for n in range(1, wanted + 1):
            db().execute("INSERT OR IGNORE INTO schema_migrations VALUES (?)", (n,))

if cmd == "backup":
    if (data / "DISK_FULL").exists():
        sys.exit("error: no space left")
    (data / "backups").mkdir(exist_ok=True)
    made = data / "backups" / f"before-{{len(list((data / 'backups').iterdir()))}}.tar.gz"
    made.write_text("x")
    print(f"backup written: {{made}} (1 files, schema v1)")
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
        os.system((root / "SERVER_BROKEN").read_text())  # what happens meanwhile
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
    (data / "config" / "server.json").write_text(json.dumps(
        {{"pid": os.getpid(), "port": port, "host": "127.0.0.1"}}
    ))
    server.serve_forever()
"""


FAKE_VENV = """\
#!{python}
import os, sys
from pathlib import Path

if sys.argv[1:3] == ["-m", "venv"]:
    made = Path(sys.argv[3])
    (made / "bin").mkdir(parents=True)
    fake = {fake!r}.format(root=made.parent, python="{python}")
    for name in ("python", "ppos"):
        (made / "bin" / name).write_text(fake)
        (made / "bin" / name).chmod(0o755)
else:
    os.execv("{python}", ["{python}", *sys.argv[1:]])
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
        for name in ("_lib.sh", "update.sh", "backup.sh", "serve.sh", "refresh.sh", "stop.sh"):
            shutil.copy(SOURCE / "commands" / name, self.work / "commands" / name)
            (self.work / "commands" / name).chmod(0o755)
        (self.work / "apps/web/version.txt").write_text("one\n")
        (self.work / "apps/web/package.json").write_text("{}\n")
        (self.work / "migrations.txt").write_text("1\n")
        (self.work / "CHANGELOG.md").write_text("# Changelog\n\n- first\n")
        (self.work / ".gitignore").write_text(
            ".venv/\napps/web/node_modules/\napps/web/dist*/\n*.local\n"
        )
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
        # what "python3 -m venv DIR" makes in the folder of a new version
        venvs = fakes / "python3.13"
        venvs.write_text(FAKE_VENV.format(python=sys.executable, fake=FAKE_PYTHON))
        venvs.chmod(0o755)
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

    def updater(self, launcher: list[str] | None = None) -> Updater:
        return Updater(self.root, self.data, prefix=str(self.root / ".venv"), launcher=launcher)

    def serve(self, script: str = "serve.sh", *more: str) -> int:
        if self.server and self.server.poll() is None and script == "serve.sh":
            raise AssertionError("already serving")
        self.server = subprocess.Popen(
            [
                "bash",
                str(self.root / "commands" / script),
                *more,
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
        while time.monotonic() < end and self.server.poll() is None:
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

    def update(
        self, launcher: list[str] | None = None, source: str | None = None
    ) -> dict[str, object]:
        """Press "Update now" and wait for the job to end."""
        pid = self.server_pid()
        assert pid
        updater = self.updater(launcher)
        updater.check()
        updater.start(host="127.0.0.1", port=self.port, server_pid=pid, source=source)
        end = time.monotonic() + 60
        while time.monotonic() < end:
            job = updater.job()
            if job["status"] != "running":
                return job
            time.sleep(0.2)
        raise AssertionError(f"the update did not end: {updater.job()}")

    def leftovers(self) -> list[str]:
        """Folders of new versions that are still there, on disk or in git's list."""
        listed = run(self.root, "worktree", "list").splitlines()[1:]
        return listed + [str(p) for p in (self.data / "cache/update").glob("tree-*")]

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
    assert [s["state"] for s in job["steps"]] == ["done"] * 9  # type: ignore[index]
    answer = world.answer()
    assert answer and answer["version"] == "two"
    assert answer["args"] == ["--port", str(world.port), "--host", "127.0.0.1", "--no-open"]
    assert world.server_pid() != old_pid
    assert world.built() == "two" and world.schema() == 2
    assert not (world.root / "apps/web/dist.next").exists()
    assert not (world.root / "apps/web/dist.old").exists()
    assert job["backup"] == f"{world.data}/backups/before-0.tar.gz"
    assert not world.leftovers()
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
    assert "before-0.tar.gz" in str(job["message"])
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


# ------------------------------------------------------------------------ the person's own files


@pytest.mark.parametrize(
    ("mine", "added"),
    [
        ("settings.local", "settings.local"),  # ignored
        ("notes.txt", "notes.txt"),  # untracked
        ("extra", "extra__new.txt"),  # a file where a folder comes
    ],
)
def test_a_file_of_your_own_where_the_new_version_writes_stops_it(
    world: World, mine: str, added: str
) -> None:
    pid = world.serve()
    old = world.head()
    path = world.work / added.replace("__", "/")
    path.parent.mkdir(exist_ok=True)
    path.write_text("theirs\n")
    run(world.work, "add", "-f", added.replace("__", "/"))
    run(world.work, "commit", "-qm", "Takes that name")
    run(world.work, "push", "-q")
    (world.root / mine).write_text("MINE\n")

    job = world.update()

    assert job["status"] == "failed" and failed_step(job) == "download", job
    assert mine in str(job["message"]) and "Nothing was changed" in str(job["message"])
    assert (world.root / mine).read_text() == "MINE\n"
    assert world.head() == old and world.server_pid() == pid and not world.leftovers()

    # "ppos refresh" says the same, with the app running; "ppos update" wants it stopped first
    for script, more in (("refresh.sh", ("--no-shell",)), ("update.sh", ())):
        if script == "update.sh":
            assert world.server
            world.server.kill()
            world.server.wait(timeout=10)
        done = subprocess.run(
            ["bash", str(world.root / "commands" / script), *more, "--data-dir", str(world.data)],
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert done.returncode != 0 and mine in done.stderr, done.stderr
        assert (world.root / mine).read_text() == "MINE\n" and world.head() == old
        if script == "refresh.sh":
            assert world.server_pid() == pid and world.answer()


@pytest.mark.parametrize(
    "meanwhile",
    [
        "echo MINE > {root}/settings.local",
        "echo MINE >> {root}/CHANGELOG.md",
        "git -C {root} -c user.name=t -c user.email=t@localhost commit -qm mine --allow-empty",
    ],
)
def test_what_happens_in_the_folder_during_the_build_is_kept(world: World, meanwhile: str) -> None:
    pid = world.serve()
    path = world.work / "settings.local"
    path.write_text("theirs\n")
    run(world.work, "add", "-f", "settings.local")
    world.publish("Newer", DURING_BUILD=meanwhile.format(root=world.root) + "\n")

    job = world.update()

    assert job["status"] == "failed" and failed_step(job) == "stop", job
    assert world.server_pid() == pid and world.answer() and world.built() == "one"
    if "commit" in meanwhile:
        assert run(world.root, "log", "-1", "--format=%s") == "mine"
    else:
        assert "MINE" in (world.root / meanwhile.split("/")[-1]).read_text()
    assert not world.leftovers()


@pytest.mark.parametrize(
    "meanwhile",
    [
        "echo MINE > {root}/goes.txt",  # ignored now, tracked by the version before
        "git -C {root} -c user.name=t -c user.email=t@localhost commit -qm mine --allow-empty",
    ],
)
def test_the_old_version_is_not_put_back_over_something_of_yours(
    world: World, meanwhile: str
) -> None:
    (world.work / "goes.txt").write_text("old\n")
    world.publish("Has a file")
    run(world.root, "pull", "-q")
    world.serve()
    run(world.work, "rm", "-q", "goes.txt")
    ignore = (world.work / ".gitignore").read_text() + "goes.txt\n"
    world.publish(
        "Drops it", **{".gitignore": ignore, "SERVER_BROKEN": meanwhile.format(root=world.root)}
    )
    new = run(world.work, "rev-parse", "HEAD")

    job = world.update()

    assert failed_step(job) == "start" and "left as it is" in str(job["message"]), job
    if "commit" in meanwhile:
        assert run(world.root, "log", "-1", "--format=%s") == "mine"
        assert run(world.root, "rev-parse", "HEAD~1") == new
    else:
        assert (world.root / "goes.txt").read_text() == "MINE\n" and world.head() == new


def test_packages_that_cannot_be_installed_at_the_switch(world: World) -> None:
    world.serve()
    old = world.head()
    world.publish("New packages", **{"requirements-dev.lock": "new\n", "SWITCH_BROKEN": "x"})

    job = world.update()

    assert job["status"] == "failed" and failed_step(job) == "switch", job
    assert "version you had is running again" in str(job["message"])
    assert world.head() == old and world.answer() and not world.leftovers()
    assert (world.root / ".venv/.ppos-deps-stamp").exists()  # installed again for what is there
    assert not run(world.root, "status", "--porcelain", "--untracked-files=no")


def test_the_folders_hooks_do_not_run(world: World) -> None:
    world.serve()
    for name in ("post-checkout", "post-merge", "reference-transaction"):
        hook = world.root / ".git/hooks" / name
        hook.write_text(f"#!/bin/sh\ntouch {world.root}/HOOK_RAN\n")
        hook.chmod(0o755)
    world.publish("Newer", **{"apps__web__version.txt": "two\n"})
    assert world.update()["status"] == "done"
    assert not (world.root / "HOOK_RAN").exists()


def test_only_main_of_origin_is_followed(world: World) -> None:
    run(world.work, "checkout", "-qb", "other")
    (world.work / "o.txt").write_text("x\n")
    run(world.work, "add", "-A")
    run(world.work, "commit", "-qm", "On another line")
    run(world.work, "push", "-qu", "origin", "other")
    run(world.root, "fetch", "-q")
    run(world.root, "branch", "-q", "-u", "origin/other")
    said = world.updater().check()
    assert said["new_count"] == 0 and not said["problem"]


def test_a_new_address_is_asked_about_once(world: World, tmp_path: Path) -> None:
    world.serve()
    world.publish("Two", **{"apps__web__version.txt": "two\n"})
    assert world.updater().status()["new_source"] is False  # nothing to compare with yet
    assert world.update()["status"] == "done"

    moved = tmp_path / "moved.git"
    shutil.copytree(world.origin, moved)
    run(world.root, "remote", "set-url", "origin", str(moved))
    run(world.work, "remote", "set-url", "origin", str(moved))
    world.publish("Three", **{"apps__web__version.txt": "three\n"})
    said = world.updater().check()
    assert said["new_source"] is True and said["source"] == str(moved)
    with pytest.raises(ConflictError, match="another address"):
        world.updater().start(host="127.0.0.1", port=world.port, server_pid=world.server_pid() or 0)
    assert world.update(source=str(moved))["status"] == "done"
    assert world.updater().status()["new_source"] is False


@pytest.mark.parametrize(
    ("url", "shown"),
    [
        ("https://someone:secret@example.invalid/x.git", "https://example.invalid/x.git"),
        ("git@example.invalid:x/y.git", "example.invalid:x/y.git"),
    ],
)
def test_the_address_is_shown_without_name_and_password(world: World, url: str, shown: str) -> None:
    run(world.root, "remote", "set-url", "origin", url)
    assert origin_address(world.root) == shown


def test_finish_an_update_that_stopped_with_the_folder_already_new(world: World) -> None:
    world.serve()
    world.publish("Two", **{"apps__web__version.txt": "two\n", "migrations.txt": "2\n"})
    updater = world.updater()  # as loaded by the server that still runs
    run(world.root, "pull", "-q", "--ff-only")
    shutil.rmtree(world.origin)  # finishing needs nothing from there
    said = updater.status()
    assert said["stale"] is True and said["new_count"] == 0

    updater.start(host="127.0.0.1", port=world.port, server_pid=world.server_pid() or 0)
    end = time.monotonic() + 60
    while updater.job()["status"] == "running" and time.monotonic() < end:
        time.sleep(0.2)

    assert updater.job()["status"] == "done", updater.job()
    answer = world.answer()
    assert answer and answer["version"] == "two"
    assert world.built() == "two" and world.schema() == 2


def test_repeated_tries_keep_one_backup_while_nothing_changed(world: World) -> None:
    world.serve()
    world.publish("Broken", BUILD_BROKEN="x")
    first = world.update()
    again = world.update()
    backups = sorted((world.data / "backups").iterdir())
    assert len(backups) == 1 and first["backup"] == again["backup"] == str(backups[0])

    (world.data / "notes").mkdir()
    (world.data / "notes/new.md").write_text("written since\n")
    third = world.update()
    assert len(list((world.data / "backups").iterdir())) == 2 and backups[0].exists()
    assert third["backup"] != first["backup"]


# ---------------------------------------------------------------------------- killed on the way

# the job, ended without a word as it begins the named step
KILLER = """\
import os, signal, sys
from ppos.infrastructure import update_job

mark = update_job.Job.mark

def killing(self, key, how):
    mark(self, key, how)
    if key == sys.argv[1] and how == "now":
        os.kill(os.getpid(), signal.SIGKILL)

update_job.Job.mark = killing
raise SystemExit(update_job.main(sys.argv[2:]))
"""


@pytest.mark.parametrize("then", ["serve", "refresh"])
@pytest.mark.parametrize("at", [key for key, _ in STEPS])
def test_killed_at_any_step_the_app_starts_again(
    world: World, tmp_path: Path, at: str, then: str
) -> None:
    world.serve()
    os.utime(world.root / "apps/web/dist/index.html")  # what comes later is newer than the build
    old = world.head()
    world.publish(
        "Two",
        **{
            "apps__web__version.txt": "two\n",
            "apps__web__src__main.ts": "two\n",  # what a build is made from
            "migrations.txt": "2\n",
            "requirements-dev.lock": "n",
        },
    )
    new = run(world.work, "rev-parse", "HEAD")
    killer = tmp_path / "killer.py"
    killer.write_text(KILLER)

    job = world.update(launcher=[sys.executable, str(killer), at])
    assert job["status"] == "failed" and "interrupted" in str(job["message"]), job

    if then == "refresh":  # "ppos refresh": stops what runs, takes the newest, starts it
        world.serve("refresh.sh", "--no-shell")
        assert world.head() == new
    elif world.answer() is None:
        world.serve()

    assert world.answer()
    assert world.head() in (old, new)
    assert not run(world.root, "status", "--porcelain", "--untracked-files=no")
    version = (world.root / "apps/web/version.txt").read_text().strip()
    assert world.built() == version
    # otherwise the old server never went away
    if then == "refresh" or at in ("switch", "migrate", "start"):
        assert world.answer()["version"] == version  # type: ignore[index]
        assert world.schema() == int((world.root / "migrations.txt").read_text())


def test_the_folder_a_killed_job_built_in_is_removed_by_the_next(
    world: World, tmp_path: Path
) -> None:
    world.serve()
    world.publish("Two", **{"apps__web__version.txt": "two\n"})
    killer = tmp_path / "killer.py"
    killer.write_text(KILLER)
    world.update(launcher=[sys.executable, str(killer), "build"])
    other = tmp_path / "mine"
    run(world.root, "worktree", "add", "-q", "--detach", str(other))  # not the job's: it stays
    assert len(world.leftovers()) > 1

    assert world.update()["status"] == "done"
    assert other.is_dir() and [x for x in world.leftovers() if str(other) not in x] == []


# the job, ended between putting the old files back and moving the name of the version
KILL_GOING_BACK = """\
import os, signal, sys
from ppos.infrastructure import update_job

real = update_job.git

def killing(root, *args, **more):
    if args[0] == "update-ref":
        os.kill(os.getpid(), signal.SIGKILL)
    return real(root, *args, **more)

update_job.git = killing
raise SystemExit(update_job.main(sys.argv[1:]))
"""


def cut_off_going_back(world: World, tmp_path: Path) -> tuple[str, str]:
    world.serve()
    old = world.head()
    world.publish("Cannot start", **{"apps__web__version.txt": "two\n", "SERVER_BROKEN": ""})
    killer = tmp_path / "killer.py"
    killer.write_text(KILL_GOING_BACK)
    job = world.update(launcher=[sys.executable, str(killer)])
    assert job["status"] == "failed" and "interrupted" in str(job["message"]), job
    new = run(world.work, "rev-parse", "HEAD")
    assert world.head() == new and run(world.root, "status", "--porcelain", "-uno")
    assert (world.data / "cache/update/goback.json").is_file()
    return old, new


@pytest.mark.parametrize("then", ["serve", "check", "update.sh", "refresh"])
def test_cut_off_while_going_back_is_finished(world: World, tmp_path: Path, then: str) -> None:
    old, _ = cut_off_going_back(world, tmp_path)
    assert "Press Check for updates" in str(world.updater().status()["problem"])
    if then in ("update.sh", "refresh"):  # something that works has been published since
        run(world.work, "rm", "-q", "SERVER_BROKEN")
        world.publish("Mended")
    newest = run(world.work, "rev-parse", "HEAD")

    if then == "serve":
        world.serve()
        assert world.head() == old
    elif then == "check":
        said = world.updater().check()
        assert not said["problem"] and said["new_count"] == 1 and world.head() == old
    elif then == "update.sh":
        done = subprocess.run(
            ["bash", str(world.root / "commands/update.sh"), "--data-dir", str(world.data)],
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert done.returncode == 0 and world.head() == newest, done.stderr
    else:
        world.serve("refresh.sh", "--no-shell")
        assert world.head() == newest

    assert not run(world.root, "status", "--porcelain", "-uno")
    assert not (world.data / "cache/update/goback.json").exists()


def test_cut_off_and_then_changed_says_what_to_do(world: World, tmp_path: Path) -> None:
    _, new = cut_off_going_back(world, tmp_path)
    (world.root / "CHANGELOG.md").write_text("my own words\n")

    said = world.updater().check()

    assert "git stash" in str(said["problem"]) and "Nothing was changed" in str(said["problem"])
    assert world.head() == new and (world.root / "CHANGELOG.md").read_text() == "my own words\n"
    done = subprocess.run(
        ["bash", str(world.root / "commands/refresh.sh"), "--no-shell", "--port", str(world.port)],
        capture_output=True,
        text=True,
        timeout=60,
        env={**os.environ, "PPOS_LOCAL_DATA_DIR": str(world.data)},
    )
    assert done.returncode != 0 and "git stash" in done.stderr, done.stderr
    assert world.head() == new and (world.root / "CHANGELOG.md").read_text() == "my own words\n"


@pytest.mark.parametrize("script", ["update.sh", "refresh.sh"])
def test_the_commands_update_only_main_of_origin_without_hooks(world: World, script: str) -> None:
    hook = world.root / ".git/hooks/post-merge"
    hook.write_text(f"#!/bin/sh\ntouch {world.root}/HOOK_RAN\n")
    hook.chmod(0o755)
    run(world.root, "checkout", "-qb", "mine")
    world.publish("Newer")
    old = world.head()
    command = ["bash", str(world.root / "commands" / script), "--data-dir", str(world.data)]
    done = subprocess.run(command, capture_output=True, text=True, timeout=60)
    assert done.returncode != 0 and "not on main" in done.stderr, done.stderr
    assert world.head() == old

    if script == "update.sh":  # (refresh goes on to start the app)
        run(world.root, "checkout", "-q", "main")
        run(world.root, "branch", "-q", "--unset-upstream")
        done = subprocess.run(command, capture_output=True, text=True, timeout=60)
        assert done.returncode == 0, done.stderr
        assert world.head() == run(world.work, "rev-parse", "HEAD")
        assert not (world.root / "HOOK_RAN").exists()


@pytest.mark.parametrize(
    ("url", "shown"),
    [
        ("https://example.invalid/x.git?token=SECRET", "https://example.invalid/x.git"),
        ("https://u:SEC/RET@example.invalid/x.git", "https://example.invalid"),
        ("https://u:SEC?RET@example.invalid/x.git", "https://example.invalid"),
        ("https://u:p@SECRET@example.invalid/x.git#f", "https://example.invalid/x.git"),
        ("https://u:SEC/RET@localhost/x.git", HIDDEN_ADDRESS),
        ("u:SECRET@example.invalid:x.git?token=SECRET", "example.invalid:x.git"),
        ("/srv/git/x.git", "/srv/git/x.git"),
    ],
)
def test_nothing_secret_in_the_shown_address(url: str, shown: str) -> None:
    assert shown_address(url) == shown and "SEC" not in shown_address(url)


# the job, with a file that appears right after the last check before the old files are written
LATE_FILE = """\
import sys
from pathlib import Path
from ppos.infrastructure import update_job

real = update_job.switch_problem

def check(root, old, new):
    said = real(root, old, new)
    if (Path(root) / "gone-ahead").exists() and said is None:
        (Path(root) / "goes.txt").write_text("MINE\\n")
    return said

update_job.switch_problem = check
raise SystemExit(update_job.main(sys.argv[1:]))
"""


def test_a_file_that_appears_just_before_going_back_is_renamed(
    world: World, tmp_path: Path
) -> None:
    (world.work / "goes.txt").write_text("old\n")
    world.publish("Has a file")
    run(world.root, "pull", "-q")
    world.serve()
    old = world.head()
    run(world.work, "rm", "-q", "goes.txt")
    ignore = (world.work / ".gitignore").read_text() + "goes.txt\ngone-ahead\n*.yours-*\n"
    world.publish(
        "Drops it", **{".gitignore": ignore, "SERVER_BROKEN": f"touch {world.root}/gone-ahead"}
    )
    late = tmp_path / "late.py"
    late.write_text(LATE_FILE)

    job = world.update(launcher=[sys.executable, str(late)])

    assert job["status"] == "failed" and "was renamed: goes.txt is now" in str(job["message"]), job
    kept = list(world.root.glob("goes.txt.yours-*"))
    assert [k.read_text() for k in kept] == ["MINE\n"]
    assert world.head() == old and (world.root / "goes.txt").read_text() == "old\n"
