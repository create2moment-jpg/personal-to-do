"""How `ppos` picks its port, and what it does when the app runs already (real processes)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from ppos import cli
from ppos.cli import main
from tests.portkit import App, answers, foreign, free_ports

pytestmark = pytest.mark.skipif(os.name != "posix", reason="real processes and file locks")


@pytest.fixture
def port() -> int:
    return free_ports(4)


@pytest.fixture
def apps(tmp_path: Path, port: int) -> Iterator[list[App]]:
    made = [App(tmp_path / "data", port), App(tmp_path / "other", port)]
    yield made
    for app in made:
        app.end()


@pytest.fixture
def opened(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    urls: list[str] = []
    monkeypatch.setattr("webbrowser.open", lambda url, *a, **k: urls.append(url))
    return urls


@pytest.fixture
def served(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """`serve` in this process: the port it would listen on, without listening."""
    import uvicorn

    ports: list[int] = []
    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: ports.append(k["port"]))
    return ports


def run(data: Path, *args: str) -> int:
    return main(["--data-dir", str(data), *args])


def record(data: Path) -> dict[str, object]:
    return dict(json.loads((data / "config/server.json").read_text(encoding="utf-8")))


def write_record(folder: Path, /, **info: object) -> None:
    (folder / "config").mkdir(parents=True, exist_ok=True)
    (folder / "config/server.json").write_text(json.dumps(info), encoding="utf-8")


# ------------------------------------------------------------------ picking the port
def test_the_next_free_port_is_taken_and_said(apps: list[App], port: int) -> None:
    app = apps[0]
    with foreign(port):
        app.start(on=port + 1)
    assert f"Port {port} is used by another program, so Personal OS runs on {port + 1}\n" in (
        app.said()
    )
    assert record(app.data)["port"] == port + 1


def test_the_browser_is_opened_on_the_port_that_is_used(
    tmp_path: Path, port: int, opened: list[str], served: list[int]
) -> None:
    with foreign(port):
        assert run(tmp_path / "data", "serve", "--port", str(port), "--open") == 0
    assert served == [port + 1]
    end = time.monotonic() + 10
    while not opened and time.monotonic() < end:  # a normal start opens after a moment
        time.sleep(0.1)
    assert len(opened) == 1 and opened[0].startswith(f"http://127.0.0.1:{port + 1}/?pair=")


def test_no_free_port(
    tmp_path: Path,
    port: int,
    served: list[int],
    opened: list[str],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(cli, "PORT_TRIES", 0)
    with foreign(port):
        assert run(tmp_path / "data", "serve", "--port", str(port), "--open") == 1
    said = capsys.readouterr().err
    assert f"no free port from {port} to {port}" in said and "serve --port <number>" in said
    assert served == [] and opened == []
    assert not (tmp_path / "data/config/server.json").exists()


# ------------------------------------------------------------------ the app runs already
def test_the_same_data_folder_never_gets_a_second_server(
    apps: list[App],
    served: list[int],
    port: int,
    opened: list[str],
    capsys: pytest.CaptureFixture[str],
) -> None:
    app = apps[0]
    app.start(port + 2)
    before = record(app.data)
    assert run(app.data, "serve", "--port", str(port), "--open") == 0
    said = capsys.readouterr().err
    assert f"already running with this data folder, at http://127.0.0.1:{port + 2}/" in said
    assert "stop" in said
    assert len(opened) == 1 and opened[0].startswith(f"http://127.0.0.1:{port + 2}/?pair=")
    assert record(app.data) == before and not answers(port)


def test_another_data_folder_counts_as_another_program(apps: list[App], port: int) -> None:
    first, second = apps
    first.start()
    second.start(on=port + 1)
    assert f"runs on {port + 1}" in second.said()
    assert record(first.data)["port"] == port and record(second.data)["port"] == port + 1


@pytest.mark.parametrize(
    ("changed", "words"),
    [
        ({"version": "0.0.1"}, "another version"),
        ({"version": None}, "another version"),
        ({"schema": 1}, "cannot serve this data"),
    ],
)
def test_a_running_app_that_does_not_fit_is_said(
    apps: list[App],
    served: list[int],
    opened: list[str],
    capsys: pytest.CaptureFixture[str],
    changed: dict[str, object],
    words: str,
) -> None:
    app = apps[0]
    app.start()
    theirs = {k: v for k, v in (record(app.data) | changed).items() if v}
    write_record(app.data, **theirs)
    (app.data / "config/server.lock").write_text(json.dumps(theirs))  # what its holder said
    assert run(app.data, "serve", "--open") == 1
    said = capsys.readouterr().err
    assert words in said and app.address in said and f"--data-dir {app.data} stop" in said
    assert opened == []


def test_a_record_left_by_a_crash(apps: list[App], capsys: pytest.CaptureFixture[str]) -> None:
    app = apps[0]
    app.start()
    assert app.process is not None
    app.process.kill()
    app.process.wait()
    assert record(app.data)  # left behind
    assert run(app.data, "status") == 1
    assert "not running" in capsys.readouterr().out
    assert run(app.data, "stop") == 0
    app.start()  # and it starts again on the same port


@pytest.mark.parametrize("tagged", [True, False])
def test_a_number_that_belongs_to_another_program_now(
    tmp_path: Path,
    port: int,
    served: list[int],
    capsys: pytest.CaptureFixture[str],
    tagged: bool,
) -> None:
    data = tmp_path / "data"
    sleeper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        with foreign(port):
            more = {"process": f"{sleeper.pid}-1"} if tagged else {}
            write_record(data, pid=sleeper.pid, host="127.0.0.1", port=port, **more)
            assert run(data, "stop") == (0 if tagged else 1)
            assert sleeper.poll() is None, "another program was stopped"
            said = capsys.readouterr()
            assert ("not running" in said.out) if tagged else ("left alone" in said.err)
            if tagged:
                assert run(data, "serve", "--port", str(port), "--no-open") == 0
                assert served == [port + 1]
    finally:
        sleeper.kill()
        sleeper.wait()


def test_a_record_of_another_data_folder_is_not_ours(
    apps: list[App], capsys: pytest.CaptureFixture[str]
) -> None:
    app, other = apps
    app.start()
    write_record(other.data, **record(app.data))  # the folder was copied while the app ran
    assert run(other.data, "stop") == 0
    assert "not running" in capsys.readouterr().out
    assert answers(app.port)


# ------------------------------------------------------------------ status, stop, migrate
def test_status_and_stop(apps: list[App], port: int, capsys: pytest.CaptureFixture[str]) -> None:
    app = apps[0]
    assert run(app.data, "status") == 1
    assert "Personal OS is not running" in capsys.readouterr().out
    app.start(port + 3)
    assert run(app.data, "status") == 0
    out = capsys.readouterr().out
    assert "Personal OS is running" in out and app.address in out
    assert str(app.data) in out and f"version:     {cli.__version__}" in out
    assert run(app.data, "stop") == 0
    assert app.ended() and "stopped Personal OS" in capsys.readouterr().out
    assert run(app.data, "status") == 1


@pytest.mark.parametrize("action", [["up"], ["down", "--yes"]])
def test_migrate_refuses_while_the_app_runs(
    apps: list[App], capsys: pytest.CaptureFixture[str], action: list[str]
) -> None:
    app = apps[0]
    app.start()
    assert run(app.data, "migrate", "status") == 0
    before = capsys.readouterr().out
    assert run(app.data, "migrate", *action) == 1
    said = capsys.readouterr().err
    assert "is running" in said and f"--data-dir {app.data} stop" in said
    assert run(app.data, "migrate", "status") == 0
    assert capsys.readouterr().out == before


# ------------------------------------------------------------------ the restart after an update
def test_the_restart_after_an_update_waits_for_the_same_port(
    tmp_path: Path, port: int, served: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    """While the update's job holds its lock, the port it names is waited for."""
    import fcntl
    import threading

    repo = tmp_path / "repo"
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    monkeypatch.setattr(cli, "REPO_ROOT", repo)
    data = tmp_path / "data"
    (data / "cache/update").mkdir(parents=True)
    (data / "cache/update/job.json").write_text(json.dumps({"port": port}))
    with (repo / ".git/ppos-update.lock").open("w") as lock, foreign(port) as old:
        fcntl.flock(lock, fcntl.LOCK_EX)
        threading.Timer(1.5, old.kill).start()  # the old process lets go late
        assert run(data, "serve", "--port", str(port), "--no-open") == 0
    assert served == [port]


def test_the_restart_after_an_update_never_moves_on(
    tmp_path: Path,
    port: int,
    served: list[int],
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    import fcntl

    repo = tmp_path / "repo"
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    monkeypatch.setattr(cli, "REPO_ROOT", repo)
    monkeypatch.setattr(cli, "RESTART_WAIT", 0.5)
    data = tmp_path / "data"
    (data / "cache/update").mkdir(parents=True)
    (data / "cache/update/job.json").write_text(json.dumps({"port": port}))
    with (repo / ".git/ppos-update.lock").open("w") as lock, foreign(port):
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert run(data, "serve", "--port", str(port), "--no-open") == 1
    assert served == [] and f"port {port} is still in use" in capsys.readouterr().err


def test_a_finished_update_changes_nothing(tmp_path: Path, port: int, served: list[int]) -> None:
    data = tmp_path / "data"
    (data / "cache/update").mkdir(parents=True)
    (data / "cache/update/job.json").write_text(json.dumps({"port": port}))
    with foreign(port):
        assert run(data, "serve", "--port", str(port), "--no-open") == 0
    assert served == [port + 1]
