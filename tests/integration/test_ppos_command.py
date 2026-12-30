"""The scripts in commands/ around a running app: help, serve, status, stop, demo, refresh.

They run in a throw-away checkout whose `.venv` holds small stand-ins: `ppos` is the real program,
`npm` only says that it was called. Nothing is installed, built or downloaded.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from collections.abc import Iterator
from pathlib import Path

import pytest

from tests.portkit import SOURCE, App, foreign, free_ports

pytestmark = pytest.mark.skipif(os.name != "posix", reason="the scripts are bash")


@pytest.fixture
def checkout(tmp_path: Path) -> Path:
    root = tmp_path / "app"
    shutil.copytree(SOURCE / "commands", root / "commands")
    bin_dir = root / ".venv" / "bin"
    bin_dir.mkdir(parents=True)
    python = os.sys.executable
    (bin_dir / "python").write_text(f'#!/usr/bin/env bash\nexec "{python}" "$@"\n')
    (bin_dir / "ppos").write_text(f'#!/usr/bin/env bash\nexec "{python}" -m ppos.cli "$@"\n')
    for name in ("python", "ppos"):
        (bin_dir / name).chmod(0o755)
    (root / ".venv/.ppos-deps-stamp").touch()
    web = root / "apps" / "web"
    web.mkdir(parents=True)
    (web / "package.json").write_text("{}\n")  # no dist: a build is wanted
    (tmp_path / "bin").mkdir()
    npm = tmp_path / "bin" / "npm"
    npm.write_text(f'#!/usr/bin/env bash\ntouch "{tmp_path}/BUILT"\nexit 1\n')
    npm.chmod(0o755)
    return root


def script(checkout: Path, name: str, *args: str) -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "PATH": f"{checkout.parent / 'bin'}:{os.environ['PATH']}"}
    env.pop("PPOS_PORT", None)
    env["HOME"] = str(checkout.parent)
    env["PPOS_LOCAL_DATA_DIR"] = str(checkout.parent / "data")
    return subprocess.run(
        ["bash", str(checkout / "commands" / name), *args],
        env=env,
        capture_output=True,
        text=True,
        timeout=90,
    )


@pytest.fixture
def app(tmp_path: Path) -> Iterator[App]:
    running = App(tmp_path / "data", free_ports(2))
    yield running
    running.end()


@pytest.mark.parametrize("name", ["serve.sh", "ppos.sh"])
def test_serve_while_the_app_runs_builds_nothing(checkout: Path, app: App, name: str) -> None:
    app.start()
    done = script(checkout, name, "--no-open")
    assert done.returncode == 0, done.stderr
    assert f"already running with this data folder, at {app.address}" in done.stderr
    assert not (checkout.parent / "BUILT").exists()


def test_serve_goes_on_to_build_when_another_program_has_the_port(checkout: Path) -> None:
    port = free_ports(2)
    with foreign(port):
        done = script(checkout, "serve.sh", "--port", str(port), "--no-open")
    assert "already running" not in done.stderr  # it answers /healthz like the app would
    assert (checkout.parent / "BUILT").exists()


@pytest.mark.parametrize("name", ["ppos.sh", "stop.sh"])
def test_stop_through_the_scripts(checkout: Path, app: App, name: str) -> None:
    app.start()
    status = script(checkout, "ppos.sh", "status")
    assert status.returncode == 0 and app.address in status.stdout, status.stderr
    done = script(checkout, name, *(["stop"] if name == "ppos.sh" else []))
    assert done.returncode == 0, done.stderr
    assert app.ended()
    assert script(checkout, "ppos.sh", "status").returncode == 1


@pytest.mark.skipif(not shutil.which("lsof"), reason="needs lsof")
def test_stop_by_port_still_works(checkout: Path, app: App) -> None:
    app.start()
    done = script(checkout, "stop.sh", "--port", str(app.port))
    assert done.returncode == 0, done.stderr
    assert app.ended()


def test_demo_has_its_own_port_and_does_not_open_the_real_app(checkout: Path) -> None:
    text = (checkout / "commands/demo.sh").read_text()
    assert "PPOS_PORT=8766" in text and "${PPOS_PORT:-8766}" not in text
    assert "status" in text  # nothing is built or seeded while the demo runs


@pytest.mark.parametrize("name", ["ppos.sh", "demo.sh"])
def test_the_demo_script_keeps_to_an_explicit_folder(checkout: Path, name: str) -> None:
    home = checkout.parent
    (home / "bin" / "npm").write_text("#!/usr/bin/env bash\nexit 0\n")
    mine = home / "mine"
    mine.mkdir()
    (mine / "letter.txt").write_text("mine")
    first = ["demo"] if name == "ppos.sh" else []
    done = script(checkout, name, *first, "--data-dir", str(mine), "--no-open")
    assert done.returncode != 0 and "Nothing was changed" in done.stderr, done.stderr
    assert sorted(p.name for p in mine.iterdir()) == ["letter.txt"]
    assert not (home / "data").exists() and not (home / "PersonalProductivityDemo").exists()


@pytest.mark.parametrize(("name", "words"), [("update.sh", []), ("ppos.sh", ["update"])])
def test_update_while_the_app_runs_changes_nothing(
    checkout: Path, app: App, name: str, words: list[str]
) -> None:
    git = checkout.parent / "bin" / "git"
    git.write_text(f'#!/usr/bin/env bash\ntouch "{checkout.parent}/GIT_CALLED"\nexit 1\n')
    git.chmod(0o755)
    app.start()
    done = script(checkout, name, *words)
    assert done.returncode == 1, done.stderr
    assert "Personal OS is running" in done.stderr and "nothing was changed" in done.stderr
    assert "stop" in done.stderr
    assert not (checkout.parent / "GIT_CALLED").exists()
    assert not (checkout.parent / "BUILT").exists()
